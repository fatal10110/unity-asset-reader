/**
 * gzip (RFC 1952) and zlib (RFC 1950) wrappers.
 *
 * gzip and zlib go through the platform's `DecompressionStream`, which every
 * target has (browsers, workers, Deno, Node >= 18): no dependency, and native
 * speed. It is async, so these two are the only promises among the codecs, and
 * nothing in the sync parse path calls them (D4, revision 2026-11-26a): `open()`
 * unwraps a gzip-wrapped input before its sync `load()`.
 *
 * The stream checks the trailer itself - CRC32 and ISIZE for gzip, Adler-32 for
 * zlib - and rejects a truncated stream or a damaged one, so a rejection is all
 * there is to turn into a {@link CorruptError} (R9). Bytes after the end of a
 * zlib stream are the platform's call: newer runtimes reject them, Node 20 and
 * 22.12 drop them and return the stream's own bytes. After a gzip stream those
 * two drop only zeros.
 */

import { CorruptError, UnsupportedError, isError } from "../errors.js";
import { spend, type Budget } from "./budget.js";

// The package compiles with `lib: ["ES2020"]` and no DOM types (R4), so the
// WHATWG `DecompressionStream` is declared here by the members used.
declare const DecompressionStream: new (
  format: "gzip" | "deflate",
) => {
  readonly readable: {
    getReader(): {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel(): Promise<void>;
    };
  };
  readonly writable: {
    getWriter(): { write(chunk: Uint8Array): Promise<void>; close(): Promise<void> };
  };
};

/**
 * Decompress a gzip stream with the platform's `DecompressionStream("gzip")`.
 *
 * Async, unlike every other codec here: `load()` refuses a gzip-wrapped file,
 * and `open()` calls this to unwrap one first.
 *
 * @param data a complete gzip stream (magic `1f 8b`). Unity writes one member;
 *   whether several concatenated members are joined is the platform's call
 *   (Node joins them).
 * @returns the decompressed bytes
 * @throws {CorruptError} (as a rejection) for bad magic, truncated input, a
 *   damaged deflate stream, a CRC32 or length trailer that disagrees with the
 *   output, or bytes after the end of the stream; never partial output. Zero
 *   padding there is refused too, except by Node 20 and Node 22.12, which drop it
 */
export function gunzip(data: Uint8Array): Promise<Uint8Array> {
  return inflate(data, "gzip", "gzip");
}

/**
 * {@link gunzip} for `open()`: counts the output against `budget` while it
 * arrives, and stops the stream at the first chunk that does not fit, or that
 * arrives once `call` is over.
 *
 * @throws {UnsupportedError} (as a rejection) when the output does not fit
 * @throws {CorruptError} as {@link gunzip}
 */
export function gunzipWithin(
  data: Uint8Array,
  budget: Budget,
  call?: { readonly over: boolean },
): Promise<Uint8Array> {
  return inflate(data, "gzip", "gzip", budget, call);
}

/**
 * Decompress a zlib stream with the platform's `DecompressionStream("deflate")`.
 *
 * @param data one complete zlib stream (RFC 1950 header, not raw deflate)
 * @returns the decompressed bytes
 * @throws {CorruptError} (as a rejection) for truncated input, a damaged
 *   stream or an Adler-32 trailer that disagrees with the output; never partial
 *   output. Bytes after the end of the stream reject on newer runtimes and are
 *   dropped on others (Node 20, Node 22.12).
 */
export function unzlib(data: Uint8Array): Promise<Uint8Array> {
  return inflate(data, "deflate", "zlib");
}

/**
 * Run `data` through a `DecompressionStream`, reporting whatever it rejects as a
 * {@link CorruptError}.
 *
 * The input is written while the output is read: the stream applies
 * backpressure, so writing everything first would stall on a large input.
 *
 * @param budget what the output is counted against; unlimited without one
 * @param call the call the output is for; once it is over, nobody wants the rest
 */
async function inflate(
  data: Uint8Array,
  format: "gzip" | "deflate",
  label: string,
  budget?: Budget,
  call?: { readonly over: boolean },
): Promise<Uint8Array> {
  // The stream refuses shared memory, which would read as corrupt input.
  data = unshared(data);
  // Outside the `try`: a platform without the stream is not corrupt input.
  const stream = new DecompressionStream(format);
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    const writer = stream.writable.getWriter();
    const written = writer.write(data).then(() => writer.close());
    // A corrupt stream rejects the write side as well as the read side; the
    // read side reports it first, so this one must not go unhandled meanwhile.
    written.catch(() => {});
    for (;;) {
      const { done, value } = await reader.read();
      if (call?.over) throw new Error("the call that wanted the output is over");
      if (done) break;
      if (value) {
        if (budget) spend(budget, value.length);
        chunks.push(value);
        size += value.length;
      }
    }
    await written;
  } catch (cause) {
    // Over the budget, or not wanted any more, which is not corruption: stop
    // inflating the rest.
    if (cause instanceof UnsupportedError || call?.over) {
      reader.cancel().catch(() => {});
      throw cause;
    }
    throw new CorruptError(
      `${label} stream of ${data.length} bytes failed to inflate: ${reason(cause)}`,
    );
  }
  return concat(chunks, size);
}

/** `chunks`, `size` bytes in all, as one array: the chunk itself when there is only one. */
export function concat(chunks: readonly Uint8Array[], size: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/**
 * `data`, or a copy of it when it is in shared memory: browsers' `TextDecoder`
 * and `DecompressionStream` refuse bytes there. The tag, not `instanceof`: pages
 * that are not cross-origin isolated have no global `SharedArrayBuffer`.
 */
export function unshared(data: Uint8Array): Uint8Array {
  const shared = Object.prototype.toString.call(data.buffer) === "[object SharedArrayBuffer]";
  return shared ? new Uint8Array(data) : data;
}

/** What went wrong: Node's zlib errors carry only a `code` (`Z_DATA_ERROR`). */
function reason(cause: unknown): string {
  if (!isError(cause)) return String(cause);
  const code = (cause as { code?: unknown }).code;
  if (cause.message) return cause.message;
  return typeof code === "string" ? code : cause.name;
}
