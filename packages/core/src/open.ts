import { detectFileType, isResourceFileName } from "./bundle/detect.js";
import { readLimitOption, type Budget } from "./codec/budget.js";
import { gunzipWithin } from "./codec/inflate.js";
import {
  MAX_DEPTH,
  fileFailure,
  isUint8Array,
  loadWithin,
  toInput,
  type Env,
  type LoadInput,
  type LoadOptions,
  type LoadSource,
  type OpenedInput,
} from "./env.js";
import { UnsupportedError, failureReporter } from "./errors.js";

// The package compiles with `lib: ["ES2020"]` and no DOM or node types (R4),
// so the WHATWG types `open()` takes are declared here by the members it
// uses. `fetch`, `Response`, `Request`, `Blob`, `File` and `URL` of browsers,
// workers, Deno and Node >= 18 all fit them.

/** The parts of a WHATWG `Response` that {@link open} uses. */
export interface ResponseLike {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  /** Empty for a `Response` built by hand. */
  readonly url: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** The parts of a WHATWG `Request` that {@link open} uses; it is passed to `fetch` as it is. */
export interface RequestLike {
  readonly url: string;
  readonly method: string;
}

/** The parts of a `Blob` (or a `File`, which adds `name`) that {@link open} uses. */
export interface BlobLike {
  readonly size: number;
  readonly type: string;
  /** A `File`'s name. */
  readonly name?: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** The parts of a WHATWG `URL` that {@link open} uses. */
export interface URLLike {
  readonly href: string;
  readonly pathname: string;
}

/**
 * One input of {@link open}:
 *
 * - `string` or `URL`: fetched. The file is named after the last segment of
 *   the URL's path, decoded, without query or fragment.
 * - `Request`: fetched as it is, named after its `url`.
 * - `Response`: read as it is, named after its `url` when it has one.
 * - `Blob` / `File`: read; a `File` keeps its `name`.
 * - bytes or `{ name, data }`: passed to `load()` unchanged.
 *
 * A file that gets no name from any of these is called `"input <index>"`, as
 * in `load()`. Whatever the source, a gzip-wrapped file is unwrapped before
 * `load()` sees it (see {@link open}).
 */
export type OpenSource = string | URLLike | RequestLike | ResponseLike | BlobLike | LoadSource;

/** Options of {@link open}. */
export interface OpenOptions extends LoadOptions {
  /**
   * The `fetch` to use instead of the global one: to add headers or
   * credentials, or where there is no global `fetch`. It is called with the
   * URL as a string, or with the `Request` passed to {@link open}.
   */
  fetch?(input: string | RequestLike): Promise<ResponseLike>;
}

/** The global `fetch`, when the platform has one (every one {@link open} targets does). */
declare const fetch: ((input: string | RequestLike) => Promise<ResponseLike>) | undefined;

/**
 * Fetch or read files, unwrap the gzip-wrapped ones, then {@link load} them:
 * the async way in, for input that is not bytes yet or is gzip-wrapped. Only
 * getting the bytes and inflating gzip are async; parsing stays sync, inside
 * `load()` (D4), which refuses a gzip-wrapped file itself.
 *
 * A gzip wrapper (magic `1f 8b`, as a web server's `.gz` file has) is inflated
 * with {@link gunzip}, again while the result is gzip too, and the result
 * keeps the file's name: a wrapped bundle's files carry their own names, and
 * a wrapped SerializedFile or resource keeps the `.gz` one, as upstream, which
 * sniffs the inflated bytes under the same path, names it. A file named
 * `.resS` or `.resource` is not unwrapped: it is raw bytes, which may start
 * with that magic by chance.
 *
 * Every source is fetched or read at once, and the files are passed to
 * `load()` in the order given, so `load()`'s "first one loaded" rules follow
 * that order. Loose files need their real names (see `LoadInput.name`), which
 * a URL or a `File` gives.
 *
 * @example
 * const env = await open("https://cdn.example.com/ui.bundle");
 * const env2 = await open([fileInput.files[0], "/assets/sharedassets0.assets.resS"]);
 * const env3 = await open(url, { fetch: (input) => fetch(input, { headers }) });
 *
 * @param sources one source or several (see {@link OpenSource})
 * @param options a `fetch` of your own and {@link LoadOptions} passed to `load()`
 * @returns the `Env` that `load()` returns for the files
 * @throws {Error} when a response is not OK (its status outside 200-299),
 *   naming the URL and the status; and a `TypeError` from `fetch` or from
 *   reading the response's body (a dropped connection), its message prefixed
 *   with the URL and the original as `cause` (aborts, timeouts and other errors
 *   are rethrown untouched)
 * @throws {TypeError} when a source is none of the above, or a URL is given
 *   and there is neither `options.fetch` nor a global `fetch`; both whatever
 *   `options.onError` is, as for any bad argument `load()` refuses. `onError`
 *   covers every other failure of one source
 * @throws {CorruptError} when a gzip-wrapped file does not inflate (see
 *   {@link gunzip}), naming the file
 * @throws {UnsupportedError} when a file is wrapped in gzip more than 16 times,
 *   or inflates past `options.maxDecompressedBytes`
 * @throws what `load()` throws
 */
export async function open(
  sources: OpenSource | readonly OpenSource[],
  options: OpenOptions = {},
): Promise<Env> {
  const list: readonly OpenSource[] = isList(sources) ? sources : [sources];
  const limit = readLimitOption(options.maxDecompressedBytes);
  const tolerant = failureReporter(options.onError, "open") !== undefined;
  const noFetch = !options.fetch && typeof fetch !== "function";
  const opened = list.map((): OpenedInput => ({ budget: { limit, used: 0 } }));
  const inputs = await Promise.all(
    list.map(async (source, index): Promise<LoadInput> => {
      // `loadWithin()` reports it in its place among the inputs and skips the empty bytes.
      const leaveOut = (name: string, error: unknown): LoadInput => {
        opened[index]!.failure = fileFailure("", name, error);
        return { name, data: new Uint8Array() };
      };
      // What `read` throws at once, and `toInput`, is a bad argument, not a file that failed.
      const reading = read(source, index, options);
      let input: LoadSource;
      try {
        input = await reading;
      } catch (error) {
        if (!tolerant || (noFetch && isFetched(source))) throw error;
        return leaveOut(sourceName(source, index), error);
      }
      const { name, data, unpackedBytes } = toInput(input, index);
      opened[index]!.budget.used = unpackedBytes;
      try {
        return { name, data: await unwrapGzip(name, data, opened[index]!.budget) };
      } catch (error) {
        if (!tolerant) throw error;
        return leaveOut(name, error);
      }
    }),
  );
  return loadWithin(inputs, options, opened);
}

/** Whether {@link read} fetches `source`: a URL or a `Request`. */
function isFetched(source: OpenSource): boolean {
  return typeof source === "string" || "href" in source || "method" in source;
}

/** The name {@link read} would have given a source that it could not read. */
function sourceName(source: OpenSource, index: number): string {
  const { pathname, url, name } = (
    typeof source === "string" ? { url: source } : source
  ) as Partial<URLLike & RequestLike & BlobLike>;
  const path = pathname ?? url;
  return (path === undefined ? name : fileName(path)) || `input ${index}`;
}

/**
 * Inflate `data` for as long as it is gzip-wrapped, naming the file in any
 * error. A resource file's bytes are its own, whatever they start with.
 */
async function unwrapGzip(name: string, data: Uint8Array, budget: Budget): Promise<Uint8Array> {
  if (isResourceFileName(name)) return data;
  for (let depth = 1; detectFileType(data) === "gzip"; depth++) {
    try {
      // A gzip quine inflates to itself; this ends it the way `load()` ends
      // any other nesting.
      if (depth > MAX_DEPTH) {
        const limit = `above the ${MAX_DEPTH} level limit`;
        throw new UnsupportedError("container nesting", depth, limit);
      }
      data = await gunzipWithin(data, budget);
    } catch (error) {
      if (error instanceof Error) error.message = `${name}: ${error.message}`;
      throw error;
    }
  }
  return data;
}

/** `Array.isArray`, which does not narrow a union with a `readonly` array by itself. */
function isList(sources: OpenSource | readonly OpenSource[]): sources is readonly OpenSource[] {
  return Array.isArray(sources);
}

/**
 * One source as `load()` takes it.
 *
 * Not `async`: a source that is none of the accepted kinds throws at once,
 * while one that cannot be fetched or read rejects.
 */
function read(
  source: OpenSource,
  index: number,
  options: OpenOptions,
): LoadSource | Promise<LoadSource> {
  if (typeof source === "string") return fetched(source, source, options);
  if (typeof source !== "object" || source === null) throw notASource(index);
  // Bytes and `{ name, data }` go to `load()`, which checks them itself.
  if (isUint8Array(source) || "data" in source || isArrayBuffer(source)) return source;
  // A `URL` is the only one with `href`; `Request` and `Response` have `url`.
  if (has(source, "href", "string") && has(source, "pathname", "string")) {
    const url = source as URLLike;
    return fetched(url.href, url.pathname, options);
  }
  if (has(source, "ok", "boolean") && has(source, "status", "number")) {
    return fromResponse(source as ResponseLike, (source as ResponseLike).url);
  }
  if (has(source, "url", "string") && has(source, "method", "string")) {
    const request = source as RequestLike;
    return fetched(request, request.url, options);
  }
  if (has(source, "size", "number") && has(source, "arrayBuffer", "function")) {
    return fromBlob(source as BlobLike);
  }
  throw notASource(index);
}

/** A `Blob`'s bytes, under a `File`'s name. */
async function fromBlob(blob: BlobLike): Promise<LoadSource> {
  return named(blob.name, new Uint8Array(await blob.arrayBuffer()));
}

/** Fetch `input` and read the response, naming the file after `url`. */
async function fetched(
  input: string | RequestLike,
  url: string,
  options: OpenOptions,
): Promise<LoadSource> {
  const href = typeof input === "string" ? input : input.url;
  const fetchFn = options.fetch ?? (typeof fetch === "function" ? fetch : undefined);
  if (!fetchFn) {
    throw new TypeError(`${href}: no global fetch on this platform; pass options.fetch`);
  }
  let response: ResponseLike;
  try {
    response = await fetchFn(input);
  } catch (error) {
    throw namingUrl(error, href);
  }
  return fromResponse(response, url, href);
}

/**
 * What to throw for an `error` of `fetch` or of reading a body: a `TypeError`
 * that names the URL, with the original as `cause`, or `error` itself.
 */
function namingUrl(error: unknown, href: string): unknown {
  // Wrap only a `TypeError`: a DOMException (`AbortError`, `TimeoutError`)
  // has a getter-only `message`, so assigning to it throws in strict mode
  // and silently does nothing in sloppy mode. Aborts, timeouts and callers'
  // own error classes are rethrown untouched. A `Response` made by hand has no
  // URL to name.
  if (!(error instanceof TypeError) || !href) return error;
  const wrapped = new TypeError(`${href}: ${error.message}`);
  Object.defineProperty(wrapped, "cause", {
    value: error,
    enumerable: false,
    writable: true,
    configurable: true,
  });
  return wrapped;
}

/**
 * A response's body as a named file.
 *
 * @param url where the file's name comes from
 * @param href what an error names; the response's own `url` by default
 * @throws {Error} when the response is not OK
 * @throws what reading the body throws, a `TypeError` naming `href`
 */
async function fromResponse(response: ResponseLike, url: string, href = url): Promise<LoadSource> {
  if (!response.ok) {
    const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
    throw new Error(`${href || "response"}: HTTP ${status}`);
  }
  let body: ArrayBuffer;
  try {
    body = await response.arrayBuffer();
  } catch (error) {
    throw namingUrl(error, href);
  }
  return named(fileName(url), new Uint8Array(body));
}

/** `{ name, data }`, leaving an empty or missing name to `load()`'s default. */
function named(name: string | undefined, data: Uint8Array): LoadSource {
  return name ? { name, data } : { data };
}

/**
 * The file name a URL gives: the last segment of its path, percent-decoded,
 * without query or fragment. `undefined` when the path ends in `/`.
 */
function fileName(url: string): string | undefined {
  const path = url.replace(/[?#].*$/s, "");
  const last = path.slice(path.lastIndexOf("/") + 1);
  if (!last) return undefined;
  try {
    return decodeURIComponent(last);
  } catch {
    // A stray `%` is not an escape; keep the segment as it is.
    return last;
  }
}

/** Whether `value[key]` is of type `type`. */
function has(value: object, key: string, type: string): boolean {
  return typeof (value as Record<string, unknown>)[key] === type;
}

/** An ArrayBuffer, from this realm or another one. */
function isArrayBuffer(value: object): value is ArrayBuffer {
  return Object.prototype.toString.call(value) === "[object ArrayBuffer]";
}

function notASource(index: number): TypeError {
  return new TypeError(
    `input ${index}: expected a URL, a Request, a Response, a Blob, bytes or { name, data }`,
  );
}
