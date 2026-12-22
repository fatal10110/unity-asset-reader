// Ported from AssetStudio/Classes/VideoClip.cs (MIT, © Perfare / RazTools / Razviar)

import { SerializedFileFormatVersion as V } from "../serialized/FormatVersion.js";
import type { ObjectReader } from "../serialized/ObjectReader.js";
import { readNamedObject, type NamedObject } from "./NamedObject.js";
import { readPPtr, type PPtr } from "./PPtr.js";
import type { ResourceReader } from "./registry.js";
import {
  assumingFit,
  endOfObject,
  readArray,
  readStreamedData,
  readStreamedResource,
  refuse,
  type StreamedResource,
} from "./shared.js";
import { readStringField } from "./strings.js";
import { atLeast } from "./version.js";

export type { StreamedResource } from "./shared.js";

/**
 * The fields of a `VideoClip`, under Unity's names (`Width`, `Height` and the
 * misspelt `m_PixelAspecRatio*` included): keys, their order and their values
 * agree with `readTypeTree()` on the same object, except that
 * `m_ExternalResources.m_Offset` and `m_Size` are `number`s here.
 *
 * The video itself, the source file as imported (or as transcoded by the
 * editor), is `m_ExternalResources.m_Size` bytes of a resource file.
 */
export interface VideoClip extends NamedObject {
  /** The asset's path in the editor project. */
  m_OriginalPath: string;
  m_ProxyWidth: number;
  m_ProxyHeight: number;
  Width: number;
  Height: number;
  /** Unity 2017.2 and later. */
  m_PixelAspecRatioNum?: number;
  /** Unity 2017.2 and later. */
  m_PixelAspecRatioDen?: number;
  m_FrameRate: number;
  /** A `UInt64` (D9). */
  m_FrameCount: bigint;
  m_Format: number;
  /** One per audio track. */
  m_AudioChannelCount: number[];
  /** One per audio track. */
  m_AudioSampleRate: number[];
  /** One per audio track. */
  m_AudioLanguage: string[];
  /** Unity 2020.1 and later. */
  m_VideoShaders?: PPtr[];
  m_ExternalResources: StreamedResource;
  m_HasSplitAlpha: boolean;
  /** Unity 2019.2 and later. */
  m_sRGB?: boolean;
}

/**
 * Read a `VideoClip` from the object's first byte: every field of Unity's own
 * type trees for its version (UnityPy's TPK data), in their order. Upstream
 * reads the same fields but gates `m_sRGB` at 2020.1; Unity's trees have it
 * from 2019.2, and a 2019.4 fixture confirms it.
 *
 * Editor and player files share the layout after `m_Name`, so both are read.
 * The class came with Unity 5.6; an older version is refused.
 *
 * A file whose Unity version is unknown (`[0, 0, 0, 0]`) is read where its
 * SerializedFile format leaves one layout (rule for version-stripped files,
 * #36, as amended on #136): format 21 is written by 2019.3 and 2019.4 only, so
 * it has 2019.2's layout; format 22 (2020.1 on) has 2020.1's. That layout is
 * inferred, not known, so an object that does not fit it past `m_Name` (bytes
 * left over, or too few) is refused as not that layout rather than called
 * corrupt. Below 21 the formats span layouts that differ inside the object, so
 * the file is refused.
 *
 * The object must end exactly after its last field (upstream does not check).
 *
 * ponytail: the gates compare release numbers only (see `atLeast`). A 2019.2
 * alpha before a6 lacks `m_sRGB`, 2017.2.0b1 the aspect ratio, and a 2020.1
 * alpha before a7 `m_VideoShaders`. With its version kept, the first runs out
 * of bytes (CorruptError); the others shift every field after the gap, which
 * the counts, string lengths and end-of-object check are all but certain to
 * catch. A format 22 file of such an alpha with its version stripped is
 * refused as not 2020.1's layout, as any other misfit is. Compare the build
 * type if a pre-release ever matters.
 *
 * @param reader the object's reader, rewound first and left at its end
 * @throws {UnsupportedError} of kind `"Unity version"`, with the file's own
 *   `unityVersion` as `found`, for a version before 5.6, an unknown one in a
 *   file below format 21, or an unknown one whose fields after `m_Name` do not
 *   fit the layout its format gives; as `readNamedObject` does, for an editor
 *   file of unknown version
 * @throws {CorruptError} when the object ends early, a count or string length
 *   is negative or runs past its end, `m_Offset` or `m_Size` is 2^53 or above,
 *   or bytes are left over after the last field, with the version known; with
 *   it unknown, only inside `m_Name`, which every layout starts with
 */
export function readVideoClip(reader: ObjectReader): VideoClip {
  const layout = videoClipLayout(reader);
  const base = readNamedObject(reader);
  // #36 rule, as amended on #136: a stripped file's layout is inferred from the format.
  const which = layout.videoShaders ? "2020.1" : "2019.2";
  return assumingFit(
    reader,
    `${which}'s VideoClip layout, the only one format ${reader.format} allows`,
    () => readFields(reader, layout, base),
  );
}

/**
 * The fields after `m_Name`, to the end of the object.
 *
 * @throws {CorruptError} when the object ends early, a count or string length
 *   is negative or runs past its end, `m_Offset` or `m_Size` is 2^53 or above,
 *   or bytes are left over after the last field
 */
function readFields(reader: ObjectReader, layout: VideoClipLayout, base: NamedObject): VideoClip {
  // Filled in field order, so the keys come out in the order Unity wrote them.
  const out: Partial<VideoClip> & NamedObject = { ...base };
  out.m_OriginalPath = readStringField(reader, "VideoClip", "m_OriginalPath");
  out.m_ProxyWidth = reader.readUInt32();
  out.m_ProxyHeight = reader.readUInt32();
  out.Width = reader.readUInt32();
  out.Height = reader.readUInt32();
  if (layout.aspectRatio) {
    out.m_PixelAspecRatioNum = reader.readUInt32();
    out.m_PixelAspecRatioDen = reader.readUInt32();
  }
  out.m_FrameRate = reader.readFloat64();
  out.m_FrameCount = reader.readUInt64();
  out.m_Format = reader.readInt32();
  out.m_AudioChannelCount = readArray(reader, "VideoClip", "m_AudioChannelCount", (r) =>
    r.readUInt16(),
  );
  reader.align();
  out.m_AudioSampleRate = readArray(reader, "VideoClip", "m_AudioSampleRate", (r) =>
    r.readUInt32(),
  );
  out.m_AudioLanguage = readArray(reader, "VideoClip", "m_AudioLanguage", (r) =>
    readStringField(r, "VideoClip", "m_AudioLanguage entry"),
  );
  if (layout.videoShaders) {
    out.m_VideoShaders = readArray(reader, "VideoClip", "m_VideoShaders", readPPtr);
  }
  out.m_ExternalResources = readStreamedResource(reader, "VideoClip", "m_ExternalResources");
  out.m_HasSplitAlpha = reader.readUInt8() !== 0;
  // Not padded: the object ends with the last bool.
  if (layout.sRGB) out.m_sRGB = reader.readUInt8() !== 0;

  endOfObject(reader, "VideoClip");
  // Every required field was set above.
  return out as VideoClip;
}

/** Which of the fields Unity added after 5.6 a VideoClip has. */
interface VideoClipLayout {
  /** 2017.2+: `m_PixelAspecRatioNum`, `m_PixelAspecRatioDen`. */
  aspectRatio: boolean;
  /** 2019.2+: `m_sRGB`. */
  sRGB: boolean;
  /** 2020.1+: `m_VideoShaders`. */
  videoShaders: boolean;
}

/** The layout of a VideoClip, from its version or, when stripped, its format. */
function videoClipLayout(reader: ObjectReader): VideoClipLayout {
  const { version } = reader;
  if (version.every((part) => part === 0)) {
    // #36 rule for version-stripped files: here the format alone leaves one layout.
    if (reader.format >= V.LargeFilesSupport) {
      return { aspectRatio: true, sRGB: true, videoShaders: true };
    }
    if (reader.format === V.StoresTypeDependencies) {
      return { aspectRatio: true, sRGB: true, videoShaders: false };
    }
    throw refuse(reader, "below format 21 the format does not decide a VideoClip's layout");
  }
  if (!atLeast(version, 5, 6)) throw refuse(reader, "no VideoClip before Unity 5.6");
  return {
    aspectRatio: atLeast(version, 2017, 2),
    sRGB: atLeast(version, 2019, 2),
    videoShaders: atLeast(version, 2020, 1),
  };
}

/**
 * `readVideoClip` with the video bytes resolved: the `size` bytes of the
 * resource file `m_ExternalResources` names, as upstream's `m_VideoData`.
 * The registry's reader for `obj.read()`.
 *
 * @param reader the object's reader
 * @param resources how to read resource files for it; `undefined` for a reader
 *   not built by `load()`
 * @throws {ResourceNotFoundError} when the resource file is not loaded, or
 *   there are no `resources` to look in
 * @throws {CorruptError} when `m_ExternalResources.m_Source` names no file
 *   (upstream would read past the object's end), and as `readVideoClip` does
 * @throws {UnsupportedError} as `readVideoClip` does
 */
export function readVideoClipData(
  reader: ObjectReader,
  resources: ResourceReader | undefined,
): VideoClipData {
  const clip = readVideoClip(reader);
  const videoData = readStreamedData(reader, resources, clip.m_ExternalResources, "VideoClip");
  return { ...clip, videoData };
}

/**
 * A `VideoClip` as `obj.read()` returns it: every field `readVideoClip` reads,
 * plus the video bytes.
 */
export interface VideoClipData extends VideoClip {
  /**
   * The video, still encoded (the imported file, or the editor's transcode):
   * `m_ExternalResources.m_Size` bytes of the resource file it names, a view
   * into that file (R7). Named like `Texture2DData.imageData`, outside Unity's
   * `m_` names, so it never collides with a field of the file.
   */
  videoData: Uint8Array;
}
