/**
 * Errors thrown by the reader.
 *
 * R9: unsupported input must say what was found, and callers must be able to
 * tell "this file is fine, we just cannot read it" from "this file is broken".
 * Those are different classes rather than a flag, so a `catch` can branch on
 * them directly.
 *
 * A file that was not handed over, a resource file or a SerializedFile, is a
 * third case, neither of those: {@link ResourceNotFoundError}, which a caller
 * can answer by loading it.
 *
 * ponytail: no shared base class - three classes, and `instanceof` on each
 * covers every caller so far (a caller that catches the third answers it by
 * loading the missing file). Add one if something needs to catch all reader
 * errors.
 */

/**
 * Input is well-formed but uses something this library does not implement:
 * a compression type, container signature or format version.
 *
 * @example
 * throw new UnsupportedError("compression type", "LZHAM");
 * // → "unsupported compression type: LZHAM"
 */
export class UnsupportedError extends Error {
  override readonly name = "UnsupportedError";

  /** What sort of thing is unsupported, e.g. `"compression type"`. */
  readonly kind: string;

  /** The offending value, so callers can report it without parsing `message`. */
  readonly found: string | number;

  constructor(kind: string, found: string | number, hint?: string) {
    super(`unsupported ${kind}: ${found}${hint ? ` (${hint})` : ""}`);
    this.kind = kind;
    this.found = found;
  }
}

/**
 * Input claims to be something this library reads, but does not hold together:
 * truncated data, a size that disagrees with its header, a bad magic number.
 *
 * Never thrown for input we simply do not support - that is
 * {@link UnsupportedError}.
 *
 * @example
 * throw new CorruptError(`block wrote ${written} bytes but expected ${size}`);
 */
export class CorruptError extends Error {
  override readonly name = "CorruptError";

  constructor(message: string) {
    super(message);
  }
}

/**
 * A file that a loaded file refers to is not among the loaded files: the
 * resource file a reference names (`ResourceRef`, `.resS` / `.resource`), or the
 * SerializedFile a pointer leads into (`resolveOrThrow()`). Pass it to `load()`
 * alongside the file that refers to it.
 *
 * Neither {@link UnsupportedError} nor {@link CorruptError}: the file may be
 * fine, it just was not handed over.
 */
export class ResourceNotFoundError extends Error {
  override readonly name = "ResourceNotFoundError";

  /** The path as the reference holds it; for a SerializedFile, its file name. */
  readonly path: string;

  /** The file name that was looked for: the last component of {@link path}. */
  readonly fileName: string;

  /**
   * @param path the path as the reference holds it
   * @param fileName its last component; empty when the path names no file,
   *   which upstream readers take to mean the data is inline in the object
   * @param message the error message, for a file that is not a resource file;
   *   by default it says that the resource file is not loaded, or that the path
   *   names no file
   */
  constructor(path: string, fileName: string, message?: string) {
    super(
      message ??
        (fileName
          ? `resource file ${fileName} is not loaded (referenced as ${path})`
          : `resource path "${path}" names no file: the data is inline in the object`),
    );
    this.path = path;
    this.fileName = fileName;
  }
}

/** Where a {@link Failure} is: which item an API left out. */
export interface FailureWhere {
  /**
   * The file: a bundle node's path (`"CAB-<hash>"`) or a loose file's name, as
   * `Asset.file` has it, or the path on disk of a file that could not be
   * opened. Absent when it is not known.
   */
  file?: string;
  /**
   * The containers the file came out of, outermost first and joined by `": "`
   * as error messages have them (`"a.bundle"`, `"game.data: data.unity3d"`).
   * Absent for a loose file, or when the API does not know them.
   */
  container?: string;
  /** The object's path id. Absent when the item is a whole file. */
  pathId?: bigint;
  /**
   * The part of the object, when the item is less than an object: what it is
   * (`"submesh"`) and its index in the object's own list of them.
   */
  part?: { kind: string; index: number };
}

/** One item an API left out of its result, as {@link OnError} reports it. */
export interface Failure {
  where: FailureWhere;
  /** The error the API throws for this item under `onError: "throw"`. */
  error: Error;
}

/**
 * What an API that reads many items does with one that fails (its `onError`
 * option):
 *
 * - `"throw"`, always the default: throw the item's error;
 * - `"skip"`: leave the item out and go on;
 * - a function: leave the item out, call the function with the
 *   {@link Failure}, and go on. It is called synchronously; what it throws
 *   ends the call that ran it.
 *
 * A failure that is not one item's own throws whatever `onError` is.
 */
export type OnError = "throw" | "skip" | ((failure: Failure) => void);

/**
 * Whether `value` is an error, of this realm or another one: under Jest, those of
 * the platform (`fetch`, streams) are of another. Internal: not exported from
 * the package.
 */
export function isError(value: unknown): value is Error {
  return value instanceof Error || Object.prototype.toString.call(value) === "[object Error]";
}

/**
 * What to call with each failure under `onError`, or `undefined` when a
 * failure throws. Internal: not exported from the package.
 *
 * @param api the function the option was given to, for the message
 * @throws {TypeError} for a value that is no {@link OnError}
 */
export function failureReporter(
  onError: OnError | undefined,
  api: string,
): ((failure: Failure) => void) | undefined {
  if (onError === undefined || onError === "throw") return undefined;
  if (onError === "skip") return () => {};
  if (typeof onError === "function") return onError;
  throw new TypeError(
    `${api}: onError must be "throw", "skip" or a function, got ${String(onError)}`,
  );
}
