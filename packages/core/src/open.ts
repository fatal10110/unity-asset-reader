import { detectFileType, isResourceFileName } from "./bundle/detect.js";
import { readLimitOption, type Budget } from "./codec/budget.js";
import { concat, gunzipWithin } from "./codec/inflate.js";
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
import { UnsupportedError, failureReporter, isError, type FailureWhere } from "./errors.js";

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

/**
 * The parts of a WHATWG `AbortSignal` that {@link open} uses. A platform's own
 * fits, from `new AbortController()` or `AbortSignal.timeout(ms)`.
 */
export interface AbortSignalLike {
  readonly aborted: boolean;
  /** What an aborted call rejects with: an `AbortError` unless `abort(reason)` was given one. */
  readonly reason: unknown;
  addEventListener(type: "abort", listener: () => void): void;
  removeEventListener(type: "abort", listener: () => void): void;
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

/** One step of an {@link open} call, as {@link OpenOptions.onProgress} gets it. */
export interface OpenProgress {
  /**
   * What `done` and `total` count: `"fetch"` the bytes of a source that arrived,
   * `"unpack"` the storage blocks of a bundle that were unpacked.
   */
  step: "fetch" | "unpack";
  /** The source's place among the sources. */
  index: number;
  /** The file's name: the source's, or for a nested bundle its own. */
  file: string;
  /** The containers a nested bundle came out of, as in {@link FailureWhere.container}. */
  container?: string;
  done: number;
  /**
   * Absent while the size of a download is not known: the response has no
   * `Content-Length`, or it is compressed (`Content-Encoding`) and the length is
   * not that of the bytes. In the last report of a file it equals `done`.
   *
   * For a compressed download from another origin it can be the compressed size,
   * and is then absent once `done` is past it: a browser hides `Content-Encoding`
   * from the page unless the server lists it in `Access-Control-Expose-Headers`.
   */
  total?: number;
}

/** Options of {@link open}. */
export interface OpenOptions extends LoadOptions {
  /**
   * The `fetch` to use instead of the global one: to add headers or
   * credentials, or where there is no global `fetch`. It is called with the
   * URL as a string, or with the `Request` passed to {@link open}.
   *
   * With {@link signal}, a URL comes with a second argument, `{ signal }`: pass
   * it on to end the request itself on an abort. A function that takes only
   * the first works too: `open()` then rejects as soon, and drops the response.
   */
  // biome-ignore lint/suspicious/noExplicitAny: a fetch with any second parameter fits, as before
  fetch?(input: string | RequestLike, init?: any): Promise<ResponseLike>;
  /**
   * Ends the call when it aborts: `open()` rejects with the signal's `reason`
   * (an `AbortError` by default), whatever {@link onError} is, because an abort
   * is not one file's failure. Nothing is fetched when it has aborted already.
   *
   * It takes effect while the files are fetched, read and inflated. Parsing is
   * sync (D4), so no abort arrives during the `load()` at the end; run `open()`
   * in a Worker, and terminate it, to stop that too. One that a callback makes
   * meanwhile rejects the call once `load()` is done.
   *
   * A `Request` is fetched with its own signal: when this one aborts, `open()`
   * rejects at once and cancels the response's body when it arrives.
   */
  signal?: AbortSignalLike;
  /**
   * Called as the bytes of each URL, `Request`, `Response` and `Blob` arrive,
   * and after each storage block unpacked from a bundle, nested ones included.
   * Bytes passed in are not fetched, and inflating gzip is not reported.
   *
   * The blocks are unpacked in the sync `load()`, so a page shows their
   * progress only when `open()` runs in a Worker that posts it. A bundle that is
   * one block (the usual LZMA shape) is reported once, when it is unpacked. A
   * `Blob`, and a response whose `body` is not a WHATWG stream, is reported once
   * it is read.
   *
   * It is called synchronously, and not again once the call has settled. What
   * it throws ends the call, whatever {@link onError} is: `open()` rejects with
   * it.
   */
  onProgress?(progress: OpenProgress): void;
}

/** The global `fetch`, when the platform has one (every one {@link open} targets does). */
declare const fetch: OpenOptions["fetch"];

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
 * const env3 = await open(url, { fetch: (input) => fetch(input as string | Request, { headers }) });
 * const env4 = await open(url, { signal: AbortSignal.timeout(30_000), onProgress: console.log });
 *
 * @param sources one source or several (see {@link OpenSource})
 * @param options a `fetch` of your own, a `signal` that ends the call, an
 *   `onProgress` function, and {@link LoadOptions} passed to `load()`
 * @returns the `Env` that `load()` returns for the files
 * @throws {Error} when a response is not OK (its status outside 200-299),
 *   naming the URL and the status; and a `TypeError` from `fetch` or from
 *   reading the response's body (a dropped connection), its message prefixed
 *   with the URL and the original as `cause` (aborts, timeouts and other errors
 *   are rethrown untouched)
 * @throws the `reason` of `options.signal`, an `AbortError` by default, once it
 *   aborts, and what `options.onProgress` throws; both whatever
 *   `options.onError` is
 * @throws {TypeError} when `options.signal` is not an `AbortSignal` or
 *   `options.onProgress` not a function, and when a source is none of the above, or a URL is given
 *   and there is neither `options.fetch` nor a global `fetch`; all whatever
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
  const { signal } = options;
  const call = watchCall(options);
  throwIfAborted(signal);
  const opened = list.map(
    (_, index): OpenedInput => ({ budget: { limit, used: 0 }, ...call?.blocksOf(index) }),
  );
  if (!call) return loadWithin(await readAll(list, options, tolerant, opened), options, opened);

  try {
    call.start();
    const reading = readAll(list, options, tolerant, opened, call);
    const inputs = await Promise.race([call.ended, reading]);
    throwIfAborted(signal);
    const env = loadWithin(inputs, options, opened);
    throwIfAborted(signal);
    return env;
  } catch (error) {
    // The abort may have made something else fail first.
    throwIfAborted(signal);
    throw error;
  } finally {
    call.end();
  }
}

/** Get the bytes of every source at once, unwrapping gzip. */
function readAll(
  list: readonly OpenSource[],
  options: OpenOptions,
  tolerant: boolean,
  opened: readonly OpenedInput[],
  call?: Call,
): Promise<LoadInput[]> {
  const noFetch = !options.fetch && typeof fetch !== "function";
  return Promise.all(
    list.map(async (source, index): Promise<LoadInput> => {
      // `loadWithin()` reports it in its place among the inputs and skips the empty bytes.
      const leaveOut = (name: string, error: unknown): LoadInput => {
        opened[index]!.failure = fileFailure("", name, error);
        return { name, data: new Uint8Array() };
      };
      // What `read` throws at once, and `toInput`, is a bad argument, not a file that failed.
      const reading = read(source, index, options, call?.download(source, index));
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
        return { name, data: await unwrapGzip(name, data, opened[index]!.budget, call) };
      } catch (error) {
        if (!tolerant) throw error;
        return leaveOut(name, error);
      }
    }),
  );
}

/** @throws the signal's `reason` once it has aborted */
function throwIfAborted(signal: AbortSignalLike | undefined): void {
  if (signal?.aborted) throw signal.reason;
}

/**
 * The {@link Call} for `options.signal` and `options.onProgress`, or `undefined`
 * without either.
 *
 * @throws {TypeError} when one of them is something else
 */
function watchCall({ signal, onProgress }: OpenOptions): Call | undefined {
  if (signal !== undefined && !isSignal(signal)) {
    throw new TypeError("open: signal must be an AbortSignal");
  }
  if (onProgress !== undefined && typeof onProgress !== "function") {
    throw new TypeError("open: onProgress must be a function");
  }
  return signal || onProgress ? new Call(signal, onProgress) : undefined;
}

function isSignal(value: unknown): value is AbortSignalLike {
  return (
    typeof value === "object" &&
    value !== null &&
    has(value, "aborted", "boolean") &&
    has(value, "addEventListener", "function")
  );
}

/**
 * One {@link open} call that has a signal or a progress function: ends what is
 * still running for it when it is over, whether it aborted, failed or is done.
 */
class Call {
  /** Rejects when the signal aborts or the progress function throws; never resolves. */
  readonly ended: Promise<never>;
  /** Whether the call is over: nobody wants what is still running for it. */
  over = false;
  /** Cancels a response's body, for each one being read. */
  readonly cancels = new Set<() => void>();
  private reject!: (reason: unknown) => void;

  constructor(
    private readonly signal: AbortSignalLike | undefined,
    private readonly onProgress: OpenOptions["onProgress"],
  ) {
    this.ended = new Promise((_, reject) => {
      this.reject = reject;
    });
    // It may reject while `load()` runs, when nothing waits for it any more.
    this.ended.catch(() => {});
  }

  private readonly onAbort = (): void => this.end(this.signal?.reason);

  start(): void {
    this.signal?.addEventListener("abort", this.onAbort);
  }

  end(reason?: unknown): void {
    if (this.over) return;
    this.over = true;
    this.signal?.removeEventListener("abort", this.onAbort);
    this.reject(reason);
    for (const cancel of this.cancels) cancel();
  }

  private report(progress: OpenProgress): void {
    if (this.over) return;
    try {
      this.onProgress?.(progress);
    } catch (error) {
      this.end(error);
      throw error;
    }
  }

  /** The {@link Download} of one source. */
  download(source: OpenSource, index: number): Download {
    return {
      call: this,
      report: (done, total) => {
        const file = sourceName(source, index);
        const progress: OpenProgress = { step: "fetch", index, file, done };
        if (total !== undefined) progress.total = total;
        this.report(progress);
      },
    };
  }

  /** The {@link OpenedInput.onBlock} of one source, when there is progress to report. */
  blocksOf(index: number): Pick<OpenedInput, "onBlock"> {
    if (!this.onProgress) return {};
    return {
      onBlock: (where, done, total) =>
        this.report({ step: "unpack", index, ...where, done, total }),
    };
  }
}

/** The reading of one source for a {@link Call}. */
interface Download {
  readonly call: Call;
  /** Report the bytes read so far, and how many there are when that is known. */
  report(done: number, total?: number): void;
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
async function unwrapGzip(
  name: string,
  data: Uint8Array,
  budget: Budget,
  call: Call | undefined,
): Promise<Uint8Array> {
  if (isResourceFileName(name)) return data;
  for (let depth = 1; detectFileType(data) === "gzip"; depth++) {
    try {
      // A gzip quine inflates to itself; this ends it the way `load()` ends
      // any other nesting.
      if (depth > MAX_DEPTH) {
        const limit = `above the ${MAX_DEPTH} level limit`;
        throw new UnsupportedError("container nesting", depth, limit);
      }
      data = await gunzipWithin(data, budget, call);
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
  download: Download | undefined,
): LoadSource | Promise<LoadSource> {
  if (typeof source === "string") return fetched(source, source, options, download);
  if (typeof source !== "object" || source === null) throw notASource(index);
  // Bytes and `{ name, data }` go to `load()`, which checks them itself.
  if (isUint8Array(source) || "data" in source || isArrayBuffer(source)) return source;
  // A `URL` is the only one with `href`; `Request` and `Response` have `url`.
  if (has(source, "href", "string") && has(source, "pathname", "string")) {
    const url = source as URLLike;
    return fetched(url.href, url.pathname, options, download);
  }
  if (has(source, "ok", "boolean") && has(source, "status", "number")) {
    const response = source as ResponseLike;
    return fromResponse(response, response.url, response.url, download);
  }
  if (has(source, "url", "string") && has(source, "method", "string")) {
    const request = source as RequestLike;
    return fetched(request, request.url, options, download);
  }
  if (has(source, "size", "number") && has(source, "arrayBuffer", "function")) {
    return fromBlob(source as BlobLike, download);
  }
  throw notASource(index);
}

/** A `Blob`'s bytes, under a `File`'s name. */
async function fromBlob(blob: BlobLike, download: Download | undefined): Promise<LoadSource> {
  const data = new Uint8Array(await blob.arrayBuffer());
  download?.report(data.length, data.length);
  return named(blob.name, data);
}

/** Fetch `input` and read the response, naming the file after `url`. */
async function fetched(
  input: string | RequestLike,
  url: string,
  options: OpenOptions,
  download: Download | undefined,
): Promise<LoadSource> {
  const href = typeof input === "string" ? input : input.url;
  const fetchFn = options.fetch ?? (typeof fetch === "function" ? fetch : undefined);
  if (!fetchFn) {
    throw new TypeError(`${href}: no global fetch on this platform; pass options.fetch`);
  }
  let response: ResponseLike;
  try {
    // A `Request` has a signal of its own, which one passed here would replace.
    const { signal } = options;
    response = await (signal && typeof input === "string"
      ? fetchFn(input, { signal })
      : fetchFn(input));
  } catch (error) {
    throw namingUrl(error, href);
  }
  return fromResponse(response, url, href, download);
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
  // URL to name. The name tells a `TypeError` of another realm, as Node's own
  // are under Jest.
  const isTypeError = error instanceof TypeError || (isError(error) && error.name === "TypeError");
  if (!isTypeError || !href) return error;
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
 * @param href what an error names; empty for a response without a URL
 * @throws {Error} when the response is not OK
 * @throws what reading the body throws, a `TypeError` naming `href`
 */
async function fromResponse(
  response: ResponseLike,
  url: string,
  href: string,
  download: Download | undefined,
): Promise<LoadSource> {
  if (!response.ok) {
    // One that arrives once the call is over: nothing else ends its download.
    if (download?.call.over) cancelBody(response);
    const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
    throw new Error(`${href || "response"}: HTTP ${status}`);
  }
  let body: Uint8Array;
  try {
    body = download
      ? await readBody(response, download)
      : new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    throw namingUrl(error, href);
  }
  return named(fileName(url), body);
}

/**
 * What {@link readBody} uses of a `Response` beyond {@link ResponseLike}, each
 * when it is there. Not members of that type: a response of another library may
 * have a `body` or `headers` of its own kind.
 */
interface StreamedResponse {
  readonly headers?: { get?(name: string): string | null };
  readonly bodyUsed?: boolean;
  readonly body?: {
    getReader?(): {
      read(): Promise<{ done: boolean; value?: unknown }>;
      cancel(): Promise<void>;
    };
    cancel?(): Promise<void>;
  } | null;
}

/** Cancel a response's body that nobody reads, when it is a WHATWG stream. */
function cancelBody(response: ResponseLike): void {
  const { body } = response as StreamedResponse;
  if (typeof body?.getReader === "function") body.cancel?.().catch(() => {});
}

/**
 * A response's body, reported while it arrives and cancelled when the call is
 * over; in one go when it has no WHATWG stream to read.
 */
async function readBody(response: ResponseLike, download: Download): Promise<Uint8Array> {
  const { call } = download;
  const { body, bodyUsed } = response as StreamedResponse;
  // Of a used body the stream would give the rest, or nothing, as if that were
  // all; `arrayBuffer()` refuses it.
  if (bodyUsed || typeof body?.getReader !== "function") {
    const data = new Uint8Array(await response.arrayBuffer());
    download.report(data.length, data.length);
    return data;
  }

  const reader = body.getReader();
  const cancel = (): void => void reader.cancel().catch(() => {});
  const total = contentLength(response);
  const chunks: Uint8Array[] = [];
  let size = 0;
  call.cancels.add(cancel);
  try {
    for (;;) {
      // A cancelled stream reads as one that ended; the bytes are not all there.
      if (call.over) throw new Error("open() is over");
      const { done, value } = await reader.read();
      if (call.over) throw new Error("open() is over");
      if (done) break;
      if (!isUint8Array(value)) throw new TypeError("the response's body is not a stream of bytes");
      chunks.push(value);
      size += value.length;
      // A length exceeded is not that of these bytes.
      download.report(size, total !== undefined && size <= total ? total : undefined);
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    call.cancels.delete(cancel);
  }
  if (size !== total || size === 0) download.report(size, size);
  return concat(chunks, size);
}

/** The size of the body as it is read, when the headers tell. */
function contentLength(response: ResponseLike): number | undefined {
  const { headers } = response as StreamedResponse;
  if (typeof headers?.get !== "function" || headers.get("content-encoding")) return undefined;
  const length = headers.get("content-length");
  return length && /^\d+$/.test(length) ? Number(length) : undefined;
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
