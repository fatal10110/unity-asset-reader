import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { TextDecoder, TextEncoder } from "node:util";
import {
  readTypeTree,
  sceneRoots,
  UnsupportedError,
  type Asset,
  type AudioClipData,
  type Env,
  type Failure,
  type Font,
  type MeshData,
  type ObjectReader,
  type Shader,
  type TextAsset,
  type VideoClipData,
} from "unity-asset-reader";
import {
  Fsb5Codec,
  fsb5ToOgg,
  fsb5ToWav,
  readFsb5,
  type VorbisSetupHeader,
} from "unity-asset-reader-audio";
import { meshToGltf, meshToObj } from "unity-asset-reader-mesh";
import { shaderToText } from "unity-asset-reader-shader";
import { spineSkeletons } from "unity-asset-reader-spine";
import {
  decodeImage,
  encodePng,
  packedSprites,
  type PackedSprite,
  type RgbaImage,
} from "unity-asset-reader-texture";

import type { Io } from "./main.js";
import { clipPlayersBelow, sceneGlb } from "./scene.js";
import {
  describeError,
  escapeControls,
  fileIndexer,
  jsonReplacer,
  UsageError,
  where,
} from "./util.js";

/** The mesh file format `extract` writes: Wavefront OBJ or binary glTF. */
export type MeshFormat = "obj" | "glb";

/** Vorbis setup headers by CRC-32, as `fsb5ToOgg` takes them. */
export type VorbisHeaders = ReadonlyMap<number, VorbisSetupHeader>;

/** What `extract` was asked for. */
export interface ExtractOptions {
  /** The directory to write into. */
  output: string;
  /**
   * The classes to write. When undefined, {@link DEFAULT_TYPES}, or none with
   * `scene` or `spine`.
   */
  types: ReadonlySet<string> | undefined;
  /** Whether to write the GameObject hierarchies, as `.glb`. */
  scene: boolean;
  /** Whether to write the Spine skeletons, a folder each. */
  spine: boolean;
  /** The file format of meshes. */
  mesh: MeshFormat;
  /** Setup headers for Vorbis AudioClips; without them those are skipped. */
  vorbisHeaders: VorbisHeaders | undefined;
  /** Where to write the {@link ManifestEntry} list as JSON; nowhere when undefined. */
  manifest: string | undefined;
}

/**
 * What became of an asset: `unsupported` is one the packages refuse by design
 * (`UnsupportedError`), `failed` any other error.
 */
export type Status = "written" | "skipped" | "unsupported" | "failed";

/** One asset, or one Spine file, in the `--manifest` file. The fields `ls --json` has too are named as there. */
export interface ManifestEntry {
  /** The file written, relative to the output directory, with `/`; `""` when none was. */
  output: string;
  status: Status;
  type: string;
  /**
   * The asset's name in full, also when the file has a shorter one; `""` when it
   * cannot be read. For a Spine file, the file name asked for.
   */
  name: string;
  /** The container path, `""` without one. A packed sprite has its atlas's. */
  path: string;
  /** A decimal string. A packed sprite has its atlas's. */
  pathId: string;
  file: string;
  fileIndex: number;
}

/**
 * The classes `extract` writes when nothing is selected. Font and VideoClip have
 * an exporter too, but only `--type` selects them.
 */
export const DEFAULT_TYPES: ReadonlySet<string> = new Set([
  "Texture2D",
  "Sprite",
  "TextAsset",
  "AudioClip",
  "Mesh",
  "Shader",
]);

/**
 * Read a Vorbis setup header table: a JSON object from each CRC-32 (decimal)
 * to `{ headerBytes: <base64>, seekBit: <number> }`, the shape of Fmod5Sharp's
 * `vorbis_headers_converted.json` (unity-asset-reader-audio README).
 *
 * @param path the JSON file
 * @returns the headers by CRC-32
 * @throws {UsageError} when the file cannot be read or does not have that shape
 */
export function readVorbisHeaders(path: string): VorbisHeaders {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new UsageError(`--vorbis-headers ${path}: ${describeError(error)}`);
  }
  const bad = (what: string): UsageError =>
    new UsageError(
      `--vorbis-headers ${path}: ${what}; expected an object from each CRC-32 to ` +
        "{ headerBytes: <base64>, seekBit: <number> }",
    );
  if (typeof json !== "object" || json === null || Array.isArray(json)) throw bad("not an object");
  const headers = new Map<number, VorbisSetupHeader>();
  for (const [key, entry] of Object.entries(json)) {
    const crc = Number(key);
    if (!/^\d+$/.test(key) || crc > 0xffffffff) throw bad(`key "${key}" is not a CRC-32`);
    const { headerBytes, seekBit } = (entry ?? {}) as { headerBytes?: unknown; seekBit?: unknown };
    if (typeof headerBytes !== "string" || !Number.isInteger(seekBit)) {
      throw bad(`entry ${key} has no string headerBytes and integer seekBit`);
    }
    headers.set(crc, {
      headerBytes: new Uint8Array(Buffer.from(headerBytes, "base64")),
      seekBit: seekBit as number,
    });
  }
  return headers;
}

/** One exported file, or why the asset was skipped. */
type Exported = { ext: string; bytes: Uint8Array } | { skip: string };

/** One file to write. */
interface Job {
  /** The class. */
  type: string;
  /** The folder it goes into, the class when left out. */
  folder?: string;
  /**
   * Its whole path, for a Spine file, which others name. Left out, the path is
   * made from the folder, the name and the extension.
   */
  file?: string;
  /** What reports call it. */
  label: string;
  /** The asset, or the atlas holding the packed sprite. */
  asset: Asset;
  /** Its name; throws when that cannot be read. */
  name(): string;
  export(): Exported | Promise<Exported>;
}

const utf8 = new TextEncoder();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * `extract`: write each selected asset as a file under `<output>/<class>/`,
 * in `env.assets()` order, then the scenes under `Scene/` and the Spine
 * skeletons under `Spine/<skeleton>/`. An asset that is not supported or fails is reported
 * and the rest are still written; a Vorbis AudioClip without setup headers is
 * reported as skipped. Prints each file written (relative to `output`) to
 * `io.out`, the other assets and a summary to `io.err`, then writes the
 * manifest.
 *
 * @param env what `loadPath` loaded
 * @param options the output directory, the classes, the formats and the manifest
 * @param io where to report
 * @returns 1 when an asset, or a container path for the manifest, failed, else 0;
 *   an unsupported one is no failure
 * @throws when the manifest cannot be written
 */
export async function extract(env: Env, options: ExtractOptions, io: Io): Promise<number> {
  // Names, and errors that quote them, can hold control characters.
  const report = (line: string): void => io.err(`${escapeControls(line)}\n`);
  const tally: Record<Status, number> = { written: 0, skipped: 0, unsupported: 0, failed: 0 };
  const jobs = [...listJobs(env, options)];
  if (options.scene) {
    try {
      for (const job of sceneJobs(env)) jobs.push(job);
    } catch (error) {
      // No GameObject to name: a Transform is damaged, so the roots are not known.
      const status = errorStatus(error);
      tally[status]++;
      report(`${status}: scenes: ${describeError(error)}`);
    }
  }
  if (options.spine) for (const job of spineJobs(env)) jobs.push(job);
  const names = uniqueNames(jobs.map((job) => (job.file ? [job.file] : jobNames(job))));
  const fitted = fitter(names);
  const manifest: ManifestEntry[] = [];
  const fileIndex = fileIndexer(env);
  let pathsRead = true;

  for (const [i, job] of jobs.entries()) {
    const reader = job.asset.reader;
    let what = `${job.label} (${where(reader)})`;
    let status: Status;
    let output = "";
    let name = "";
    try {
      name = job.name();
      what = `${job.label} "${name}" (${where(reader)})`;
      const result = await job.export();
      if ("skip" in result) {
        status = "skipped";
        report(`skipped: ${what}: ${result.skip}`);
      } else {
        const file = job.file
          ? fitted(...splitExtension(job.file), reader)
          : fitted(names[i]!, `.${result.ext}`, reader, safeName(name));
        const path = join(options.output, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, result.bytes);
        status = "written";
        output = file;
        io.out(`${file}\n`);
      }
    } catch (error) {
      status = errorStatus(error);
      report(`${status}: ${what}: ${describeError(error)}`);
    }
    tally[status]++;
    if (options.manifest === undefined) continue;
    let path = "";
    try {
      path = job.asset.path ?? "";
    } catch (error) {
      // As in `ls`: reported, and the entry kept.
      const why = errorStatus(error);
      report(`${why}: ${job.type} path (${where(reader)}): ${describeError(error)}`);
      if (why === "failed") pathsRead = false;
    }
    manifest.push({
      output,
      status,
      type: job.type,
      name,
      path,
      pathId: reader.pathId.toString(),
      file: reader.fileName,
      fileIndex: fileIndex(reader),
    });
  }

  report(
    `extract: ${tally.written} written, ${tally.skipped} skipped, ` +
      `${tally.unsupported} unsupported, ${tally.failed} failed (${options.output})`,
  );
  if (options.manifest !== undefined) {
    mkdirSync(dirname(options.manifest), { recursive: true });
    writeFileSync(options.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return tally.failed > 0 || !pathsRead ? 1 : 0;
}

/** Whether an error is a refusal by design or a real failure. */
function errorStatus(error: unknown): "unsupported" | "failed" {
  return error instanceof UnsupportedError ? "unsupported" : "failed";
}

/** The files of the selected classes, in `env.assets()` order. */
function* listJobs(env: Env, options: ExtractOptions): Generator<Job> {
  const types = options.types ?? (options.scene || options.spine ? new Set() : DEFAULT_TYPES);
  // The atlases sprites cut from, decoded once per run. Only sprites fill it, so a
  // run does not hold every Texture2D it wrote in memory.
  const atlases = new Map<ObjectReader, RgbaImage>();
  for (const asset of env.assets()) {
    // Unity 6000.6 atlases hold their sprites themselves, with no Sprite objects.
    if (asset.type === "SpriteAtlas" && types.has("Sprite")) {
      let sprites: PackedSprite[] = [];
      try {
        sprites = packedSprites(asset);
      } catch (error) {
        const fail = (): never => {
          throw error;
        };
        const label = "SpriteAtlas sprites";
        yield { type: "SpriteAtlas", label, asset, name: fail, export: fail };
      }
      for (const sprite of sprites) {
        yield {
          type: "Sprite",
          label: "packed Sprite",
          asset,
          name: () => sprite.name,
          export: () => image(sprite, atlases),
        };
      }
    }
    if (!types.has(asset.typeName)) continue;
    yield {
      type: asset.typeName,
      label: asset.typeName,
      asset,
      name: () => asset.name,
      export: () => exportAsset(asset, options, atlases),
    };
  }
}

/**
 * `--scene`: a `.glb` per root GameObject, and one per GameObject below it that
 * plays clips of its own.
 *
 * @throws when the roots cannot be told (`sceneRoots`)
 */
function* sceneJobs(env: Env): Generator<Job> {
  const assets = new Map([...env.assets("GameObject")].map((asset) => [asset.reader, asset]));
  for (const root of sceneRoots(env)) {
    for (const gameObject of [root, ...clipPlayersBelow(env, root)]) {
      const asset = assets.get(gameObject)!;
      yield {
        type: asset.typeName,
        folder: "Scene",
        label: "scene",
        asset,
        name: () => asset.name,
        export: () => {
          const bytes = sceneGlb(env, gameObject);
          return bytes ? { ext: "glb", bytes } : { skip: "no mesh and no animation to write" };
        },
      };
    }
  }
}

/**
 * `--spine`: the files of each skeleton, in a folder of its own, called as the
 * spine package's README calls them: the pages as the atlas text names them, so
 * that a Spine runtime finds them next to it.
 */
function* spineJobs(env: Env): Generator<Job> {
  const failures: Failure[] = [];
  const skeletons = spineSkeletons(env, { onError: (failure) => failures.push(failure) });
  const behaviours = [...env.assets("MonoBehaviour")];
  for (const { where: at, error } of failures) {
    // ponytail: of two loaded files of one name, this takes the first; needs the
    // reader in spineSkeletons()' failures to tell them apart.
    const asset = behaviours.find(({ file, pathId }) => file === at.file && pathId === at.pathId)!;
    const fail = (): never => {
      throw error;
    };
    const label = "Spine skeleton";
    yield {
      type: asset.typeName,
      folder: "Spine",
      label,
      asset,
      name: () => asset.name,
      export: fail,
    };
  }

  const names = uniqueNames(
    skeletons.map(({ name, skeleton }) => nameForms("Spine", () => name, skeleton.reader)),
  );
  const fitted = fitter(names);
  const folders = skeletons.map(({ name, skeleton }, i) =>
    fitted(names[i]!, "", skeleton.reader, safeName(name)),
  );
  for (const [i, { skeleton, atlases }] of skeletons.entries()) {
    const files = new Map<string, Asset>();
    // Nothing for an asset the folder has already, as for a page two atlases share.
    const file = function* (
      label: string,
      name: string,
      asset: Asset,
      write: Job["export"],
    ): Generator<Job> {
      const safe = safeName(name);
      const other = files.get(safe.toLowerCase());
      if (other === asset) return;
      const job = { type: asset.typeName, label, asset, name: () => name };
      if (other) {
        // Renaming it would break the atlas text's reference to it.
        yield {
          ...job,
          folder: "Spine",
          export: () => {
            throw new Error(`${folders[i]!} has another ${safe} (${where(other.reader)})`);
          },
        };
        return;
      }
      files.set(safe.toLowerCase(), asset);
      yield { ...job, file: `${folders[i]!}/${safe}`, export: write };
    };
    const text = (asset: Asset<"TextAsset">) => (): Exported => ({
      ext: "",
      bytes: asset.reader.read<TextAsset>().m_Script,
    });

    yield* file("Spine skeleton", skeletonFile(skeleton), skeleton, text(skeleton));
    for (const { atlas, namedPages } of atlases) {
      yield* file("Spine atlas", `${atlas.name}.txt`, atlas, text(atlas));
      for (const { name, texture } of namedPages) {
        const page = basename(name.replaceAll("\\", "/"));
        yield* file("Spine page", page, texture ?? atlas, () => {
          if (texture) return image(texture, new Map());
          throw new Error(`atlas "${atlas.name}" names this page, but none of its textures is it`);
        });
      }
    }
  }
}

/** A skeleton's file name: `.json` for Spine's JSON export, `.skel.bytes` for its binary one. */
function skeletonFile(skeleton: Asset<"TextAsset">): string {
  let name = "";
  try {
    name = skeleton.name;
    // The decoder drops a byte order mark.
    const text = strictUtf8.decode(skeleton.reader.read<TextAsset>().m_Script);
    if (text.trimStart().startsWith("{")) return `${name}.json`;
  } catch {
    // Binary; or it cannot be read, which its export reports.
  }
  // Unity drops the last extension only: "hero.skel.bytes" is called "hero.skel".
  return /\.skel$/i.test(name) ? `${name}.bytes` : `${name}.skel.bytes`;
}

/**
 * A Texture2D or Sprite as a PNG. `atlases` caches the textures sprites are
 * cut from; a Texture2D is decoded without it.
 */
async function image(
  asset: Asset<"Texture2D" | "Sprite"> | PackedSprite,
  atlases: Map<ObjectReader, RgbaImage>,
): Promise<Exported> {
  const options = asset.type === "Texture2D" ? {} : { decodedTextures: atlases };
  const { rgba, width, height } = await decodeImage(asset, options);
  // A dynamic font's texture, before Unity renders glyphs into it.
  if (width === 0 || height === 0) return { skip: `${width} x ${height} image, no pixels` };
  return { ext: "png", bytes: encodePng({ data: rgba, width, height }) };
}

/** One asset's file, by its class. */
async function exportAsset(
  asset: Asset,
  options: ExtractOptions,
  atlases: Map<ObjectReader, RgbaImage>,
): Promise<Exported> {
  const reader = asset.reader;
  switch (asset.type) {
    case "Texture2D":
    case "Sprite":
      return image(asset, atlases);
    case "TextAsset": {
      // The bytes as they are; .txt when they are UTF-8 text, .bytes otherwise.
      const bytes = reader.read<TextAsset>().m_Script;
      return { ext: isUtf8(bytes) ? "txt" : "bytes", bytes };
    }
    case "AudioClip": {
      const bytes = reader.read<AudioClipData>().audioData;
      if (readFsb5(bytes).codec !== Fsb5Codec.VORBIS) {
        return { ext: "wav", bytes: fsb5ToWav(bytes) };
      }
      if (!options.vorbisHeaders) {
        return { skip: "Vorbis audio; pass --vorbis-headers <file> to write it as .ogg" };
      }
      return { ext: "ogg", bytes: fsb5ToOgg(bytes, options.vorbisHeaders) };
    }
    case "Mesh": {
      const mesh = reader.read<MeshData>();
      return options.mesh === "glb"
        ? { ext: "glb", bytes: meshToGltf(mesh) }
        : { ext: "obj", bytes: utf8.encode(meshToObj(mesh)) };
    }
    case "Shader":
      return { ext: "txt", bytes: utf8.encode(shaderToText(reader.read<Shader>())) };
    case "Font": {
      // As AssetStudio's ExportFont: the font file, .otf by its magic, .ttf otherwise.
      const bytes = reader.read<Font>().m_FontData;
      if (bytes.length === 0) return { skip: "no font file in it, only its texture" };
      return { ext: isOpenType(bytes) ? "otf" : "ttf", bytes };
    }
    case "VideoClip": {
      // As AssetStudio's ExportVideoClip: the video file, with the extension it was imported with.
      const { videoData: bytes, m_OriginalPath } = reader.read<VideoClipData>();
      if (bytes.length === 0) return { skip: "no video data" };
      return { ext: /\.(\w+)$/.exec(m_OriginalPath)?.[1] ?? "bytes", bytes };
    }
    default: {
      const text = JSON.stringify(readTypeTree(reader), jsonReplacer, 2);
      return { ext: "json", bytes: utf8.encode(`${text}\n`) };
    }
  }
}

/** Whether a font file has the magic of an OpenType font with CFF outlines, "OTTO". */
function isOpenType(bytes: Uint8Array): boolean {
  return bytes[0] === 0x4f && bytes[1] === 0x54 && bytes[2] === 0x54 && bytes[3] === 0x4f;
}

/** Whether bytes are valid UTF-8. */
function isUtf8(bytes: Uint8Array): boolean {
  try {
    strictUtf8.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** Characters no file name may hold on Windows, macOS or Linux. */
const UNSAFE = /[\u0000-\u001f<>:"/\\|?*]/g;

/**
 * The device names Windows reserves in every directory, with or without an
 * extension (https://learn.microsoft.com/windows/win32/fileio/naming-a-file),
 * and the console's `CONIN$` and `CONOUT$`.
 */
const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[1-9\u00b9\u00b2\u00b3]) *(\.|$)/i;

/** A name as a file name every system takes; `""` when nothing is left of it. */
function safeName(name: string): string {
  return name
    .replace(UNSAFE, "_")
    .replace(/[. ]+$/, "")
    .replace(DEVICE, "_$&");
}

/**
 * The paths a file can have, without the extension, the preferred one first:
 * `<folder>/<name>`, then with the path id, then with the name of the file its
 * object was read from too. Without a name, the path id stands for it.
 */
function nameForms(folder: string, read: () => string, reader: ObjectReader): string[] {
  const { fileName, pathId } = reader;
  let name = "";
  try {
    name = safeName(read());
  } catch {
    // Reported when its turn comes; it writes no file.
  }
  const withId = name === "" ? `${pathId}` : `${name}_${pathId}`;
  const forms = [withId, `${withId}_${fileName.replace(UNSAFE, "_")}`];
  if (name !== "") forms.unshift(name);
  return forms.map((form) => `${folder}/${form}`);
}

/** The {@link nameForms} of a job's file. */
function jobNames(job: Job): string[] {
  return nameForms(job.folder ?? job.type, job.name, job.asset.reader);
}

/**
 * One of its {@link nameForms} for each job, no two the same (ignoring case,
 * for case-insensitive file systems). All jobs that want one name move on to
 * their next form together, so the result does not depend on their order. Only
 * jobs whose last forms are the same too get a counter, in order.
 */
function uniqueNames(forms: string[][]): string[] {
  const names = forms.map((list) => list[0]!);
  const level = forms.map(() => 0);
  for (let moved = true; moved; ) {
    moved = false;
    const wanted = new Map<string, number[]>();
    names.forEach((name, i) => {
      const key = name.toLowerCase();
      const jobs = wanted.get(key);
      if (jobs) jobs.push(i);
      else wanted.set(key, [i]);
    });
    for (const jobs of wanted.values()) {
      if (jobs.length === 1) continue;
      for (const i of jobs) {
        const next = forms[i]![level[i]! + 1];
        if (next === undefined) continue;
        names[i] = next;
        level[i]!++;
        moved = true;
      }
    }
  }
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  const used = new Set<string>();
  return names.map((name) => {
    let unique = name;
    if (used.has(name.toLowerCase())) {
      for (let n = 2; wanted.has(unique.toLowerCase()); n++) unique = `${name}_${n}`;
      wanted.add(unique.toLowerCase());
    }
    used.add(unique.toLowerCase());
    return unique;
  });
}

/** The longest file name Linux takes, in bytes of UTF-8 (`NAME_MAX`). */
const MAX_NAME = 255;

/** The longest part of a shortened name that a file name or an extension may be, in bytes. */
const MAX_PART = 100;

/** The start of `text` that fits in `bytes` bytes of UTF-8, whole characters only. */
function cut(text: string, bytes: number): string {
  return text.slice(0, utf8.encodeInto(text, new Uint8Array(bytes)).read);
}

/** A Spine file's path without its extension, and that: `.skel.bytes` and `.atlas.txt` are one. */
function splitExtension(file: string): [path: string, ext: string] {
  const ext = /(\.(skel|atlas))?\.\w+$/i.exec(file)?.[0] ?? "";
  return [file.slice(0, file.length - ext.length), ext];
}

/**
 * A function giving the path to write to: `path` and `ext` as they are when the
 * file name fits in {@link MAX_NAME}. A longer one becomes the start of `name`,
 * the path id, the name of the file the object was read from and the extension.
 * It always gets both, as {@link nameForms}' last form: whether it is the same as
 * another one once cut is known only when all extensions are, after the exports.
 * What is the same even so gets a counter, in order.
 *
 * @param names the {@link uniqueNames} of all the files, which no shortened one may take
 */
function fitter(
  names: readonly string[],
): (path: string, ext: string, reader: ObjectReader, name?: string) => string {
  const taken = new Set(names.map((name) => name.toLowerCase()));
  return (path, ext, reader, name) => {
    const slash = path.lastIndexOf("/") + 1;
    if (Buffer.byteLength(path.slice(slash) + ext) <= MAX_NAME) return path + ext;
    const start = name ?? path.slice(slash);
    const end = cut(ext, MAX_PART);
    const id = `${reader.pathId}_${cut(reader.fileName.replace(UNSAFE, "_"), MAX_PART)}`;
    for (let n = 1; ; n++) {
      const tail = n === 1 ? id : `${id}_${n}`;
      const head = cut(start, MAX_NAME - Buffer.byteLength(`_${tail}${end}`));
      const short = `${path.slice(0, slash)}${head === "" ? "" : `${head}_`}${tail}`;
      // `names` has no extensions, but for Spine files.
      const keys = [short.toLowerCase(), `${short}${end}`.toLowerCase()];
      if (keys.some((key) => taken.has(key))) continue;
      for (const key of keys) taken.add(key);
      return short + end;
    }
  };
}
