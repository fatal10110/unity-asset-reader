// Ported from UnityPy/files/SerializedFile.py (MIT, © K0lb3)
// Ported from UnityPy/files/ObjectReader.py (MIT, © K0lb3)
import {
  CorruptError,
  type ObjectInfo,
  readSerializedFile,
  SerializedFileFormatVersion as V,
  UnsupportedError,
} from "unity-asset-reader";

/**
 * Objects move by multiples of this, so each keeps the alignment it had, up to
 * 16. Unity starts objects on 8 bytes, or 16 (the fixtures have both); UnityPy
 * always writes 8.
 */
const ALIGNMENT = 16;

/** Object sizes are UInt32 in every format; before format 22, offsets are too. */
const UINT32_MAX = 0xffffffff;

/** Bytes of the input that stay together in the output, or one changed object. */
interface Piece {
  /** Where it is in the input. */
  start: number;
  end: number;
  /** The new bytes of a changed object; `null` to copy the input's. */
  changed: Uint8Array | null;
  /** The objects in it: one if changed, else one or more that share bytes. */
  objects: ObjectInfo[];
}

/**
 * Write a SerializedFile back with the bytes of some objects replaced.
 *
 * Objects keep their order, and each starts at the alignment it had. The header
 * and metadata (types, path ids, script types, externals) are copied; only the
 * file size and the object table's offsets and sizes change. With no changes
 * the output equals the input.
 *
 * An object that shares bytes with a changed one keeps its own: the changed
 * object gets a place of its own. Bytes that belong to no object count as
 * padding, and can be cut or zero-filled after a changed object.
 *
 * @param data the whole SerializedFile, such as the `data` of one of `load().files`
 * @param changes the new bytes of each object to change, by path id; an object
 *   may get longer, shorter or empty. The bytes are written as given, so they
 *   have to be in the file's own layout and byte order
 * @returns the new file, always a copy
 * @throws {RangeError} for a path id the file does not have, and for an object
 *   or file size its format cannot hold
 * @throws {UnsupportedError} for a format version outside 9 to 23
 * @throws {CorruptError} when the file cannot be read, its size is not the one
 *   its header has, an object lies outside the object data, or a path id is
 *   listed twice
 */
export function writeSerializedFile(
  data: Uint8Array,
  changes: ReadonlyMap<bigint, Uint8Array>,
): Uint8Array {
  const { header, bigEndian, objects } = readSerializedFile(data);
  const format = header.version;
  // Before 3.5 (format 9) the metadata follows the object data; no fixture has it.
  // Core also reads 6000.7's format 26, whose files have not been tested here.
  if (format < V.Unknown_9 || format > V.TypeTreeWithHeader) {
    throw new UnsupportedError(
      "SerializedFile format version to write",
      format,
      "expected 9 to 23",
    );
  }
  if (header.fileSize !== data.length) {
    throw new CorruptError(
      `the header gives a file size of ${header.fileSize} bytes, but the file has ${data.length}`,
    );
  }
  const large = format >= V.LargeFilesSupport;
  const metadataEnd = (large ? 48 : 20) + header.metadataSize;
  checkObjects(objects, metadataEnd, data.length);
  checkChanges(objects, changes);

  // Place the pieces. A piece starts where it did, modulo the alignment, so one
  // that follows only unchanged pieces moves by nothing.
  const pieces = toPieces(objects, changes);
  const starts: number[] = [];
  let oldEnd = metadataEnd;
  let newEnd = metadataEnd;
  for (const { start, end, changed } of pieces) {
    const gap = Math.max(start - oldEnd, 0);
    const shift = (start - newEnd) % ALIGNMENT;
    const newStart = newEnd + (shift < 0 ? shift + ALIGNMENT : shift) + (gap - (gap % ALIGNMENT));
    starts.push(newStart);
    newEnd = newStart + (changed ? changed.length : end - start);
    oldEnd = Math.max(oldEnd, end);
  }
  const fileSize = newEnd + data.length - oldEnd;
  if (!large && fileSize > UINT32_MAX) {
    throw new RangeError(
      `the file would take ${fileSize} bytes, but format ${format} holds at most ${UINT32_MAX}`,
    );
  }

  const out = new Uint8Array(fileSize);
  const view = new DataView(out.buffer);
  out.set(data.subarray(0, metadataEnd));
  if (large) view.setBigInt64(24, BigInt(fileSize));
  else view.setUint32(4, fileSize);

  oldEnd = metadataEnd;
  newEnd = metadataEnd;
  pieces.forEach(({ start, end, changed, objects: inside }, i) => {
    const newStart = starts[i]!;
    // The padding before the piece, as much of it as fits.
    const padding = Math.min(newStart - newEnd, Math.max(start - oldEnd, 0));
    out.set(data.subarray(start - padding, start), newStart - padding);
    const bytes = changed ?? data.subarray(start, end);
    out.set(bytes, newStart);
    newEnd = newStart + bytes.length;
    oldEnd = Math.max(oldEnd, end);

    for (const object of inside) {
      const at = object.byteStartPosition;
      const byteStart = newStart + (object.byteStart - start) - header.dataOffset;
      if (large) view.setBigInt64(at, BigInt(byteStart), !bigEndian);
      else view.setUint32(at, byteStart, !bigEndian);
      view.setUint32(at + (large ? 8 : 4), changed?.length ?? object.byteSize, !bigEndian);
    }
  });
  out.set(data.subarray(oldEnd), newEnd);
  return out;
}

/** Refuse an object table that does not say where each object is. */
function checkObjects(objects: ObjectInfo[], metadataEnd: number, fileSize: number): void {
  const seen = new Set<bigint>();
  for (const { pathId, byteStart, byteSize } of objects) {
    if (seen.has(pathId)) throw new CorruptError(`object table lists path id ${pathId} twice`);
    seen.add(pathId);
    if (byteStart < metadataEnd || byteStart + byteSize > fileSize) {
      throw new CorruptError(
        `object ${pathId} at ${byteStart} of ${byteSize} bytes is outside the object data, ` +
          `${metadataEnd} to ${fileSize}`,
      );
    }
  }
}

/** Refuse changes the file cannot take. */
function checkChanges(objects: ObjectInfo[], changes: ReadonlyMap<bigint, Uint8Array>): void {
  const known = new Set(objects.map((object) => object.pathId));
  for (const [pathId, bytes] of changes) {
    if (!known.has(pathId)) throw new RangeError(`the file has no object with path id ${pathId}`);
    if (bytes.length > UINT32_MAX) {
      throw new RangeError(
        `object ${pathId} would take ${bytes.length} bytes, but a SerializedFile holds at most ` +
          `${UINT32_MAX} per object`,
      );
    }
  }
}

/**
 * Cut the object data into pieces, in the order of the input: each changed object
 * by itself, and the others together with those they share bytes with.
 */
function toPieces(objects: ObjectInfo[], changes: ReadonlyMap<bigint, Uint8Array>): Piece[] {
  const pieces: Piece[] = [];
  let shared: Piece | undefined;
  const sorted = [...objects].sort((a, b) => a.byteStart - b.byteStart || a.byteSize - b.byteSize);
  for (const object of sorted) {
    const start = object.byteStart;
    const end = start + object.byteSize;
    const changed = changes.get(object.pathId) ?? null;
    if (!changed && shared && start < shared.end) {
      shared.objects.push(object);
      shared.end = Math.max(shared.end, end);
      continue;
    }
    const piece = { start, end, changed, objects: [object] };
    pieces.push(piece);
    if (!changed) shared = piece;
  }
  return pieces;
}
