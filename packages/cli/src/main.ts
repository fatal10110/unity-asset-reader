import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  BuildTarget,
  ClassID,
  classIdName,
  detectFileType,
  diff,
  load,
  readBundle,
  readTypeTree,
  type Asset,
  type BundleFile,
  type DiffEntry,
  type Env,
  type Failure,
  type ObjectReader,
} from "unity-asset-reader";
import { loadPath, readPath, type PathInput } from "unity-asset-reader-node";

import { extract, readVorbisHeaders, type MeshFormat } from "./extract.js";
import {
  describeError,
  errorLine,
  escapeControls,
  fileIndexer,
  jsonReplacer,
  UsageError,
  where,
} from "./util.js";

/** Where a command writes: standard output and standard error, without a trailing newline added. */
export interface Io {
  /** Write to standard output. */
  out(text: string): void;
  /** Write to standard error. */
  err(text: string): void;
}

/** The usage text `--help` prints. */
export const USAGE = `Usage: unity-asset-reader-cli <command> <file-or-dir> [options]

Takes one Unity file (an AssetBundle, a .assets file, a WebGL .data file) or one
directory. A directory loads every file below it together, so pointers between
bundles and .resS sidecars resolve; to load several files at once, pass their
directory.

Commands:
  ls <input>                   list the objects: type, name, container path,
                               path id, size, file and file index
    --type <T,...>             only objects of these classes (Texture2D, ...),
                               spelled as ls prints them
    --json                     print a JSON array instead of a table
  info <input>                 every input file read with its container, then the
                               files unpacked, Unity version, platform and
                               object counts per class
  extract <input> -o <dir>     write the assets as files, into <dir>/<class>/
    --type <T,...>             only these classes (default: Texture2D, Sprite,
                               TextAsset, AudioClip, Mesh, Shader). Font and
                               VideoClip give the font and video files; any
                               other class is written as type tree JSON
    --scene                    each root GameObject with its hierarchy, meshes
                               and clips, as <dir>/Scene/<name>.glb
    --spine                    each Spine skeleton with its atlases and pages, in
                               a folder of its own, <dir>/Spine/<name>/. With
                               --scene or --spine, a class is only written when
                               --type names it
    --mesh <obj|glb>           mesh format (default: obj). Some OBJ readers refuse
                               a mesh without UVs or normals, as its faces name
                               them all the same; use glb for those
    --vorbis-headers <file>    Vorbis setup headers by CRC-32, as JSON, to write
                               Vorbis AudioClips as .ogg (skipped without it)
    --manifest <file>          also write a JSON array with an entry per asset:
                               output file, status (written, skipped,
                               unsupported, failed), type, name, container
                               path, path id, file and file index
  dump <input> --path-id <n>   one object's type tree as JSON
    --file <name>              the file holding it, when several have that id
    --file-index <n>           the same by file index, as ls shows it, when
                               those files share a name too
  diff <old> <new>             the assets added, removed or modified between two
                               builds, one line each: change, class, container
                               path (or file/path id), size change, where it is
                               (old:<file index>/<path id> in the old build, new:
                               in the new one, for dump), fields
    --json                     print a JSON array instead
  help                         print this help

Options:
  --unity-version <version>    all commands: the version of the Unity editor that
                               built the files, such as 2022.3.10f1, for files
                               that do not record it (shown as 0.0.0). A version
                               a file records wins. diff uses it for both builds
  --skip-errors                ls, info, extract and dump: leave out a file that
                               cannot be read and go on with the others. Each one
                               is reported on standard error, and the exit status
                               is then 1. Without it, such a file fails the command
  -h, --help                   print this help
  --version                    print the version

Exit status: 0 on success, 1 when an asset or the input failed, --skip-errors left
something out or --unity-version is not a Unity version, 2 on a usage error.
extract reports the assets it skips or does not support, and still exits 0.
diff exits 0 when the builds do not differ, 1 when they do, 2 on any error.
`;

const OPTIONS = {
  type: { type: "string" },
  json: { type: "boolean" },
  output: { type: "string", short: "o" },
  scene: { type: "boolean" },
  spine: { type: "boolean" },
  mesh: { type: "string" },
  "vorbis-headers": { type: "string" },
  manifest: { type: "string" },
  "path-id": { type: "string" },
  file: { type: "string" },
  "file-index": { type: "string" },
  "skip-errors": { type: "boolean" },
  "unity-version": { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
} as const;

type Command = "ls" | "info" | "extract" | "dump" | "diff";
type Option = keyof typeof OPTIONS;

/**
 * The options each command takes, `--help` and `--version` aside. `diff` has no
 * `--skip-errors`: a file left out of one build would show up as removed or added assets.
 */
const COMMAND_OPTIONS: Record<Command, Option[]> = {
  ls: ["type", "json", "skip-errors", "unity-version"],
  info: ["skip-errors", "unity-version"],
  extract: [
    "type",
    "scene",
    "spine",
    "output",
    "mesh",
    "vorbis-headers",
    "manifest",
    "skip-errors",
    "unity-version",
  ],
  dump: ["path-id", "file", "file-index", "skip-errors", "unity-version"],
  diff: ["json", "unity-version"],
};

/**
 * Run the command line `argv` (the arguments after the program name) and
 * return its exit status: 0 on success, 1 when the input or an asset failed,
 * `--skip-errors` left something out or `--unity-version` is not a Unity
 * version, 2 on a usage error. `diff` has its own: 0
 * when the builds do not differ, 1 when they do, 2 on any error. Reports go to
 * `io.err`, results to `io.out`.
 *
 * @param argv the arguments, e.g. `["ls", "ui.bundle", "--json"]`
 * @param io where to write
 * @returns the exit status
 */
export async function main(argv: string[], io: Io): Promise<number> {
  try {
    return await run(argv, io);
  } catch (error) {
    if (error instanceof UsageError || isParseArgsError(error)) {
      const { message } = error as Error;
      // Node breaks some messages of `parseArgs` into lines.
      const line = errorLine(error instanceof UsageError ? message : message.replace(/\n/g, " "));
      io.err(`${line}Run unity-asset-reader-cli --help for usage.\n`);
      return 2;
    }
    io.err(errorLine(describeError(error)));
    return 1;
  }
}

async function run(argv: string[], io: Io): Promise<number> {
  // Path ids are often negative, and `--path-id -123` would read as an option.
  const args: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const next = argv[i + 1];
    if (argv[i] === "--path-id" && next !== undefined && /^-\d+$/.test(next)) {
      args.push(`--path-id=${next}`);
      i++;
    } else {
      args.push(argv[i]!);
    }
  }
  const { values, positionals } = parseArgs({
    args,
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  if (values.help || positionals[0] === "help") {
    io.out(USAGE);
    return 0;
  }
  if (values.version) {
    io.out(`${version()}\n`);
    return 0;
  }
  const [name, ...inputs] = positionals;
  if (name === undefined) throw new UsageError("no command given");
  if (!Object.hasOwn(COMMAND_OPTIONS, name)) throw new UsageError(`unknown command "${name}"`);
  const command = name as Command;
  for (const option of Object.keys(values) as Option[]) {
    if (!COMMAND_OPTIONS[command].includes(option)) {
      throw new UsageError(`${command} does not take --${option}`);
    }
  }
  const unityVersion = values["unity-version"];
  if (unityVersion !== undefined && !isUnityVersion(unityVersion)) {
    const message = `--unity-version takes a Unity version such as 2022.3.10f1, got "${unityVersion}"`;
    io.err(errorLine(message));
    return command === "diff" ? 2 : 1;
  }
  if (command === "diff") {
    if (inputs.length !== 2) {
      throw new UsageError(
        `diff takes two files or directories, the old build and the new, got ${inputs.length}`,
      );
    }
    return diffBuilds(inputs[0]!, inputs[1]!, values.json === true, unityVersion, io);
  }
  if (inputs.length === 0) throw new UsageError(`${command} needs a file or directory`);
  if (inputs.length > 1) {
    throw new UsageError(
      `${command} takes one file or directory, got ${inputs.length} paths; to load several ` +
        "files together, put them in one directory and pass the directory",
    );
  }
  const input = inputs[0]!;
  const types = values.type === undefined ? undefined : typeList(values.type);

  // Everything the command line can get wrong is checked before the input is read.
  let mesh: MeshFormat = "obj";
  let vorbisHeaders;
  let pathId: bigint | undefined;
  let fileIndex: number | undefined;
  if (command === "extract") {
    if (values.output === undefined) throw new UsageError("extract needs -o <dir>");
    if (values.mesh !== undefined) {
      if (values.mesh !== "obj" && values.mesh !== "glb") {
        throw new UsageError(`--mesh takes obj or glb, got "${values.mesh}"`);
      }
      mesh = values.mesh;
    }
    if (values["vorbis-headers"] !== undefined) {
      vorbisHeaders = readVorbisHeaders(values["vorbis-headers"]);
    }
  }
  if (command === "dump") {
    const raw = values["path-id"];
    if (raw === undefined) throw new UsageError("dump needs --path-id <n>");
    if (!/^-?\d+$/.test(raw)) throw new UsageError(`--path-id takes an integer, got "${raw}"`);
    pathId = BigInt(raw);
    const index = values["file-index"];
    if (index !== undefined) {
      if (!/^\d+$/.test(index)) {
        throw new UsageError(`--file-index takes a number from 0 up, got "${index}"`);
      }
      fileIndex = Number(index);
    }
  }

  let leftOut = 0;
  const report = (failure: Failure): void => {
    leftOut++;
    io.err(leftOutLine(failure));
  };
  const onError = values["skip-errors"] ? report : "throw";

  let env: Env;
  let files: PathInput[] = [];
  try {
    if (command === "info") {
      // loadPath() in two steps: info reports on the input files as well.
      files = readPath(input, { onError });
      // load() knows an input by its name only, loadPath() by its path on disk.
      const root = statSync(input).isDirectory() ? input : dirname(input);
      env = load(files, {
        unityVersion,
        onError: onError === "throw" ? onError : (failure) => onError(onDisk(root, failure)),
      });
    } else {
      env = loadPath(input, { onError, unityVersion });
    }
  } catch (error) {
    io.err(errorLine(`${input}: ${describeError(error)}`));
    return 1;
  }

  let status: number;
  switch (command) {
    case "ls":
      status = ls(env, types, values.json === true, io);
      break;
    case "info":
      status = info(files, env, io);
      break;
    case "extract":
      status = await extract(
        env,
        {
          output: values.output!,
          types,
          scene: values.scene === true,
          spine: values.spine === true,
          mesh,
          vorbisHeaders,
          manifest: values.manifest,
        },
        io,
      );
      break;
    case "dump":
      status = dump(env, pathId!, values.file, fileIndex, io);
      break;
  }
  // Only now: a file that does not parse is reported when the command reads its objects.
  return leftOut > 0 ? 1 : status;
}

/** A failure of `load()` as `loadPath()` reports it: a loose file by its path on disk. */
function onDisk(root: string, { where: at, error }: Failure): Failure {
  if (at.container !== undefined || at.file === undefined) return { where: at, error };
  return { where: { ...at, file: join(root, at.file) }, error };
}

/** The report of one file, or one AssetBundle object, that `--skip-errors` left out. */
function leftOutLine({ where: at, error }: Failure): string {
  const file = [at.container, at.file].filter((part) => part !== undefined).join(": ");
  const what = at.pathId === undefined ? file : `${file}, path id ${at.pathId}`;
  // Many messages start with the file already.
  const message = describeError(error);
  const why = message.startsWith(`${file}: `) ? message.slice(file.length + 2) : message;
  return `${escapeControls(`left out: ${what}: ${why}`)}\n`;
}

/** Whether `load()` takes `value` as its `unityVersion`. */
function isUnityVersion(value: string): boolean {
  try {
    load([], { unityVersion: value });
    return true;
  } catch {
    return false;
  }
}

/** Whether `error` is one `parseArgs` throws for a bad command line. */
function isParseArgsError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("ERR_PARSE_ARGS_");
}

/** This package's version. Its package.json is one level up from dist/, as from src/. */
function version(): string {
  const manifest = readFileSync(new URL("../package.json", import.meta.url), "utf8");
  return (JSON.parse(manifest) as { version: string }).version;
}

/**
 * The class names of a `--type` value, `Texture2D,Sprite`.
 *
 * @throws {UsageError} for a name no object can have as its `typeName`
 */
function typeList(value: string): Set<string> {
  const names = value
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  if (names.length === 0) throw new UsageError("--type needs at least one class name");
  const unknown = names.filter((name) => !isTypeName(name));
  if (unknown.length > 0) {
    const list = unknown.map((name) => `"${name}"`).join(", ");
    throw new UsageError(
      `--type: unknown class ${list}; names are spelled as ls prints them, such as Texture2D`,
    );
  }
  return new Set(names);
}

/** Whether an `Asset.typeName` can be `name`: a known class, or `class <id>` for any other id. */
function isTypeName(name: string): boolean {
  const unnamed = /^class (-?\d+)$/.exec(name);
  if (unnamed) return classIdName(Number(unnamed[1])) === undefined;
  // One id has two names in ClassID, and objects only ever get one of them.
  if (!Object.hasOwn(ClassID, name)) return false;
  return classIdName(ClassID[name as keyof typeof ClassID]) === name;
}

/** One row of `ls`. */
interface Row {
  type: string;
  name: string;
  path: string;
  pathId: string;
  size: number;
  file: string;
  /** {@link fileIndexer}'s, for `dump --file-index`. */
  fileIndex: number;
}

/** `ls`: one row per object, in `env.assets()` order. */
function ls(env: Env, types: Set<string> | undefined, json: boolean, io: Io): number {
  const rows: Row[] = [];
  const fileIndex = fileIndexer(env);
  let failed = 0;
  for (const asset of env.assets()) {
    if (types && !types.has(asset.typeName)) continue;
    // A name or path that cannot be read is reported, and the row kept.
    const read = (field: "name" | "path"): string => {
      try {
        return asset[field] ?? "";
      } catch (error) {
        const what = `${asset.typeName} ${field} (${where(asset.reader)})`;
        io.err(`${escapeControls(`failed: ${what}: ${describeError(error)}`)}\n`);
        failed++;
        return "";
      }
    };
    rows.push({
      type: asset.typeName,
      name: read("name"),
      path: read("path"),
      pathId: asset.pathId.toString(),
      size: asset.byteSize,
      file: asset.file,
      fileIndex: fileIndex(asset.reader),
    });
  }
  if (json) {
    io.out(`${JSON.stringify(rows, null, 2)}\n`);
  } else {
    const header = ["Type", "Name", "Path", "PathID", "Size", "File", "FileIndex"];
    const cells = rows.map((r) => [
      r.type,
      r.name,
      r.path,
      r.pathId,
      String(r.size),
      r.file,
      String(r.fileIndex),
    ]);
    io.out(table([header, ...cells]));
  }
  return failed > 0 ? 1 : 0;
}

/** Where one build holds an asset: the `--file-index` and `--path-id` of `dump` on that build. */
interface Place {
  fileIndex: number;
  pathId: string;
}

/** One entry of `diff --json`: a {@link DiffEntry} with a {@link Place} for each asset. */
interface DiffRow {
  change: DiffEntry["change"];
  type: string;
  name: string;
  path: string;
  file: string;
  pathId: string;
  sizeDelta: number;
  /** In the old build; left out when added. */
  old?: Place;
  /** In the new build; left out when removed. */
  new?: Place;
  fields?: string[];
}

/**
 * `diff`: core `diff()` of the two builds, one line or JSON object per entry.
 * Its exit status differs from the other commands': 0 when nothing differs, 1
 * when something does, 2 when a build cannot be read or compared.
 *
 * @param unityVersion `--unity-version`, for the files of either build that record none
 */
function diffBuilds(
  oldInput: string,
  newInput: string,
  json: boolean,
  unityVersion: string | undefined,
  io: Io,
): number {
  const envs: Env[] = [];
  for (const input of [oldInput, newInput]) {
    try {
      envs.push(loadPath(input, { unityVersion }));
    } catch (error) {
      io.err(errorLine(`${input}: ${describeError(error)}`));
      return 2;
    }
  }
  let entries: DiffEntry[];
  try {
    entries = diff(envs[0]!, envs[1]!);
  } catch (error) {
    io.err(errorLine(describeError(error)));
    return 2;
  }
  const placer = (env: Env): ((asset: Asset | undefined) => Place | undefined) => {
    const fileIndex = fileIndexer(env);
    return (asset) =>
      asset && { fileIndex: fileIndex(asset.reader), pathId: asset.pathId.toString() };
  };
  const oldPlace = placer(envs[0]!);
  const newPlace = placer(envs[1]!);
  const rows: DiffRow[] = entries.map((e) => ({
    change: e.change,
    type: e.type,
    name: e.name,
    path: e.path ?? "",
    file: e.file,
    pathId: e.pathId.toString(),
    sizeDelta: e.sizeDelta,
    old: oldPlace(e.before),
    new: newPlace(e.after),
    fields: e.fields,
  }));
  if (json) {
    io.out(`${JSON.stringify(rows, null, 2)}\n`);
  } else {
    const at = (side: "old" | "new", place: Place | undefined): string[] =>
      place ? [`${side}:${place.fileIndex}/${place.pathId}`] : [];
    // No header: nothing at all is printed for two builds that do not differ.
    const cells = rows.map((r) => [
      r.change,
      r.type,
      r.path !== "" ? r.path : `${r.file}/${r.pathId}`,
      r.sizeDelta > 0 ? `+${r.sizeDelta}` : String(r.sizeDelta),
      [...at("old", r.old), ...at("new", r.new)].join(","),
      r.fields?.join(",") ?? "",
    ]);
    io.out(table(cells));
  }
  return rows.length > 0 ? 1 : 0;
}

/**
 * Columns padded to their widest cell, two spaces apart, the last one not padded.
 * Control characters are written as {@link escapeControls} does.
 */
function table(raw: string[][]): string {
  const rows = raw.map((row) => row.map(escapeControls));
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)));
  }
  const pad = (cell: string, i: number, row: string[]): string =>
    i < row.length - 1 ? cell.padEnd(widths[i]!) : cell;
  return rows.map((row) => `${row.map(pad).join("  ").trimEnd()}\n`).join("");
}

/** Block codec names, indexed by `flags & 0x3f`; readBundle() refuses any other. */
const BLOCK_CODECS = ["uncompressed", "LZMA", "LZ4", "LZ4HC"];

/**
 * A bundle's data compression. Before format 6, UnityWeb is one LZMA stream and UnityRaw stored;
 * a UnityFS bundle names each data block's codec in its blocks info (its header's compression
 * bits name only the blocks info's), so the distinct ones in block order.
 */
function compressionOf({ header, blocks }: BundleFile): string | undefined {
  if (header.signature !== "UnityFS" && header.version !== 6) {
    return header.signature === "UnityWeb" ? "LZMA" : "uncompressed";
  }
  const names = new Set(
    blocks.map(({ flags }) => BLOCK_CODECS[flags & 0x3f] ?? `codec ${flags & 0x3f}`),
  );
  return names.size > 0 ? [...names].join(", ") : undefined;
}

/** The name of a `BuildTarget` value, or the number for one this library does not name. */
function platformName(platform: number): string {
  const entry = Object.entries(BuildTarget).find(([, value]) => value === platform);
  return entry ? entry[0] : `platform ${platform}`;
}

/** `info`: the inputs' containers, the unpacked files, the Unity versions and the class counts. */
function info(inputs: readonly PathInput[], env: Env, io: Io): number {
  const lines: string[] = ["Inputs:"];
  for (const { name, parts, data } of inputs) {
    const type = detectFileType(data);
    let line = `  ${name}${parts > 0 ? ` (${parts} split parts)` : ""}: ${type}`;
    if (type === "UnityFS" || type === "UnityWeb" || type === "UnityRaw") {
      // ponytail: unpacks each bundle a second time, for its header and blocks; a
      // header-only reader in core if a large input makes that matter.
      try {
        const bundle = readBundle(data);
        line += `, format ${bundle.header.version}, Unity ${bundle.header.unityRevision}`;
        const compression = compressionOf(bundle);
        if (compression !== undefined) line += `, ${compression}`;
      } catch (error) {
        line += `, header not readable: ${describeError(error)}`;
      }
    }
    lines.push(line);
  }

  const indexOf = fileIndexer(env);
  const byFile = new Map<number, ObjectReader[]>();
  for (const obj of env.objects) {
    const index = indexOf(obj);
    const list = byFile.get(index) ?? [];
    list.push(obj);
    byFile.set(index, list);
  }
  lines.push("Files:");
  for (const [index, file] of env.files.entries()) {
    const objects = byFile.get(index);
    let line = `  ${file.path}: ${detectFileType(file.data)}, ${file.data.length} bytes`;
    if (objects?.[0]) {
      const first = objects[0];
      const platform = platformName(first.platform);
      line += `, Unity ${first.unityVersion}, ${platform}, ${objects.length} objects`;
    }
    lines.push(line);
  }

  const distinct = (values: string[]): string => [...new Set(values)].join(", ") || "-";
  lines.push(`Unity version: ${distinct(env.objects.map((obj) => obj.unityVersion))}`);
  lines.push(`Platform: ${distinct(env.objects.map((obj) => platformName(obj.platform)))}`);

  const counts = new Map<string, number>();
  for (const { typeName } of env.assets()) counts.set(typeName, (counts.get(typeName) ?? 0) + 1);
  lines.push(`Objects: ${env.objects.length}`);
  const sorted = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  for (const [type, count] of sorted) lines.push(`  ${type}: ${count}`);
  io.out(`${lines.map(escapeControls).join("\n")}\n`);
  return 0;
}

/** `dump`: the type tree of the object with that path id, as JSON. */
function dump(
  env: Env,
  pathId: bigint,
  file: string | undefined,
  fileIndex: number | undefined,
  io: Io,
): number {
  const indexOf = fileIndexer(env);
  const found = env.objects.filter(
    (obj) =>
      obj.pathId === pathId &&
      (file === undefined || obj.fileName === file) &&
      (fileIndex === undefined || indexOf(obj) === fileIndex),
  );
  const at =
    (file === undefined ? "" : ` in ${file}`) +
    (fileIndex === undefined ? "" : ` at file index ${fileIndex}`);
  if (found.length === 0) {
    io.err(errorLine(`no object with path id ${pathId}${at}`));
    return 1;
  }
  if (found.length > 1) {
    const files = found.map((obj) => `${obj.fileName} at file index ${indexOf(obj)}`).join(", ");
    // --file only helps while the names differ.
    const named = new Set(found.map((obj) => obj.fileName)).size === found.length;
    throw new UsageError(
      `path id ${pathId} is in several files (${files}): pick one with ` +
        (named ? "--file or --file-index" : "--file-index"),
    );
  }
  io.out(`${JSON.stringify(readTypeTree(found[0]!), jsonReplacer, 2)}\n`);
  return 0;
}
