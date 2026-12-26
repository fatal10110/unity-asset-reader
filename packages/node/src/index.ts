// Ported from AssetStudio/ImportHelper.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/AssetsManager.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/ResourceReader.cs (MIT, © Perfare / RazTools / Razviar)

import { constants } from "node:buffer";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { types } from "node:util";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import {
  CorruptError,
  detectFileType,
  isResourceFileName,
  load,
  readSerializedFile,
  UnsupportedError,
  type Env,
  type Failure,
  type LoadOptions,
} from "unity-asset-reader";

/**
 * One part of a file Unity split for size (`<name>.split0`, `.split1`, ...):
 * the name it merges to and the part number. Unity numbers from 0 without
 * leading zeros, so `.split01` is not a part, just a file with an odd name.
 */
const SPLIT_PART = /^(.+)\.split(0|[1-9]\d*)$/;

/** How many gzip and brotli wrappers one file may have, as core limits nesting. */
const MAX_WRAPPERS = 16;

/** The most bytes one file may have: what Node's `readFileSync` reads, one below 2 GiB. */
const MAX_FILE_SIZE = 2 ** 31 - 1;

/** Core's default of `LoadOptions.maxDecompressedBytes`. */
const DEFAULT_MAX_DECOMPRESSED_BYTES = 2 ** 31 - 1;

/** One file {@link readPath} read: an input of `load()` from `unity-asset-reader`. */
export interface PathInput {
  /**
   * Its path relative to the directory given (for a file: its own directory),
   * `/` between components; for a split file, the name its parts merge to.
   */
  name: string;
  /** Its bytes: split parts merged, gzip and brotli unwrapped. */
  data: Uint8Array;
  /** How many `.splitN` parts it was merged from; 0 for a file that is not split. */
  parts: number;
  /**
   * The size of all its gzip and brotli layers inflated, 0 for a file that is
   * wrapped in neither. `load()` counts it against `maxDecompressedBytes`.
   */
  unpackedBytes: number;
}

/** What to call with a file or folder that is left out. */
type Report = (failure: Failure) => void;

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
 * again while the result is gzip too, and keeps its name, as with core's
 * `open()`: a wrapped bundle's files carry their own names, a wrapped leaf the
 * `.gz` one. `load()` refuses gzip because the platform inflate it has is
 * async; this uses `node:zlib`'s sync one instead. That one also reads a file
 * with zero padding after the gzip stream, which `open()` refuses on most
 * platforms (see core's `gunzip()`). A `.resS` or `.resource` file is raw asset
 * data, so it is never inflated, whatever its first bytes are.
 * Each layer counts against `options.maxDecompressedBytes`, together with what
 * `load()` unpacks from the same file, as in `open()`.
 *
 * **brotli.** A brotli-compressed file (a WebGL build's `.data.br`) is inflated
 * the same way, mixed with gzip or not; `open()` and `load()` refuse it (#332).
 * A brotli stream has no signature, so it is told by the marker Unity puts in
 * front (`UnityWeb Compressed Content (brotli)`), as upstream does, and never by
 * its name: a `.br` file without the marker is loaded as the bytes it has.
 *
 * Sync on purpose: `load()` is sync (D4, parsing blocks either way), so an
 * async read would only make this the one promise outside texture decoding.
 *
 * @param fileOrDir a file or directory path, absolute or relative to the
 *   working directory
 * @param options `onError`: what to do with a file or subdirectory that cannot
 *   be read (#384). `"throw"` by default. `"skip"` and a function leave it out,
 *   keep it in `env.errors` and go on with the others.
 *   - `where.file` is its path on disk (for a split file, the path its parts
 *     merge to). A file inside a container has its path in there, and
 *     `where.container`, as `load()` reports it.
 *   - What cannot be listed, read, merged or inflated is reported while the
 *     files are read, before what `load()` reports; `env.errors` has the same
 *     order. A SerializedFile that does not parse is reported at the first
 *     access that parses it, and an `AssetBundle` object that cannot be read
 *     at the first `get()`, `path` or `errors`, as `load()` does.
 *   - `fileOrDir` itself throws in every mode when it does not exist, is
 *     neither a file nor a directory, or is a directory that cannot be listed;
 *     so does a file's own directory.
 *
 *   `maxDecompressedBytes`: the most bytes one file may unpack to, 2147483647
 *   by default, as for `load()` (#428). There is no limit on several files
 *   together. Pass a lower one for files you do not trust.
 *
 *   `unityVersion`: the editor version of files that record none, such as
 *   `"2019.4.41f2"`, as `load()` takes it (#528). It applies to every such file;
 *   a version a file or its bundle records always wins.
 * @returns the env `load()` returns for those files; an empty directory gives
 *   an empty env, as `load([])` does
 * @throws {TypeError} when `options.onError` is not `"throw"`, `"skip"` or a
 *   function, `options.maxDecompressedBytes` is not a number, or
 *   `options.unityVersion` is not a string
 * @throws {RangeError} when `options.maxDecompressedBytes` is not a whole number
 *   of bytes from 0 to 2^53 - 1, or `options.unityVersion` does not name an
 *   editor
 * @throws {Error} Node's own file system error (`code` `ENOENT`, `EACCES`,
 *   ...) when `fileOrDir` does not exist, or when any file or directory in the
 *   scan cannot be listed or read, a dangling link included: a scan that skips
 *   what it cannot read without being asked to would hand back an env with
 *   holes in it
 * @throws {Error} when `fileOrDir` is neither a file nor a directory
 * @throws {UnsupportedError} when a file, or one part of a split file, is 2 GiB
 *   or larger (`kind` `"file size"`), naming it
 * @throws {CorruptError} when the parts of a split file do not run 0..N without
 *   a gap, naming the file and the first missing part; or when a gzip- or
 *   brotli-wrapped file does not inflate (truncated, damaged, for gzip a bad
 *   CRC32 or length; brotli has no checksum), naming it
 * @throws {UnsupportedError} when a file is wrapped more than 16 times,
 *   or unpacks to more than `options.maxDecompressedBytes` (`kind`
 *   `"decompressed size"`), naming it; inflating stops there
 * @throws {UnsupportedError} / {CorruptError} as `load()` does
 */
export function loadPath(
  fileOrDir: string,
  options: Pick<LoadOptions, "onError" | "maxDecompressedBytes" | "unityVersion"> = {},
): Env {
  const report = reporter(options.onError, "loadPath");
  const limit = readLimit(options.maxDecompressedBytes);
  const { unityVersion } = options;
  load([], { unityVersion }); // refuses a bad one before anything is read
  if (!report) {
    return load(readFrom(fileOrDir, limit).inputs, { maxDecompressedBytes: limit, unityVersion });
  }

  const unread: Failure[] = [];
  const { root, inputs } = readFrom(fileOrDir, limit, (failure) => {
    unread.push(failure);
    report(failure);
  });
  // `load()` knows an input by its name only.
  const onDisk = ({ where, error }: Failure): Failure => ({
    where:
      where.container === undefined && where.file !== undefined
        ? { ...where, file: fromRoot(root, where.file) }
        : where,
    error,
  });
  const env = load(inputs, {
    maxDecompressedBytes: limit,
    unityVersion,
    onError: (failure) => report(onDisk(failure)),
  });

  // The same env object, since core knows an env by identity, and still a
  // getter, since reading `errors` parses the SerializedFiles.
  const loaded = Object.getOwnPropertyDescriptor(env, "errors")!.get!;
  let errors: Failure[] | undefined;
  Object.defineProperty(env, "errors", {
    get: () => (errors ??= [...unread, ...(loaded.call(env) as Failure[]).map(onDisk)]),
  });
  return env;
}

/**
 * What to call with each failure under `onError`, or `undefined` when a
 * failure throws.
 *
 * @param api the function the option was given to, for the message
 * @throws {TypeError} for any other value
 */
function reporter(onError: LoadOptions["onError"], api: string): Report | undefined {
  if (onError === undefined || onError === "throw") return undefined;
  if (onError === "skip") return () => {};
  if (typeof onError === "function") return onError;
  throw new TypeError(
    `${api}: onError must be "throw", "skip" or a function, got ${String(onError)}`,
  );
}

/**
 * The `maxDecompressedBytes` option, or its default.
 *
 * @throws {TypeError} / {RangeError} as `load()` does, before anything is read
 */
function readLimit(maxDecompressedBytes: number | undefined): number {
  load([], { maxDecompressedBytes });
  return maxDecompressedBytes ?? DEFAULT_MAX_DECOMPRESSED_BYTES;
}

/**
 * Read the files {@link loadPath} loads for a path, without loading them:
 * without `onError`, `loadPath(path, options)` is
 * `load(readPath(path, options), options)`. For a caller that also needs the
 * input files themselves, which the env does not keep.
 *
 * @param fileOrDir a file or directory path, as {@link loadPath} takes it
 * @param options `onError`: what to do with a file or subdirectory that cannot
 *   be listed, read, merged or inflated (#435). `"throw"` by default. `"skip"`
 *   and a function leave it out and go on with the others.
 *   - `where.file` is its path on disk, as {@link loadPath} reports it.
 *   - Nothing keeps what was left out: only a function is told.
 *   - It covers the reading only. Pass it to `load()` too, for a file that is
 *     read but does not unpack or parse; `load()` reports that one by its
 *     `name`, not its path on disk.
 *   - `fileOrDir` itself throws in every mode when it does not exist, is
 *     neither a file nor a directory, or is a directory that cannot be listed;
 *     so does a file's own directory.
 *
 *   `maxDecompressedBytes`: the most bytes the gzip and brotli layers of one
 *   file may inflate to, as {@link loadPath} takes it. Pass it to `load()` too,
 *   which counts them together with what it unpacks.
 * @returns the files in the order `loadPath()` passes them to `load()`:
 *   sidecars and externals included, split parts merged, gzip and brotli
 *   unwrapped
 * @throws as {@link loadPath} does with the same options, except for what `load()` throws
 */
export function readPath(
  fileOrDir: string,
  options: Pick<LoadOptions, "onError" | "maxDecompressedBytes"> = {},
): PathInput[] {
  const report = reporter(options.onError, "readPath");
  return readFrom(fileOrDir, readLimit(options.maxDecompressedBytes), report).inputs;
}

/**
 * {@link readPath}, and the directory the names are relative to.
 *
 * @param limit the most bytes the wrappers of one file may inflate to
 * @param report called with each file or subdirectory that cannot be read,
 *   which is then left out; without it the first one throws
 */
function readFrom(
  fileOrDir: string,
  limit: number,
  report?: Report,
): { root: string; inputs: PathInput[] } {
  const stats = statSync(fileOrDir);
  if (stats.isDirectory()) {
    const names: string[] = [];
    listFiles(fileOrDir, "", names, report);
    return { root: fileOrDir, inputs: readInputs(fileOrDir, names, limit, report) };
  }
  if (!stats.isFile()) throw new Error(`${fileOrDir} is neither a file nor a directory`);

  const root = dirname(fileOrDir);
  const names = readdirSync(root);
  // Every name read or tried, lower-cased, so that none is read or reported twice.
  const tried = new Set<string>();
  const target = mergedName(basename(fileOrDir));
  const inputs = readFileInputs(root, names, target, tried, limit, report);

  // Walk inputs as a queue: each newly found loose file can name more files.
  // Bundles resolve their nodes in core and do not add disk dependencies here.
  for (let at = 0; at < inputs.length; at++) {
    const input = inputs[at]!;
    if (detectFileType(input.data) !== "serialized") continue;
    let externals;
    try {
      externals = readSerializedFile(input.data).externals;
    } catch (error) {
      // `load()` keeps the file and reports it when it is parsed.
      if (report) continue;
      throw withPath(join(root, input.name), error);
    }
    for (const external of externals) {
      const key = external.fileName.toLowerCase();
      if (tried.has(key)) continue;
      const match = names.find(
        (name) => mergedName(name).toLowerCase() === key && isFile(join(root, name)),
      );
      if (match !== undefined) {
        inputs.push(...readFileInputs(root, names, mergedName(match), tried, limit, report));
      }
      // Remember missing files too, so repeated references do not retry them.
      tried.add(key);
    }
  }
  return { root, inputs: inputs.sort(byName) };
}

/**
 * Read one neighboring file with its sidecars, merging any split parts.
 *
 * @param tried lower-cased names to leave alone; the ones read here are added
 * @param limit as for {@link readFrom}
 */
function readFileInputs(
  dir: string,
  names: readonly string[],
  target: string,
  tried: Set<string>,
  limit: number,
  report: Report | undefined,
): PathInput[] {
  const sidecars = [`${target}.resS`, `${stem(target)}.resource`].map((n) => n.toLowerCase());
  // Match names first, so an unrelated entry next to the file is never
  // touched; then keep the matches that are files or links to files, as
  // upstream's `File.Exists` does (a folder named `main.resS` is no sidecar).
  const wanted = names.filter((name) => {
    const merged = mergedName(name);
    if (merged !== target && !sidecars.includes(merged.toLowerCase())) return false;
    return !tried.has(merged.toLowerCase()) && (isFile(join(dir, name)) ?? true);
  });
  for (const name of wanted) tried.add(mergedName(name).toLowerCase());
  return readInputs(dir, wanted, limit, report);
}

/**
 * Whether `path` is a file or a link to one; `undefined` when nothing is there
 * (a dangling link). `true` when that cannot be told, so that the path is not
 * dropped without a word: reading it then fails with the reason.
 */
function isFile(path: string): boolean | undefined {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile();
  } catch {
    return true;
  }
}

/**
 * Read the files at `names` below `root`, merging split parts, in code-unit
 * order of their (merged) names.
 *
 * @param names `/`-separated paths relative to `root`
 * @param limit as for {@link readFrom}
 * @param report as for {@link readFrom}; a split file is left out whole when
 *   one of its parts cannot be read
 * @throws {CorruptError} when a split file's parts have a gap
 */
function readInputs(
  root: string,
  names: readonly string[],
  limit: number,
  report: Report | undefined,
): PathInput[] {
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

  const inputs: PathInput[] = [];
  const add = (name: string, count: number, read: () => Uint8Array): void => {
    const path = fromRoot(root, name);
    const unwrapped = attempt(path, report, () => unwrap(path, read(), limit));
    if (unwrapped) inputs.push({ name, parts: count, ...unwrapped });
  };
  for (const name of whole) add(name, 0, () => readFile(fromRoot(root, name)));
  for (const [name, own] of parts) {
    // Upstream merges only when `<name>` is not there yet, and then loads
    // `<name>` instead of the parts either way.
    if (!whole.has(name)) add(name, own.size, () => merge(root, own));
  }
  return inputs.sort(byName);
}

/**
 * What `read` returns; when it throws, the error, which then names `path`, is
 * thrown, or with `report` reported for `path`.
 */
function attempt<T>(path: string, report: Report | undefined, read: () => T): T | undefined {
  try {
    return read();
  } catch (cause) {
    const error = withPath(path, cause);
    if (!report) throw error;
    // Not in the `try`: what the caller's function throws is no failure of `path`.
    report({ where: { file: path }, error });
    return undefined;
  }
}

/** Whether `value` is an error, Node's own under Jest included: they are of another realm there. */
function isError(value: unknown): value is Error {
  return value instanceof Error || types.isNativeError(value);
}

/** The errors {@link withPath} returned: their messages name the file. */
const named = new WeakSet<Error>();

/**
 * `cause` with `path` in front of its message, unless it names a file already:
 * an error this returned before (a part of the split file `path`), or a file
 * system error with its `path` set, which Node leaves out when reading an open
 * file fails. The message itself does not tell: a short path can occur in any.
 */
function withPath(path: string, cause: unknown): Error {
  const error = isError(cause) ? cause : new Error(String(cause));
  if (!named.has(error) && (error as NodeJS.ErrnoException).path === undefined) {
    error.message = `${path}: ${error.message}`;
  }
  named.add(error);
  return error;
}

/**
 * The bytes of one file.
 *
 * ponytail: a file above {@link MAX_FILE_SIZE} is refused, not read in pieces;
 * read it in chunks into one array if files that big show up.
 *
 * @throws {UnsupportedError} when it is larger than that, before reading it
 */
function readFile(path: string): Uint8Array {
  const { size } = statSync(path);
  if (size > MAX_FILE_SIZE) {
    const error = new UnsupportedError("file size", size, `above the ${MAX_FILE_SIZE} byte limit`);
    throw withPath(path, error);
  }
  try {
    return view(readFileSync(path));
  } catch (error) {
    throw withPath(path, error);
  }
}

/**
 * Inflate `data` for as long as it is wrapped in gzip, which core's `open()` does
 * too, or in brotli, which core refuses; sync, with `node:zlib`. Zero padding
 * after a gzip stream is ignored, which `open()` refuses on most platforms, and
 * anything after a brotli stream. A resource file's bytes are its own, whatever
 * they start with.
 *
 * @param path the file, whose name tells a resource file; the caller adds it to the errors
 * @param limit the most bytes all the wrappers together may inflate to
 * @throws {CorruptError} when it does not inflate
 * @throws {UnsupportedError} past {@link MAX_WRAPPERS} wrappers, or past `limit`
 */
function unwrap(
  path: string,
  data: Uint8Array,
  limit: number,
): Pick<PathInput, "data" | "unpackedBytes"> {
  let unpackedBytes = 0;
  if (isResourceFileName(path)) return { data, unpackedBytes };
  for (let depth = 1; ; depth++) {
    const type = detectFileType(data);
    if (type !== "gzip" && type !== "brotli") return { data, unpackedBytes };
    if (depth > MAX_WRAPPERS) {
      const hint = `above the ${MAX_WRAPPERS} level limit`;
      throw new UnsupportedError("container nesting", depth, hint);
    }
    const left = limit - unpackedBytes;
    let inflated: Uint8Array | undefined;
    try {
      // Stops at the first chunk past it. Node takes 1 to MAX_LENGTH, no 0.
      const maxOutputLength = Math.min(Math.max(left, 1), constants.MAX_LENGTH);
      const inflate = type === "gzip" ? gunzipSync : brotliDecompressSync;
      inflated = view(inflate(data, { maxOutputLength }));
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      // Past MAX_LENGTH under a higher limit, it is Node that cannot hold it.
      if (code !== "ERR_BUFFER_TOO_LARGE" || left > constants.MAX_LENGTH) {
        const reason = isError(cause) ? cause.message : String(cause);
        throw new CorruptError(
          `${type} stream of ${data.length} bytes failed to inflate: ${reason}`,
        );
      }
    }
    if (!inflated || inflated.length > left) {
      throw new UnsupportedError(
        "decompressed size",
        limit + 1,
        `above the ${limit} byte limit of maxDecompressedBytes`,
      );
    }
    data = inflated;
    unpackedBytes += data.length;
  }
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
 * @throws {CorruptError} naming the first missing part; the caller adds the file
 */
function merge(root: string, parts: ReadonlyMap<number, string>): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (let index = 0; index < parts.size; index++) {
    const part = parts.get(index);
    if (part === undefined) {
      const found = [...parts.keys()].sort((a, b) => a - b).map((i) => `.split${i}`);
      throw new CorruptError(
        `split file is missing part .split${index} (found ${found.join(", ")})`,
      );
    }
    chunks.push(readFile(fromRoot(root, part)));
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
 * Add every file below `root` to `out`, as `/`-separated paths relative to it,
 * following links to files but not links to directories. A link that leads
 * nowhere is added too, so that reading it fails with the reason.
 *
 * @param dir the subdirectory to list, `""` for `root` itself
 * @param report called with a subdirectory that cannot be listed, which is
 *   then left out; `root` itself always throws
 */
function listFiles(root: string, dir: string, out: string[], report: Report | undefined): void {
  const path = dir ? fromRoot(root, dir) : root;
  const entries = attempt(path, dir ? report : undefined, () =>
    readdirSync(path, { withFileTypes: true }),
  );
  for (const entry of entries ?? []) {
    const name = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      listFiles(root, name, out, report);
    } else if (
      entry.isFile() ||
      (entry.isSymbolicLink() && (isFile(fromRoot(root, name)) ?? true))
    ) {
      out.push(name);
    }
  }
}

/** The name a split part merges to; any other name as it is. */
function mergedName(name: string): string {
  return SPLIT_PART.exec(name)?.[1] ?? name;
}

/** Code-unit order of the names. */
function byName(a: PathInput, b: PathInput): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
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
