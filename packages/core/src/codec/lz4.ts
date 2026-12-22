// Ported from AssetStudio/LZ4/LZ4.cs (MIT, © Perfare / RazTools / Razviar)

import { CorruptError } from "../errors.js";

/**
 * Shortest match the format can encode; the stored match length is biased by it
 * so that a 4-byte match fits in the token's low nibble as 0.
 */
const MIN_MATCH = 4;

/**
 * Up to this many bytes a copy goes byte by byte. A bulk copy costs a call, and
 * for a literal run a view, however short it is, and most sequences are short.
 */
const SHORT_COPY = 32;

/** A nibble of 15 means "keep adding bytes until one of them is below 255". */
const NIBBLE_MAX = 0xf;

/**
 * Most output bytes one input byte can stand for: a length continuation byte
 * adds up to 255. A literal is 1 byte for 1, and a token with its two offset
 * bytes yields at most 19.
 */
const MAX_EXPANSION = 255;

/**
 * Refuse a declared output size no LZ4 block of `compressedSize` bytes can
 * expand to, before anything of that size is allocated (#374).
 *
 * @throws {CorruptError} naming both sizes
 */
export function checkLz4Size(compressedSize: number, uncompressedSize: number): void {
  if (uncompressedSize > compressedSize * MAX_EXPANSION) {
    throw new CorruptError(
      `LZ4 block of ${compressedSize} bytes cannot expand to ${uncompressedSize} bytes`,
    );
  }
}

/**
 * Decompress one LZ4 block into a buffer of exactly `uncompressedSize` bytes.
 *
 * This is the raw block format, not the LZ4 frame format: there is no magic
 * number and no stored output size, which is why Unity keeps the size in the
 * bundle header and passes it in here. LZ4HC only changes how the *compressor*
 * searches for matches, so HC blocks decode through this same function - there
 * is no separate HC path (plan §1).
 *
 * @param src compressed block, read but never retained
 * @param uncompressedSize size the block is expected to expand to, from the caller's header
 * @returns a new `Uint8Array` of exactly `uncompressedSize` bytes
 * @throws {CorruptError} when the block is truncated, references data before
 * the start of the output, or does not expand to `uncompressedSize`; a size
 * above 255 times the block is refused before it is allocated
 */
export function decompressLz4(src: Uint8Array, uncompressedSize: number): Uint8Array {
  // A size out of this range comes from a corrupt header, so it has to leave as
  // a CorruptError rather than as the RangeError the allocation would throw:
  // R9 is what lets a caller tell a broken file from a broken caller. The
  // bundle-header guard for sizes above 2^53 still belongs to the header reader
  // (D9/R6); this only keeps the codec from leaking a different error type.
  if (!Number.isSafeInteger(uncompressedSize) || uncompressedSize < 0) {
    throw new CorruptError(`LZ4 uncompressed size ${uncompressedSize} is not a byte count`);
  }
  checkLz4Size(src.length, uncompressedSize);

  const dst = new Uint8Array(uncompressedSize);
  let srcPos = 0;
  let dstPos = 0;

  /** Next input byte, or a throw: past the end means the block was cut short. */
  const nextByte = (): number => {
    const byte = src[srcPos++];
    if (byte === undefined) {
      throw new CorruptError(`LZ4 block ends after ${src.length} bytes, mid-sequence`);
    }
    return byte;
  };

  /** An output overrun means the caller's `uncompressedSize` and the block disagree. */
  const overflow = (what: string, count: number): CorruptError =>
    new CorruptError(
      `LZ4 ${what} of ${count} bytes at ${dstPos} overflows the ${uncompressedSize}-byte output`,
    );

  /** Grow a 4-bit length by its 255-terminated continuation bytes. */
  const extendLength = (length: number): number => {
    if (length === NIBBLE_MAX) {
      let part: number;
      do {
        part = nextByte();
        length += part;
      } while (part === 0xff);
    }
    return length;
  };

  while (srcPos < src.length) {
    const token = nextByte();

    const litCount = extendLength(token >> 4);
    if (srcPos + litCount > src.length) {
      throw new CorruptError(
        `LZ4 literal run of ${litCount} bytes at ${srcPos} exceeds the ${src.length}-byte block`,
      );
    }
    if (dstPos + litCount > dst.length) throw overflow("literal run", litCount);
    if (litCount <= SHORT_COPY) {
      for (let i = 0; i < litCount; i++) dst[dstPos++] = src[srcPos++] as number;
    } else {
      dst.set(src.subarray(srcPos, srcPos + litCount), dstPos);
      srcPos += litCount;
      dstPos += litCount;
    }

    // The last sequence of a block is literals only: no offset, no match.
    if (srcPos >= src.length) break;

    const low = nextByte();
    const high = nextByte();
    const offset = low | (high << 8);
    const matchCount = extendLength(token & NIBBLE_MAX) + MIN_MATCH;

    if (offset === 0 || offset > dstPos) {
      throw new CorruptError(
        `LZ4 match offset ${offset} reaches outside the ${dstPos} bytes decoded so far`,
      );
    }
    if (dstPos + matchCount > dst.length) throw overflow("match", matchCount);

    let matchPos = dstPos - offset;
    if (matchCount > SHORT_COPY && matchCount <= offset) {
      dst.copyWithin(dstPos, matchPos, matchPos + matchCount);
      dstPos += matchCount;
    } else {
      // A short match, or an overlapping one (offset < length): that copy reads
      // bytes it is writing as it goes, which is how LZ4 encodes runs. A block
      // move would repeat the pre-existing bytes instead of the growing pattern,
      // so copy byte by byte.
      for (let i = 0; i < matchCount; i++) {
        dst[dstPos++] = dst[matchPos++] as number;
      }
    }
  }

  if (dstPos !== uncompressedSize) {
    // Wording kept from AssetStudio's BundleFile.cs so the two can be diffed.
    throw new CorruptError(
      `LZ4 decompression error, write ${dstPos} bytes but expected ${uncompressedSize} bytes`,
    );
  }
  return dst;
}
