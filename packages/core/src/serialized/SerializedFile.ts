// Ported from AssetStudio/SerializedFile.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/SerializedFileHeader.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/ObjectInfo.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/FileIdentifier.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/LocalSerializedObjectIdentifier.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/BuildType.cs (MIT, © Perfare / RazTools / Razviar)

import { CorruptError, UnsupportedError } from "../errors.js";
import { BinaryReader, toSize } from "../io/BinaryReader.js";
import { BuildTarget, toBuildTarget } from "./BuildTarget.js";
import { SerializedFileFormatVersion as V } from "./FormatVersion.js";
import {
  readCount,
  readSerializedType,
  readSharedSubtrees,
  type CopiedNodes,
  type SerializedType,
  type SharedHashes,
} from "./TypeTree.js";
import { limitFileValues } from "./TypeTreeReader.js";

/** Size of an external's GUID. */
const GUID_SIZE = 16;

/** What upstream assumes a file too old to name its editor was written by. */
const DEFAULT_UNITY_VERSION = "2.5.0f5";

/**
 * The editor version a build with `AssetBundleStripUnityVersion` writes, in the
 * SerializedFile and in the bundle header alike (upstream `IsVersionStripped`).
 * Internal: not exported from the package.
 */
export const STRIPPED_VERSION = "0.0.0";

/**
 * Most bytes the objects of one file may take together, as a multiple of the
 * file (#496). Upstream has no limit.
 *
 * Unity writes objects one after the other, so together they are smaller than
 * the file; the largest share over the fixtures is 0.99. Only objects that share
 * bytes go above, and reading them costs memory for each one.
 */
const MAX_OBJECT_BYTES_PER_FILE_BYTE = 8;

/** The fixed header every SerializedFile starts with, always big-endian. */
export interface SerializedFileHeader {
  /** Bytes of metadata (types, objects, externals, ...) after the header. */
  metadataSize: number;
  /** Size of the whole file as the header records it. */
  fileSize: number;
  /** Format version, 2 to 23 or 26; see `SerializedFileFormatVersion`. */
  version: number;
  /** Where object data starts; object `byteStart`s are relative to it on disk. */
  dataOffset: number;
  /** 0 = metadata is little-endian, anything else = big-endian. */
  endianess: number;
  /** Three bytes after `endianess` (format 9+); empty before. */
  reserved: Uint8Array;
}

/** One entry of the object table (upstream `ObjectInfo`). */
export interface ObjectInfo {
  /** Object id within this file, always `bigint` (D9). */
  pathId: bigint;
  /** Absolute offset of the object's data in the file (`dataOffset` added). */
  byteStart: number;
  /** Size of the object's data in bytes. */
  byteSize: number;
  /**
   * Where the table entry stores its `byteStart`, an absolute offset in the file:
   * relative to `dataOffset`, Int64 in format 22+ and UInt32 before. `byteSize`
   * follows it, always UInt32. Lets a writer change both in place.
   */
  byteStartPosition: number;
  /** Format 16+: index into `types`; before, the class id itself. */
  typeId: number;
  /** Unity class id. */
  classId: number;
  /** The object's type entry; `null` when none matches (pre-format-16 only). */
  serializedType: SerializedType | null;
  /** Before format 11; 0 after. */
  isDestroyed: number;
  /** Formats 15 and 16 only; 0 otherwise. */
  stripped: number;
}

/** A script referenced by the file (upstream `LocalSerializedObjectIdentifier`). */
export interface LocalSerializedObjectIdentifier {
  /** 0 for this file, otherwise 1 + an index into `externals`. */
  localSerializedFileIndex: number;
  /** Path id of the `MonoScript` in that file (D9). */
  localIdentifierInFile: bigint;
}

/** Another file this one references (upstream `FileIdentifier`). */
export interface FileIdentifier {
  /** Raw 16-byte GUID (format 5+), a view into the file (R7); `null` before. */
  guid: Uint8Array | null;
  /**
   * Format 5+; `null` before. 0 = non-asset, 1 = deprecated cached asset,
   * 2 = serialized asset, 3 = meta asset.
   */
  type: number | null;
  /** Path as written, e.g. `"archive:/CAB-1234/CAB-1234"`. */
  pathName: string;
  /** Last component of `pathName`, e.g. `"CAB-1234"`. */
  fileName: string;
}

/** Major, minor, patch and build number of a Unity version string. */
export type UnityVersion = readonly [major: number, minor: number, patch: number, build: number];

/** A parsed SerializedFile: header and metadata, with object data left in place. */
export interface SerializedFile {
  header: SerializedFileHeader;
  /**
   * Editor version exactly as written, suffix included: typetree-stripped files
   * carry one, e.g. `"6000.3.25f1\n2"`. `"2.5.0f5"` before format 7.
   */
  unityVersion: string;
  /**
   * The version parsed from the leading `major.minor.patch<type>build` of
   * `unityVersion`, suffix ignored. `[0, 0, 0, 0]` before format 7, which
   * names no editor, and for the stripped placeholder `"0.0.0"`.
   */
  version: UnityVersion;
  /**
   * Release type of the editor (upstream `buildType`): the letters after the
   * leading `major.minor.patch` of `unityVersion`, suffix ignored, such as `"f"`
   * (final), `"p"` (patch), `"b"` (beta) or `"a"` (alpha). `""` when there are
   * none, and like `version` before format 7 and for the placeholder `"0.0.0"`.
   */
  buildType: string;
  /** Format 8+; `UnknownPlatform` before, or when the value is not one upstream knows. */
  targetPlatform: BuildTarget;
  /** Byte order of the metadata and object data. */
  bigEndian: boolean;
  /** Format 13+; always `true` before. */
  enableTypeTree: boolean;
  types: SerializedType[];
  /** Formats 7 to 13: non-zero when path ids are 64-bit; 0 otherwise. */
  bigIdEnabled: number;
  objects: ObjectInfo[];
  /** Format 11+; empty before. */
  scriptTypes: LocalSerializedObjectIdentifier[];
  externals: FileIdentifier[];
  /** Format 20+ (`[SerializeReference]` types); empty before. */
  refTypes: SerializedType[];
  /** Format 5+; `""` before. */
  userInformation: string;
}

/**
 * Parse a SerializedFile's header and metadata: editor version, platform,
 * types, object table, script types, externals and ref types.
 *
 * Object data is not read; each {@link ObjectInfo} says where it is. Every
 * format version AssetStudio handles is ported (2 to 22), with format 23's
 * type-tree additions from UnityPy and format 26 worked out from bundles built
 * with 6000.7. Formats 21–23 and 26 have editor-built fixtures.
 *
 * @param data the whole SerializedFile, e.g. one of `load().files`; kept by
 *   reference, and hashes and GUIDs in the result are views into it (R7)
 * @returns the header and metadata
 * @throws {UnsupportedError} for a format version outside 2 to 23 and other than 26
 * @throws {CorruptError} when the metadata is truncated or holds a count,
 *   offset or type index that cannot be right, or when objects share bytes and
 *   together take more than 8 times the file
 */
export function readSerializedFile(data: Uint8Array): SerializedFile {
  return readSerializedFileWithin(data, { count: 0 });
}

/**
 * {@link readSerializedFile} for a file that is one of several in an input.
 *
 * @param copied the type tree nodes copied for the input's files so far; counted up
 */
export function readSerializedFileWithin(data: Uint8Array, copied: CopiedNodes): SerializedFile {
  const reader = new BinaryReader(data, "big");

  const header: SerializedFileHeader = {
    metadataSize: reader.readUInt32(),
    fileSize: reader.readUInt32(),
    version: reader.readUInt32(),
    dataOffset: reader.readUInt32(),
    endianess: 0,
    reserved: new Uint8Array(0),
  };
  const format = header.version;
  const known = format > V.Unsupported && format <= V.TypeTreeWithHeader;
  if (!known && format !== V.SharedSubtrees) {
    throw new UnsupportedError("SerializedFile format version", format, "expected 2 to 23 or 26");
  }

  if (format >= V.Unknown_9) {
    header.endianess = reader.readUInt8();
    header.reserved = reader.readBytes(3);
  } else {
    // Before 3.5 (format 9) the metadata, endianness byte first, sits at the end.
    if (header.metadataSize > header.fileSize || header.fileSize > data.length) {
      throw new CorruptError(
        `metadata of ${header.metadataSize} bytes does not end a file of ` +
          `${header.fileSize} bytes (${data.length} given)`,
      );
    }
    reader.position = header.fileSize - header.metadataSize;
    header.endianess = reader.readUInt8();
  }

  // 2020.1+ (format 22): 64-bit sizes follow, superseding the 32-bit ones.
  if (format >= V.LargeFilesSupport) {
    header.metadataSize = reader.readUInt32();
    header.fileSize = toSize(reader.readInt64(), "file size");
    header.dataOffset = toSize(reader.readInt64(), "data offset");
    reader.readInt64(); // reserved
  }

  // From format 9 the metadata follows the header, so a file cut inside it is
  // caught here - otherwise a cut in a trailing C string reads as a shorter
  // string rather than as an error.
  if (format >= V.Unknown_9 && reader.position + header.metadataSize > data.length) {
    throw new CorruptError(
      `metadata of ${header.metadataSize} bytes at offset ${reader.position} runs past ` +
        `the end of ${data.length} bytes`,
    );
  }

  if (header.endianess === 0) reader.endian = "little";

  let unityVersion = DEFAULT_UNITY_VERSION;
  let version: UnityVersion = [0, 0, 0, 0];
  let buildType = "";
  if (format >= V.Unknown_7) {
    unityVersion = reader.readStringToNull();
    ({ version, buildType } = parseUnityVersion(unityVersion));
  }
  const targetPlatform =
    format >= V.Unknown_8 ? toBuildTarget(reader.readInt32()) : BuildTarget.UnknownPlatform;
  const enableTypeTree = format >= V.HasTypeTreeHashes ? reader.readUInt8() !== 0 : true;

  const shared: SharedHashes = new Map();
  const typeCount = readCount(reader, "type");
  const types: SerializedType[] = [];
  for (let i = 0; i < typeCount; i++) {
    types.push(readSerializedType(reader, format, enableTypeTree, false, shared));
  }
  // Before format 16 an object names its type by class id; the first of a class wins.
  const byClassId = new Map<number, SerializedType>();
  for (const type of types) {
    if (!byClassId.has(type.classId)) byClassId.set(type.classId, type);
  }

  let bigIdEnabled = 0;
  if (format >= V.Unknown_7 && format < V.Unknown_14) bigIdEnabled = reader.readInt32();

  const objectCount = readCount(reader, "object");
  const objects: ObjectInfo[] = [];
  const objectBytesLimit = data.length * MAX_OBJECT_BYTES_PER_FILE_BYTE;
  let objectBytes = 0;
  for (let i = 0; i < objectCount; i++) {
    const info = readObjectInfo(reader, format, bigIdEnabled, header.dataOffset, types, byClassId);
    objects.push(info);
    // Only what the file holds of it: `ObjectReader` names an object that runs past the end.
    objectBytes += Math.min(info.byteSize, Math.max(data.length - info.byteStart, 0));
    if (objectBytes > objectBytesLimit) {
      throw new CorruptError(
        `objects overlap: the first ${i + 1} of ${objectCount} take ${objectBytes} bytes in a ` +
          `${data.length}-byte file, expected at most ${objectBytesLimit}`,
      );
    }
  }

  const scriptTypes: LocalSerializedObjectIdentifier[] = [];
  if (format >= V.HasScriptTypeIndex) {
    const scriptCount = readCount(reader, "script type");
    for (let i = 0; i < scriptCount; i++) {
      const localSerializedFileIndex = reader.readInt32();
      let localIdentifierInFile: bigint;
      if (format < V.Unknown_14) {
        localIdentifierInFile = BigInt(reader.readInt32());
      } else {
        reader.align(4);
        localIdentifierInFile = reader.readInt64();
      }
      scriptTypes.push({ localSerializedFileIndex, localIdentifierInFile });
    }
  }

  const externalCount = readCount(reader, "external");
  const externals: FileIdentifier[] = [];
  for (let i = 0; i < externalCount; i++) {
    if (format >= V.Unknown_6) reader.readStringToNull(); // tempEmpty, unused
    let guid: Uint8Array | null = null;
    let type: number | null = null;
    if (format >= V.Unknown_5) {
      guid = reader.readBytes(GUID_SIZE);
      type = reader.readInt32();
    }
    const pathName = reader.readStringToNull();
    externals.push({ guid, type, pathName, fileName: baseName(pathName) });
  }

  const refTypes: SerializedType[] = [];
  if (format >= V.SupportsRefObject) {
    const refTypeCount = readCount(reader, "ref type");
    for (let i = 0; i < refTypeCount; i++) {
      refTypes.push(readSerializedType(reader, format, enableTypeTree, true, shared));
    }
  }

  // 6000.7+ (format 26): the subtrees the type trees above refer to by hash.
  if (format >= V.SharedSubtrees) {
    readSharedSubtrees(reader, format, shared, copied);
  }

  limitFileValues(refTypes, data.length);

  const userInformation = format >= V.Unknown_5 ? reader.readStringToNull() : "";

  return {
    header,
    unityVersion,
    version,
    buildType,
    targetPlatform,
    bigEndian: header.endianess !== 0,
    enableTypeTree,
    types,
    bigIdEnabled,
    objects,
    scriptTypes,
    externals,
    refTypes,
    userInformation,
  };
}

/** Read one object table entry; the per-format gates are upstream's. */
function readObjectInfo(
  reader: BinaryReader,
  format: number,
  bigIdEnabled: number,
  dataOffset: number,
  types: SerializedType[],
  byClassId: Map<number, SerializedType>,
): ObjectInfo {
  let pathId: bigint;
  if (bigIdEnabled !== 0) {
    pathId = reader.readInt64();
  } else if (format < V.Unknown_14) {
    pathId = BigInt(reader.readInt32());
  } else {
    reader.align(4);
    pathId = reader.readInt64();
  }

  const byteStartPosition = reader.position;
  // 2020.1+ (format 22): byteStart widens from UInt32 to Int64.
  const relativeStart =
    format >= V.LargeFilesSupport
      ? toSize(reader.readInt64(), "object byteStart")
      : reader.readUInt32();
  const byteStart = relativeStart + dataOffset;
  if (!Number.isSafeInteger(byteStart)) {
    throw new CorruptError(`object ${pathId} byteStart ${byteStart} is not below 2^53`);
  }
  const byteSize = reader.readUInt32();
  const typeId = reader.readInt32();

  let classId: number;
  let serializedType: SerializedType | null;
  if (format < V.RefactoredClassId) {
    // Before 5.5 the entry holds the class id, and typeId is the class id too.
    classId = reader.readUInt16();
    serializedType = byClassId.get(typeId) ?? null;
  } else {
    const type = types[typeId];
    if (!type) {
      throw new CorruptError(
        `object ${pathId} has type index ${typeId}, but the file has ${types.length} types`,
      );
    }
    serializedType = type;
    classId = type.classId;
  }

  let isDestroyed = 0;
  if (format < V.HasScriptTypeIndex) isDestroyed = reader.readUInt16();
  // Formats 11 to 16 keep the script type index here; 17 moved it to the type.
  if (format >= V.HasScriptTypeIndex && format < V.RefactorTypeData) {
    const scriptTypeIndex = reader.readInt16();
    if (serializedType) serializedType.scriptTypeIndex = scriptTypeIndex;
  }
  let stripped = 0;
  if (format === V.SupportsStrippedObject || format === V.RefactoredClassId) {
    stripped = reader.readUInt8();
  }

  return {
    pathId,
    byteStart,
    byteSize,
    byteStartPosition,
    typeId,
    classId,
    serializedType,
    isDestroyed,
    stripped,
  };
}

/**
 * Give a parsed file the editor version it does not record itself (upstream
 * `SerializedFile.SetVersion`): set `unityVersion` and re-parse `version` and
 * `buildType`.
 * Internal (not exported from the package): env uses it for a file below
 * format 7 found in a bundle, which takes the bundle's `unityRevision`.
 *
 * The stripped placeholder `"0.0.0"` names no editor, so it leaves the file
 * as it was, like upstream.
 *
 * @param file the file to change, in place
 * @param text a Unity version string such as `"2.6.1f3"`
 */
export function setUnityVersion(file: SerializedFile, text: string): void {
  if (text === STRIPPED_VERSION) return;
  file.unityVersion = text;
  ({ version: file.version, buildType: file.buildType } = parseUnityVersion(text));
}

/**
 * Parse the leading `major.minor.patch<type>build` of a Unity version string
 * into the version numbers and the build type letters.
 *
 * Only the leading run is read: typetree-stripped files append a suffix such
 * as `"\n2"`, which upstream's split-on-every-non-digit would turn into a
 * fifth component, and its strip-every-digit would glue onto the build type.
 * Missing components read as 0 and a missing type as `""`, which also covers
 * the stripped placeholder `"0.0.0"`.
 */
function parseUnityVersion(text: string): { version: UnityVersion; buildType: string } {
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:([A-Za-z]+)(\d+)?)?/.exec(text);
  const part = (i: number): number => Number(match?.[i] ?? 0);
  return {
    version: [part(1), part(2), part(3), part(5)],
    buildType: match?.[4] ?? "",
  };
}

/**
 * Last path component, splitting on `/` and `\` like .NET `Path.GetFileName`.
 * Internal (not exported from the package): env names loaded files with it, so
 * an external's `fileName` and a loaded file's name are cut the same way.
 *
 * @param path a path with either separator
 * @returns everything after the last separator; `path` itself if it has none
 */
export function baseName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}
