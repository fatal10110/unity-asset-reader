import { UnsupportedError } from "../errors.js";

/**
 * Default of `LoadOptions.maxDecompressedBytes`: the most one bundle may unpack
 * to in any case, because its blocks go into one buffer (see `BundleFile.ts`).
 */
export const DEFAULT_MAX_DECOMPRESSED_BYTES = 0x7fffffff;

/** What one input may still unpack to, shared by everything nested in it (#374). */
export interface Budget {
  readonly limit: number;
  /** Bytes unpacked so far. */
  used: number;
}

/**
 * Refuse `bytes` more unpacked bytes when they do not fit, without counting them.
 *
 * Call it with a declared size before allocating it.
 *
 * @throws {UnsupportedError} `kind` `"decompressed size"`, `found` the total the
 *   input would have reached
 */
export function checkBudget(budget: Budget, bytes: number): void {
  const total = budget.used + bytes;
  if (total > budget.limit) {
    throw new UnsupportedError(
      "decompressed size",
      total,
      `above the ${budget.limit} byte limit of maxDecompressedBytes`,
    );
  }
}

/** {@link checkBudget}, then count the bytes. */
export function spend(budget: Budget, bytes: number): void {
  checkBudget(budget, bytes);
  budget.used += bytes;
}

/**
 * The `maxDecompressedBytes` option, checked, or its default.
 *
 * @throws {TypeError} when it is not a number
 * @throws {RangeError} when it is not a whole number of bytes from 0 to 2^53 - 1
 */
export function readLimitOption(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_DECOMPRESSED_BYTES;
  if (typeof value !== "number") throw new TypeError("maxDecompressedBytes must be a number");
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`maxDecompressedBytes ${value} is not a byte count`);
  }
  return value;
}
