// Ported from AssetStudio/Classes/Font.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/Classes/Material.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/Classes/Mesh.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/Classes/MonoScript.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/Classes/Sprite.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/Classes/Texture2D.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/Classes/VideoClip.cs (MIT, © Perfare / RazTools / Razviar)

// What the class readers share: Unity's small structs, the version and layout
// refusals, and the end-of-object check. The functions are internal to the
// class readers. The public types are exported from the package through the
// class file each belongs to.

import type { ResourceRef } from "../env.js";
import { CorruptError, ResourceNotFoundError, UnsupportedError } from "../errors.js";
import { BuildTarget } from "../serialized/BuildTarget.js";
import { SerializedFileFormatVersion as V } from "../serialized/FormatVersion.js";
import type { ObjectReader, Vector3 } from "../serialized/ObjectReader.js";
import { baseName, type UnityVersion } from "../serialized/SerializedFile.js";
import { readCount } from "../serialized/TypeTree.js";
import type { ResourceReader } from "./registry.js";
import { readStringField } from "./strings.js";
import { atLeast } from "./version.js";

// --- structs ----------------------------------------------------------------

/** A 2D vector (upstream's `Vector2`; `Vector2f` in Unity's type trees). */
export interface Vector2 {
  x: number;
  y: number;
}

/** Four floats (Unity's `Vector4f`). */
export interface Vector4 {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** A rectangle (Unity's `Rectf`). */
export interface Rectf {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A bounding box (Unity's `AABB`): its centre and half its size. */
export interface AABB {
  m_Center: Vector3;
  m_Extent: Vector3;
}

/** A 4x4 matrix (Unity's `Matrix4x4f`), keyed `e00` to `e33`, row by row. */
export type Matrix4x4 = { [element in `e${0 | 1 | 2 | 3}${0 | 1 | 2 | 3}`]: number };

/**
 * A GUID in the shape `readTypeTree()` gives it: four `UInt32` words, keyed
 * `"data[0]"` to `"data[3]"` in that order.
 */
export type GUID = { [word: `data[${number}]`]: number };

/**
 * A 128-bit hash (Unity's `Hash128`) in the shape `readTypeTree()` gives it:
 * one number per byte, keyed `"bytes[0]"` to `"bytes[15]"` in that order.
 */
export type Hash128 = { [byte: `bytes[${number}]`]: number };

/**
 * Where a texture's image data lives when it is not stored in the object
 * (Unity's `StreamingInfo`): `size` bytes at `offset` in the resource file
 * `path`, usually a `.resS` node of the same bundle, named like
 * `archive:/CAB-<hash>/CAB-<hash>.resS`. It is the env's `ResourceRef`, so
 * `env.readResource(texture.m_StreamData, reader)` takes it as it is.
 *
 * An empty `path` means the data is inline, in the object's `image data`.
 * `offset` is `UInt64` from Unity 2020.1 on, refused at 2^53 and above (D9);
 * the reader returns the fields in Unity's order: `offset`, `size`, `path`.
 */
export type StreamingInfo = ResourceRef;

/**
 * Where an `AudioClip`'s or a `VideoClip`'s data lives (Unity's
 * `StreamedResource`): `m_Size` bytes at `m_Offset` of the resource file
 * `m_Source`, in a bundle a `.resource` node named like
 * `archive:/CAB-<hash>/CAB-<hash>.resource`.
 *
 * Unity's names, in its order. `m_Offset` and `m_Size` are `UInt64` in the
 * file (`m_Offset` a `FileSize` from 2020.1); they are byte offsets and sizes,
 * so they are `number`s here, refused at 2^53 and above (D9), where
 * `readTypeTree()` gives `bigint`s.
 */
export interface StreamedResource {
  m_Source: string;
  m_Offset: number;
  m_Size: number;
}

/** A one-byte bool, as Unity writes it: not 0 is true. */
export function readBool(reader: ObjectReader): boolean {
  return reader.readUInt8() !== 0;
}

/** A `Vector2f`. */
export function readVector2(reader: ObjectReader): Vector2 {
  return { x: reader.readFloat32(), y: reader.readFloat32() };
}

/**
 * A `Vector3f` stored as `floats` floats: three, or before Unity 5.4 four,
 * the last of which is dropped. Unlike `ObjectReader.readVector3`, which goes
 * by the file's own version, it can read an object whose version is unknown.
 */
export function readVector3(reader: ObjectReader, floats: 3 | 4): Vector3 {
  const out = { x: reader.readFloat32(), y: reader.readFloat32(), z: reader.readFloat32() };
  if (floats === 4) reader.readFloat32();
  return out;
}

/** A `Vector4f`. */
export function readVector4(reader: ObjectReader): Vector4 {
  return {
    x: reader.readFloat32(),
    y: reader.readFloat32(),
    z: reader.readFloat32(),
    w: reader.readFloat32(),
  };
}

/** A `Rectf`. */
export function readRectf(reader: ObjectReader): Rectf {
  return {
    x: reader.readFloat32(),
    y: reader.readFloat32(),
    width: reader.readFloat32(),
    height: reader.readFloat32(),
  };
}

/** A `Matrix4x4f`, `e00` to `e33`. */
export function readMatrix(reader: ObjectReader): Matrix4x4 {
  const out: Partial<Matrix4x4> = {};
  for (let row = 0; row < 4; row++) {
    for (let column = 0; column < 4; column++) {
      out[`e${row}${column}` as keyof Matrix4x4] = reader.readFloat32();
    }
  }
  return out as Matrix4x4;
}

/** A `GUID`: four `UInt32` words. */
export function readGUID(reader: ObjectReader): GUID {
  const out: GUID = {};
  for (let i = 0; i < 4; i++) out[`data[${i}]`] = reader.readUInt32();
  return out;
}

/** Sixteen bytes, keyed as `readTypeTree()` keys a `Hash128`. */
export function readHash128(reader: ObjectReader): Hash128 {
  const out: Hash128 = {};
  for (let i = 0; i < 16; i++) out[`bytes[${i}]`] = reader.readUInt8();
  return out;
}

/**
 * An `Int32` count, then that many elements.
 *
 * @param owner the class, for error messages
 * @param what the field, for error messages
 * @throws {CorruptError} when the count is negative or larger than the bytes left
 */
export function readArray<T>(
  reader: ObjectReader,
  owner: string,
  what: string,
  element: (r: ObjectReader) => T,
): T[] {
  const count = readCount(reader, `${owner} ${reader.pathId} ${what}`);
  const out: T[] = [];
  for (let i = 0; i < count; i++) out.push(element(reader));
  return out;
}

/**
 * Upstream `StreamingInfo(ObjectReader)`.
 *
 * @param owner the class, for error messages
 * @param version the Unity version whose layout the object has
 * @throws {CorruptError} when the offset is 2^53 or above (R6), or the path's
 *   byte count is negative or runs past the object's end: upstream reads
 *   either as an empty path, and so calls garbled or truncated data inline
 */
export function readStreamingInfo(
  reader: ObjectReader,
  owner: string,
  version = reader.version,
): StreamingInfo {
  // 2020.1+: the offset is 64-bit.
  const offset = atLeast(version, 2020, 1)
    ? toNumber(reader, reader.readUInt64(), owner, "m_StreamData offset")
    : reader.readUInt32();
  const size = reader.readUInt32();
  return { offset, size, path: readStringField(reader, owner, "m_StreamData path") };
}

/**
 * Read a `StreamedResource` (upstream's constructor), with `m_Source` read
 * strictly (see `readStringField`) and the two `UInt64`s as `number`s.
 *
 * @param reader the object's reader, left just past the struct
 * @param owner the class, for error messages
 * @param field the field, for error messages
 * @throws {CorruptError} when the object ends inside it, `m_Source`'s length is
 *   negative or runs past the end, or `m_Offset` or `m_Size` is 2^53 or above
 */
export function readStreamedResource(
  reader: ObjectReader,
  owner: string,
  field: string,
): StreamedResource {
  const m_Source = readStringField(reader, owner, `${field}.m_Source`);
  const m_Offset = toNumber(reader, reader.readUInt64(), owner, `${field}.m_Offset`);
  const m_Size = toNumber(reader, reader.readUInt64(), owner, `${field}.m_Size`);
  return { m_Source, m_Offset, m_Size };
}

/**
 * The bytes a `StreamedResource` names, read through the env's resource
 * resolver, the way `Texture2DData.imageData` reads `m_StreamData`.
 *
 * Upstream reads `m_Size` bytes from the end of the object when `m_Source` is
 * empty, which is past the object's data; UnityPy raises. This throws
 * `CorruptError` then (R9), as `obj.read()` does for a Texture2D without image
 * data (decided on PR #118).
 *
 * @throws {ResourceNotFoundError} when the file is not loaded, or there are no
 *   `resources` to look in (a reader not built by `load()`)
 * @throws {CorruptError} when `m_Source` is empty, and as `env.readResource`
 *   does when the range runs past the end of the file
 */
export function readStreamedData(
  reader: ObjectReader,
  resources: ResourceReader | undefined,
  { m_Source, m_Offset, m_Size }: StreamedResource,
  owner: string,
): Uint8Array {
  if (!m_Source) {
    throw new CorruptError(
      `${owner} ${reader.pathId} has no data: its resource path is empty ` +
        `(${m_Size} bytes at offset ${m_Offset} of no file)`,
    );
  }
  const ref: ResourceRef = { path: m_Source, offset: m_Offset, size: m_Size };
  // A reader built outside `load()` has no files to look in.
  if (!resources) throw new ResourceNotFoundError(m_Source, baseName(m_Source));
  return resources(ref, reader);
}

/** A `UInt64` offset or size as a `number`, refused at 2^53 and above (D9). */
function toNumber(reader: ObjectReader, value: bigint, owner: string, field: string): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CorruptError(
      `${owner} ${reader.pathId} ${field} ${value} is not a byte offset below 2^53`,
    );
  }
  return Number(value);
}

// --- versions and layouts ---------------------------------------------------

/**
 * The error refusing a version a reader has no layout for, naming the file's
 * own version string.
 */
export function refuse(reader: ObjectReader, why: string): UnsupportedError {
  const hint = `object ${reader.pathId}: ${why}`;
  return new UnsupportedError("Unity version", reader.unityVersion, hint);
}

/**
 * Refuse a file older than Unity 2019.1, the supported floor, for the readers
 * that start there. An unknown version is left to the caller's next check.
 *
 * @throws {UnsupportedError} of kind `"Unity version"`
 */
export function refuseBefore2019(reader: ObjectReader, owner: string): void {
  const stripped = reader.version.every((part) => part === 0);
  if (!stripped && !atLeast(reader.version, 2019, 1)) {
    throw refuse(
      reader,
      `the ${owner} reader reads Unity 2019.1 and later, the ` +
        "supported floor; readTypeTree() reads an older one",
    );
  }
}

/**
 * What a file of unknown version and format 18 to 21 is read as: those formats
 * are Unity 2019.1 to 2019.4 (`SerializedFileFormatVersion`), and Unity's type
 * trees give one Sprite layout from 2019.1.0a10 to 2021.1.0a2, one
 * SpriteAtlas layout from 2017.2.0b9 to 2020.2.0a7, one Mesh layout from
 * 2019.1.0a10 to 2020.1.0a19 and one Material layout from 2017.1 to
 * 2020.1.0a12. (The Shader layout changed at 2019.3; format 21 is 2019.3 and
 * 2019.4 only.)
 */
const UNITY_2019: UnityVersion = [2019, 4, 0, 0];

/**
 * The file's own version, or 2019's for an unknown version in a format only
 * 2019 writes: rule for version-gated class readers (#36, amended on
 * #123/#126), an unknown version is read only where the layout is certain
 * without it.
 *
 * @param firstFormat the oldest format, of 18 to 21, that leaves one layout of
 *   the class
 * @throws {UnsupportedError} of kind `"Unity version"` for an unknown version
 *   in any other format
 */
export function versionOr2019(
  reader: ObjectReader,
  owner: string,
  firstFormat: number = V.RefactorShareableTypeTreeData,
): UnityVersion {
  const { version, format } = reader;
  if (!version.every((part) => part === 0)) return version;
  if (format >= firstFormat && format <= V.StoresTypeDependencies) return UNITY_2019;
  throw refuse(
    reader,
    `a ${owner}'s layout depends on the Unity version, which this format ${format} file ` +
      "does not record, and its bytes cannot decide it",
  );
}

/**
 * The version whose layout an object of a player build has (see
 * {@link versionOr2019}). A reader with a version floor checks it first.
 *
 * @throws {UnsupportedError} as {@link versionOr2019}; of kind `"build target"`
 *   for an editor file
 */
export function layoutVersion(reader: ObjectReader, owner: string): UnityVersion {
  const version = versionOr2019(reader, owner);
  if (reader.platform === BuildTarget.NoTarget) {
    throw new UnsupportedError(
      "build target",
      "NoTarget",
      `object ${reader.pathId}: an editor file's ${owner} holds editor-only fields`,
    );
  }
  return version;
}

/**
 * Run `read`, which reads the fields after the ones every layout shares. With
 * the file's version unknown the layout is only assumed, so a misfit there
 * means "not that layout", which the file cannot tell apart from corruption:
 * it is refused (#36 rule, as amended on #136).
 *
 * @param layout the layout assumed, and why it is, for the error message
 * @returns what `read` returns
 * @throws {UnsupportedError} of kind `"Unity version"` for such a misfit
 * @throws {CorruptError} what `read` throws, with the version known
 */
export function assumingFit<T>(reader: ObjectReader, layout: string, read: () => T): T {
  if (!reader.version.every((part) => part === 0)) return read();
  try {
    return read();
  } catch (error) {
    if (!(error instanceof CorruptError)) throw error;
    throw refuse(reader, `the object does not fit ${layout} (${error.message})`);
  }
}

/**
 * {@link assumingFit} for the 2019 layout {@link versionOr2019} assumes in
 * formats 18 to 21.
 *
 * @throws {UnsupportedError} as {@link assumingFit}
 * @throws {CorruptError} as {@link assumingFit}
 */
export function assumingLayout(reader: ObjectReader, owner: string, read: () => void): void {
  assumingFit(reader, `2019's ${owner} layout, the only one formats 18 to 21 allow`, read);
}

/**
 * The end-of-object check: the object must end where its last field does.
 *
 * @throws {CorruptError} when bytes are left over after the last field
 */
export function endOfObject(reader: ObjectReader, owner: string): void {
  if (reader.remaining !== 0) {
    throw new CorruptError(
      `${owner} ${reader.pathId} ends at ${reader.position} of its ${reader.byteSize} bytes`,
    );
  }
}
