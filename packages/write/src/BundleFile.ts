// Ported from UnityPy/files/BundleFile.py (MIT, © K0lb3)
import { type BundleHeader, type StreamFile, UnsupportedError } from "unity-asset-reader";

/**
 * WHATWG `TextEncoder`, declared here because the package compiles with
 * `lib: ["ES2020"]` and no DOM or node types (R4).
 */
declare const TextEncoder: { new (): { encode(input?: string): Uint8Array } };

export const UTF8 = new TextEncoder();

/** The blocks info holds the directory too. UnityPy always sets it, and so does Unity. */
const BLOCKS_AND_DIRECTORY_INFO_COMBINED = 0x40;

/** The data starts on 16 bytes; before 2020.3.34 / 2021.3.2 / 2022.1.1 the bit means encryption. */
const BLOCK_INFO_NEED_PADDING_AT_START = 0x200;

/** Block flags of a stored block, as the editor and UnityPy write them: codec 0, streamed. */
const STORED_BLOCK = 0x40;

/** The most block bytes `readBundle()` takes. One block can hold twice that. */
const MAX_DATA_SIZE = 0x7fffffff;

/** The next multiple of 16. */
const align16 = (value: number): number => Math.ceil(value / 16) * 16;

/**
 * Write a UnityFS bundle whose data is stored, not compressed.
 *
 * The files keep their order. Each starts on a multiple of 16 bytes in the
 * data, as in the uncompressed bundles the editor builds.
 *
 * Of `header.flags`, only the padding flag (0x200) is kept, and only for an
 * editor that means padding by it. The others say how the original was
 * compressed, laid out or encrypted, which the output is not.
 *
 * @param header the header of an existing bundle, as `readBundle()` returns it:
 *   the output gets its format version and Unity versions
 * @param files the files to put in the bundle, such as the `files` of
 *   `readBundle()` with some `data` replaced. The bytes are written as given
 * @returns the bundle, always a copy
 * @throws {UnsupportedError} for a bundle other than UnityFS, and for a format
 *   version outside 6 to 8
 * @throws {RangeError} for a path or Unity version with a NUL or a lone
 *   surrogate, file flags that are not a UInt32, and files of 2 GiB or more
 *   together
 */
export function writeBundle(
  header: Pick<BundleHeader, "signature" | "version" | "unityVersion" | "unityRevision" | "flags">,
  files: readonly StreamFile[],
): Uint8Array {
  const { signature, version, unityRevision } = header;
  if (signature !== "UnityFS") {
    throw new UnsupportedError("container to write", signature, "expected UnityFS");
  }
  // UnityPy gives format 9 another block layout, which core does not read.
  if (!(version === 6 || version === 7 || version === 8)) {
    throw new UnsupportedError("UnityFS format version to write", version, "expected 6 to 8");
  }

  const playerVersion = encode(header.unityVersion, "the header's unityVersion");
  const engineVersion = encode(unityRevision, "the header's unityRevision");
  let infoSize = 16 + 4 + 10 + 4; // hash, block count, one block, file count
  let dataSize = 0;
  const nodes = files.map(({ path, data, flags }) => {
    if (flags >>> 0 !== flags) {
      throw new RangeError(`file "${path}" has flags ${flags}, which are not a UInt32`);
    }
    const node = { path: encode(path, "a file path"), data, flags, offset: dataSize };
    infoSize += 8 + 8 + 4 + node.path.length;
    dataSize = align16(dataSize + data.length);
    return node;
  });
  if (dataSize > MAX_DATA_SIZE) {
    throw new RangeError(
      `the files take ${dataSize} bytes, but a bundle to read back holds at most ${MAX_DATA_SIZE}`,
    );
  }

  const revision = parseRevision(unityRevision);
  const padded =
    (header.flags & BLOCK_INFO_NEED_PADDING_AT_START) !== 0 && hasPaddingFlag(revision);
  const sizeAt = 8 + 4 + playerVersion.length + engineVersion.length;
  const headerEnd = sizeAt + 8 + 4 + 4 + 4;
  // Format 7 (Unity 2020.1+) pads the header to 16 bytes. 2019.4.15 and later
  // do too, whatever format version they write.
  const aligned = version >= 7 || (revision[0] === 2019 && isFrom(revision, 4, 15));
  const infoStart = aligned ? align16(headerEnd) : headerEnd;
  const infoEnd = infoStart + infoSize;
  const dataStart = padded ? align16(infoEnd) : infoEnd;

  const out = new Uint8Array(dataStart + dataSize);
  const view = new DataView(out.buffer);
  let at = 0;
  const bytes = (value: Uint8Array): void => {
    out.set(value, at);
    at += value.length;
  };
  const uint32 = (value: number): void => {
    view.setUint32(at, value);
    at += 4;
  };
  const int64 = (value: number): void => {
    view.setBigInt64(at, BigInt(value));
    at += 8;
  };

  bytes(encode(signature, "the header's signature"));
  uint32(version);
  bytes(playerVersion);
  bytes(engineVersion);
  int64(out.length);
  uint32(infoSize); // compressed
  uint32(infoSize); // uncompressed
  uint32(BLOCKS_AND_DIRECTORY_INFO_COMBINED | (padded ? BLOCK_INFO_NEED_PADDING_AT_START : 0));

  at = infoStart + 16; // the hash stays zero, as UnityPy writes it
  uint32(1);
  uint32(dataSize); // uncompressed
  uint32(dataSize); // compressed
  view.setUint16(at, STORED_BLOCK);
  at += 2;
  uint32(nodes.length);
  for (const { path, data, flags, offset } of nodes) {
    int64(offset);
    int64(data.length);
    uint32(flags);
    bytes(path);
    out.set(data, dataStart + offset);
  }
  return out;
}

/**
 * The NUL-terminated UTF-8 bytes of a string.
 *
 * @throws {RangeError} when they would not read back as the same string
 */
function encode(text: string, what: string): Uint8Array {
  if (text.includes("\0") || /\p{Surrogate}/u.test(text)) {
    throw new RangeError(`${what} has a NUL or a lone surrogate: ${JSON.stringify(text)}`);
  }
  return UTF8.encode(`${text}\0`);
}

type Revision = readonly [major: number, minor: number, build: number];

/** The first three numbers of a revision such as `"2019.4.15f1"`; 0 for a missing one. */
function parseRevision(text: string): Revision {
  const [major = 0, minor = 0, build = 0] = (text.match(/\d+/g) ?? []).map(Number);
  return [major, minor, build];
}

/** Whether a revision is `minor.build` or later within its major version. */
function isFrom(revision: Revision, minor: number, build: number): boolean {
  return revision[1] > minor || (revision[1] === minor && revision[2] >= build);
}

/**
 * Whether 0x200 is the padding flag for this editor: from 2020.3.34, 2021.3.2
 * and 2022.1.1. A stripped revision (`"0.0.0"`) counts as a new editor, as in
 * core's reader.
 */
function hasPaddingFlag(revision: Revision): boolean {
  switch (revision[0]) {
    case 0:
      return true;
    case 2020:
      return isFrom(revision, 3, 34);
    case 2021:
      return isFrom(revision, 3, 2);
    case 2022:
      return isFrom(revision, 1, 1);
    default:
      return revision[0] > 2022;
  }
}
