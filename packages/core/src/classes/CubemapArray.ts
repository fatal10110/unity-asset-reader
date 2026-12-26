// No AssetStudio or UnityPy reader to port: AssetStudio has no such class, and
// UnityPy reads it through its type tree. The layout and its version gates are
// Unity's own player type trees (UnityPy's TPK data, fixtures/tpk-trees.json),
// from Unity 2019.1, the supported floor (#357).

import type { ObjectReader } from "../serialized/ObjectReader.js";
import { readCount } from "../serialized/TypeTree.js";
import { endOfObject, readBool, readStreamingInfo, refuseBefore2019 } from "./shared.js";
import { readTexture, type Texture } from "./Texture.js";
import type { Texture3D } from "./Texture2DArray.js";
import { readTextureSettings } from "./Texture2D.js";
import { atLeast } from "./version.js";

/**
 * The fields of a `CubemapArray` (class 188), as a player build stores them,
 * under Unity's names, as {@link Texture3D}'s are. The faces are square, so
 * there is an `m_Width` and no `m_Height`.
 *
 * The image data holds the cubes one after another, each as its six faces in
 * Unity's `CubemapFace` order (+X, -X, +Y, -Y, +Z, -Z), each face with its own
 * mip levels, largest first, so each face is
 * `m_DataSize / (6 * m_CubemapCount)` bytes.
 */
export interface CubemapArray extends Omit<Texture3D, "m_Height" | "m_Depth"> {
  /** The number of cubes, six faces each. */
  m_CubemapCount: number;
}

/**
 * Read a `CubemapArray` from the object's first byte, every field through
 * `m_StreamData`. Unity 2019.1 and later only, the supported floor.
 *
 * The object must end exactly where `m_StreamData` does, so a layout this
 * reader does not know is refused rather than returned half-read. The gates
 * compare release numbers only, as `readTexture` explains: an alpha of 2020.2
 * (before `m_UsageMode`) may be misread or refused.
 *
 * @param reader the object's reader, rewound first and left at its end
 * @throws {UnsupportedError} of kind `"Unity version"` before Unity 2019.1 or
 *   for an unknown version; of kind `"build target"` for an editor file
 * @throws {CorruptError} when the object ends early, the `m_Name`,
 *   `image data` or `m_StreamData.path` byte count is negative or runs past
 *   its end, `m_StreamData.offset` is 2^53 or above, or bytes are left over
 *   after the last field
 */
export function readCubemapArray(reader: ObjectReader): CubemapArray {
  const owner = "CubemapArray";
  refuseBefore2019(reader, owner);

  // Filled in field order, so the keys come out in the order Unity wrote them.
  const out: Partial<CubemapArray> & Texture = { ...readTexture(reader) };
  out.m_ColorSpace = reader.readInt32();
  out.m_Format = reader.readInt32();
  out.m_Width = reader.readInt32();
  out.m_CubemapCount = reader.readInt32();
  out.m_MipCount = reader.readInt32();
  out.m_DataSize = reader.readUInt32();
  out.m_TextureSettings = readTextureSettings(reader);
  // 2020.2+.
  if (atLeast(reader.version, 2020, 2)) out.m_UsageMode = reader.readInt32();
  out.m_IsReadable = readBool(reader);
  reader.align();
  out["image data"] = reader.readBytes(readCount(reader, "image data byte"));
  reader.align();
  out.m_StreamData = readStreamingInfo(reader, owner);
  endOfObject(reader, owner);
  // Every required field was set above.
  return out as CubemapArray;
}
