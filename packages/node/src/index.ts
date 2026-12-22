// Ported from AssetStudio/ImportHelper.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/AssetsManager.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/ResourceReader.cs (MIT, © Perfare / RazTools / Razviar)

import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  CorruptError,
  detectFileType,
  load,
  readSerializedFile,
  UnsupportedError,
  type Env,
} from "unity-asset-reader";

/**
 * One part of a file Unity split for size (`<name>.split0`, `.split1`, ...):
 * the name it merges to and the part number. Unity numbers from 0 without
 * leading zeros, so `.split01` is not a part, just a file with an odd name.
 */
const SPLIT_PART = /^(.+)\.split(0|[1-9]\d*)$/;

/** How many gzip wrappers one file may have, as core's `open()` and `load()` limit nesting. */
const MAX_GZIP_DEPTH = 16;

/** One file {@link readPath} read: an input of `load()` from `unity-asset-reader`. */
export interface PathInput {
  /**
   * Its path relative to the directory given (for a file: its own directory),
   * `/` between components; for a split file, the name its parts merge to.
   */
  name: string;
  /** Its bytes: split parts merged, gzip unwrapped. */
  data: Uint8Array;
  /** How many `.splitN` parts it was merged from; 0 for a file that is not split. */
  parts: number;
}

/**
 * Load a Unity file, or every file below a directory, from disk and unpack it
 * with `load()` from `unity-asset-reader`.
 *
 * **A directory** is scanned recursively and every regular file in it is
 * loaded, whatever its name, as upstream's `LoadFolder` does. A symbolic link
 * to a file is read; a link to a directory is not followed, so a link cycle
 * cannot hang the scan. Sockets, FIFOs and devices are not files and are left
 * out.
 *
 * **A file** is loaded together with its sidecars from the same directory:
 * `<name>.resS` and `<stem>.resource` (`sharedassets0.assets` takes
 * `sharedassets0.assets.resS` and `sharedassets0.resource`), matched ignoring
 * case as `load()` matches resource names. Those are the names Unity gives a
 * loose file's resource files, so `readResource()` and `obj.read()` find a
 * texture's or clip's bulk data without the caller passing it. A loose
 * SerializedFile also loads the files its `m_Externals` name, with their
 * sidecars and split parts, transitively. Names match ignoring case and only
 * in this directory; subfolders are never searched. Missing externals are
 * skipped, so their pointers remain unresolved. Unrelated files are not read.
 *
 * **Split files** (`<name>.split0` ... `.splitN`, as Unity writes large files
 * for Android) are merged, parts in numeric order, into one input named
 * `<name>`, like upstream's `MergeSplitAssets`, but in memory: nothing is
 * written to disk. A path to one part loads the whole merged file. When
 * `<name>` itself sits next to its parts, it is loaded and the parts are not,
 * as upstream uses an already merged file. Sidecars may be split too.
 *
 * **Names.** Each input is named by its path relative to the directory given
 * (for a file: its own directory), with `/` between components on every
 * platform: `bundles/main`, `Data/sharedassets0.assets.resS`. That name is the
 * `path` a loose file gets in `env.files`. `load()` matches resource files and
 * externals by the last component of a name only, so the directories never
 * change what resolves. Inputs are passed in code-unit order of those names,
 * which decides the "first one loaded" of `load()`'s duplicate-name rules.
 * Every input is loose, so they all share one container: when one directory
 * holds two builds that both have, say, a `sharedassets0.assets.resS`, the
 * first one serves both. Load each build with its own call to keep them apart.
 *
 * **gzip.** A gzip-wrapped file (a web server's `.gz`) is inflated first,
 * again while the result is gzip too, and keeps its name, as core's `open()`
 * does it: a wrapped bundle's files carry their own names, a wrapped leaf the
 * `.gz` one. `load()` refuses gzip because the platform inflate it has is
 * async; this uses `node:zlib`'s sync one instead.
 *
 * Sync on purpose: `load()` is sync (D4, parsing blocks either way), so an
 * async read would only make this the one promise outside texture decoding.
 *
 * @param fileOrDir a file or directory path, absolute or relative to the
 *   working directory
 * @returns the env `load()` returns for those files; an empty directory gives
 *   an empty env, as `load([])` does
 * @throws {Error} Node's own file system error (`code` `ENOENT`, `EACCES`,
 *   ...) when `fileOrDir` does not exist, or when any file or directory in the
 *   scan cannot be listed or read, a dangling link included: a scan that skips
 *   what it cannot read would hand back an env with holes in it
 * @throws {Error} when `fileOrDir` is neither a file nor a directory
 * @throws {CorruptError} when the parts of a split file do not run 0..N without
 *   a gap, naming the file and the first missing part; or when a gzip-wrapped
 *   file does not inflate (truncated, damaged, a bad CRC32 or length), naming it
 * @throws {UnsupportedError} when a file is wrapped in gzip more than 16 times
 * @throws {UnsupportedError} / {CorruptError} as `load()` does
 */
export function loadPath(fileOrDir: string): Env {
  return load(readPath(fileOrDir));
}

/**
 * Read the files {@link loadPath} loads for a path, without loading them:
 * `loadPath(path)` is `load(readPath(path))`. For a caller that also needs the
 * input files themselves, which the env does not keep.
 *
 * @param fileOrDir a file or directory path, as {@link loadPath} takes it
 * @returns the files in the order `loadPath()` passes them to `load()`:
 *   sidecars and externals included, split parts merged, gzip unwrapped
 * @throws as {@link loadPath} does, except for what `load()` throws
 */
export function readPath(fileOrDir: string): PathInput[] {
  const stats = statSync(fileOrDir);
  if (stats.isDirectory()) return readInputs(fileOrDir, listFiles(fileOrDir));
  if (!stats.isFile()) throw new Error(`${fileOrDir} is neither a file nor a directory`);

  const dir = dirname(fileOrDir);
  const own = basename(fileOrDir);
  const target = SPLIT_PART.exec(own)?.[1] ?? own;
  const names = readdirSync(dir);
  const inputs = readFileInputs(dir, names, target);
  const loaded = new Set(inputs.map((input) => input.name.toLowerCase()));

  // Walk inputs as a queue: each newly found loose file can name more files.
  // Bundles resolve their nodes in core and do not add disk dependencies here.
  for (let at = 0; at < inputs.length; at++) {
    const input = inputs[at]!;
    if (detectFileType(input.data) !== "serialized") continue;
    let externals;
    try {
      externals = readSerializedFile(input.data).externals;
    } catch (error) {
      if (error instanceof Error) error.message = `${join(dir, input.name)}: ${error.message}`;
      throw error;
    }
    for (const external of externals) {
      const key = external.fileName.toLowerCase();
      if (loaded.has(key)) continue;
      const match = names.find((name) =>
        (SPLIT_PART.exec(name)?.[1] ?? name).toLowerCase() === key &&
        statSync(join(dir, name), { throwIfNoEntry: false })?.isFile());
      if (match !== undefined) {
        const externalName = SPLIT_PART.exec(match)?.[1] ?? match;
        const unread = names.filter((name) =>
          !loaded.has((SPLIT_PART.exec(name)?.[1] ?? name).toLowerCase()));
        for (const next of readFileInputs(dir, unread, externalName)) {
          loaded.add(next.name.toLowerCase());
          inputs.push(next);
        }
      }
      // Remember missing files too, so repeated references do not retry them.
      loaded.add(key);
    }
  }
  return inputs.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Read one neighboring file with its sidecars, merging any split parts. */
function readFileInputs(dir: string, names: readonly string[], target: string): PathInput[] {
  const sidecars = [`${target}.resS`, `${stem(target)}.resource`].map((n) => n.toLowerCase());
  // Match names first, so an unrelated entry next to the file is never
  // touched; then keep the matches that are files or links to files, as
  // upstream's `File.Exists` does (a folder named `main.resS` is no sidecar).
  const wanted = names.filter((name) => {
    const merged = SPLIT_PART.exec(name)?.[1] ?? name;
    if (merged !== target && !sidecars.includes(merged.toLowerCase())) return false;
    return statSync(join(dir, name)).isFile();
  });
  return readInputs(dir, wanted);
}

/**
 * Read the files at `names` below `root`, merging split parts, in code-unit
 * order of their (merged) names.
 *
 * @param names `/`-separated paths relative to `root`
 * @throws {CorruptError} when a split file's parts have a gap
 */
function readInputs(root: string, names: readonly string[]): PathInput[] {
  const whole = new Set<string>();
  const parts = new Map<string, Map<number, string>>();
  for (const name of names) {
    const split = SPLIT_PART.exec(name);
    if (!split) {
      whole.add(name);
      continue;
    }
    const merged = split[1]!;
    const own = parts.get(merged) ?? new Map<number, string>();
    own.set(Number(split[2]), name);
    parts.set(merged, own);
  }

  const inputs: PathInput[] = [...whole].map((name) => ({
    name,
    data: unwrapGzip(fromRoot(root, name), view(readFileSync(fromRoot(root, name)))),
    parts: 0,
  }));
  for (const [name, own] of parts) {
    // Upstream merges only when `<name>` is not there yet, and then loads
    // `<name>` instead of the parts either way.
    if (whole.has(name)) continue;
    const data = unwrapGzip(fromRoot(root, name), merge(root, name, own));
    inputs.push({ name, data, parts: own.size });
  }
  return inputs.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Inflate `data` for as long as it is gzip-wrapped: what core's `open()` does
 * before its `load()`, which refuses gzip, but sync (`node:zlib`).
 *
 * @param path the file, for error messages
 * @throws {CorruptError} when it does not inflate, naming the file
 * @throws {UnsupportedError} past {@link MAX_GZIP_DEPTH} wrappers
 */
function unwrapGzip(path: string, data: Uint8Array): Uint8Array {
  for (let depth = 1; detectFileType(data) === "gzip"; depth++) {
    if (depth > MAX_GZIP_DEPTH) {
      const error = new UnsupportedError(
        "container nesting",
        depth,
        `above the ${MAX_GZIP_DEPTH} level limit`,
      );
      error.message = `${path}: ${error.message}`;
      throw error;
    }
    try {
      data = view(gunzipSync(data));
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new CorruptError(
        `${path}: gzip stream of ${data.length} bytes failed to inflate: ${reason}`,
      );
    }
  }
  return data;
}

/**
 * Concatenate the parts of one split file, `.split0` first.
 *
 * Upstream counts the parts and opens `.split0` up to that count, so a gap
 * fails on a missing file, while parts without a `.split0` are dropped without
 * a word; UnityPy stops at the first gap. Either way the file comes out short
 * or not at all, so any gap is refused here instead (R9). A missing last part
 * cannot be seen from the names; `load()` refuses the short file it makes.
 *
 * ponytail: peak memory is twice the merged size (the parts, then the copy).
 * Read the parts straight into the result if split files that big show up.
 *
 * @param parts part number to `/`-separated path relative to `root`
 * @throws {CorruptError} naming the file and the first missing part
 */
function merge(root: string, name: string, parts: ReadonlyMap<number, string>): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (let index = 0; index < parts.size; index++) {
    const part = parts.get(index);
    if (part === undefined) {
      const found = [...parts.keys()].sort((a, b) => a - b).map((i) => `.split${i}`);
      throw new CorruptError(
        `${fromRoot(root, name)}: split file is missing part .split${index} ` +
          `(found ${found.join(", ")})`,
      );
    }
    chunks.push(readFileSync(fromRoot(root, part)));
  }
  const out = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/**
 * Every file below `root`, as `/`-separated paths relative to it, following
 * links to files but not links to directories.
 */
function listFiles(root: string, dir = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir ? fromRoot(root, dir) : root, { withFileTypes: true })) {
    const name = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...listFiles(root, name));
    } else if (entry.isFile()) {
      out.push(name);
    } else if (entry.isSymbolicLink() && statSync(fromRoot(root, name)).isFile()) {
      out.push(name);
    }
  }
  return out;
}

/** The file system path of a `/`-separated `name` below `root`. */
function fromRoot(root: string, name: string): string {
  return join(root, ...name.split("/"));
}

/**
 * The bytes of a `Buffer` as a plain `Uint8Array` over the same memory, so
 * `env.files` holds the type `load()` documents rather than a subclass.
 */
function view(buffer: Buffer): Uint8Array {
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

/** A file name without its last extension: `sharedassets0.assets` → `sharedassets0`. */
function stem(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}
