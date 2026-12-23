// Ported from AssetStudio/SerializedFile.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/SerializedType.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/TypeTreeNode.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/TypeTree.cs (MIT, © Perfare / RazTools / Razviar)
// Format 23 ported from UnityPy/files/SerializedFile.py and helpers/TypeTreeNode.py (MIT, © K0lb3)

import { CorruptError } from "../errors.js";
import { BinaryReader } from "../io/BinaryReader.js";
import { ClassID } from "./ClassID.js";
import { commonString } from "./CommonString.js";
import { SerializedFileFormatVersion as V } from "./FormatVersion.js";

/** Size of a `Hash128` (script id, old type hash). */
const HASH_SIZE = 16;

/** High bit of a blob string offset: set means "index into the common strings". */
const COMMON_STRING_FLAG = 0x80000000;

/**
 * Most bytes the strings of one blob may take together, as a multiple of its
 * string buffer (#486). Upstream has no limit.
 *
 * Unity's nodes point at the start of a string, so with every offset decoded
 * once the strings take at most the buffer itself; the largest share over the
 * fixtures is all of it (1x). Only offsets into the middle of strings go above.
 */
const MAX_STRING_BYTES_PER_BUFFER_BYTE = 8;

/**
 * One node of a type tree, flattened in pre-order: a node's children follow it
 * with `level` one higher.
 */
export interface TypeTreeNode {
  /** Type name, e.g. `"int"`, `"string"`, `"PPtr<Object>"`. */
  type: string;
  /** Field name, e.g. `"m_Name"`. */
  name: string;
  /** Serialized size in bytes, -1 when variable. */
  byteSize: number;
  /** Position in the flattened tree; absent (0) in format 3. */
  index: number;
  /** Upstream `m_TypeFlags` (was `m_IsArray`). */
  typeFlags: number;
  /** Node version. */
  version: number;
  /** Alignment and other meta flags (`0x4000` = align after); 0 in format 3. */
  metaFlag: number;
  /** Depth; the root is 0. */
  level: number;
  /** Raw blob offset of `type`; 0 in the pre-blob layout. */
  typeStrOffset: number;
  /** Raw blob offset of `name`; 0 in the pre-blob layout. */
  nameStrOffset: number;
  /** 2019.1+ (format 19): hash of a `[SerializeReference]` type; 0n otherwise. */
  refTypeHash: bigint;
}

/** One entry of a SerializedFile's type table (`m_Types` or `m_RefTypes`). */
export interface SerializedType {
  /** Unity class id; negative for a script type before format 16. */
  classId: number;
  /** Format 16+; `false` before. */
  isStrippedType: boolean;
  /**
   * Index into the file's script types, -1 for none. Format 17+ stores it here;
   * formats 11 to 16 store it on the object entry, which writes it back here.
   */
  scriptTypeIndex: number;
  /** Type tree nodes in pre-order; `null` without trees or for a zero-length format-23 blob. */
  nodes: TypeTreeNode[] | null;
  /** Blob string buffer the node names were read from; `null` without a blob. */
  stringBuffer: Uint8Array | null;
  /** `Hash128` of the script, for script types (format 13+); `null` otherwise. */
  scriptId: Uint8Array | null;
  /** `Hash128` of the type (format 13+); `null` before. */
  oldTypeHash: Uint8Array | null;
  /** Format 21+, with type trees, `m_Types` only; `null` otherwise. */
  typeDependencies: number[] | null;
  /** Format 21+, with type trees, `m_RefTypes` only; `null` otherwise. */
  className: string | null;
  /** Format 21+, with type trees, `m_RefTypes` only; `null` otherwise. */
  namespace: string | null;
  /** Format 21+, with type trees, `m_RefTypes` only; `null` otherwise. */
  assemblyName: string | null;
}

/**
 * Read one `SerializedType` (upstream `SerializedFile.ReadSerializedType`).
 *
 * @param reader positioned at the entry, in the file's metadata byte order
 * @param format the SerializedFile format version
 * @param enableTypeTree whether the file stores type trees
 * @param isRefType `true` for an `m_RefTypes` entry
 * @throws {CorruptError} when the entry runs past the end or holds a count or
 *   string offset that cannot be right, or its strings take far more bytes than
 *   the buffer they share
 */
export function readSerializedType(
  reader: BinaryReader,
  format: number,
  enableTypeTree: boolean,
  isRefType: boolean,
): SerializedType {
  const type: SerializedType = {
    classId: reader.readInt32(),
    isStrippedType: false,
    scriptTypeIndex: -1,
    nodes: null,
    stringBuffer: null,
    scriptId: null,
    oldTypeHash: null,
    typeDependencies: null,
    className: null,
    namespace: null,
    assemblyName: null,
  };

  if (format >= V.RefactoredClassId) type.isStrippedType = reader.readUInt8() !== 0;
  if (format >= V.RefactorTypeData) type.scriptTypeIndex = reader.readInt16();

  if (format >= V.HasTypeTreeHashes) {
    // A script type is a negative class id before 5.5 and MonoBehaviour after.
    const isScript =
      (isRefType && type.scriptTypeIndex >= 0) ||
      (format < V.RefactoredClassId && type.classId < 0) ||
      (format >= V.RefactoredClassId && type.classId === ClassID.MonoBehaviour);
    if (isScript) type.scriptId = reader.readBytes(HASH_SIZE);
    type.oldTypeHash = reader.readBytes(HASH_SIZE);
  }

  if (!enableTypeTree) return type;

  // 5.0+ (format 12, and the odd 10) packs the tree into a node blob.
  if (format >= V.Unknown_12 || format === V.Unknown_10) {
    let blobReader: BinaryReader | null = reader;
    let blobOffset = reader.position;
    // 6000.6+ (format 23): XXH3 content hash and the blob's byte length.
    if (format >= V.TypeTreeWithHeader) {
      reader.readBytes(HASH_SIZE); // Content hash is not needed to decode the tree.
      const size = readCount(reader, "type tree blob size");
      blobOffset = reader.position;
      blobReader = size === 0 ? null : new BinaryReader(reader.readBytes(size), reader.endian);
    }
    if (blobReader) {
      try {
        const blob = readTypeTreeBlob(blobReader, format);
        if (format >= V.TypeTreeWithHeader && blobReader.remaining !== 0) {
          throw new CorruptError(
            `read ${blobReader.position} bytes, expected ${blobReader.length}`,
          );
        }
        type.nodes = blob.nodes;
        type.stringBuffer = blob.stringBuffer;
      } catch (error) {
        if (format >= V.TypeTreeWithHeader && error instanceof CorruptError) {
          error.message = `type tree blob at offset ${blobOffset}: ${error.message}`;
        }
        throw error;
      }
    }
  } else {
    type.nodes = readTypeTreeLegacy(reader, format);
  }

  // 2019.3+ (format 21): what the type depends on, or who a ref type is.
  if (format >= V.StoresTypeDependencies) {
    if (isRefType) {
      type.className = reader.readStringToNull();
      type.namespace = reader.readStringToNull();
      type.assemblyName = reader.readStringToNull();
    } else {
      type.typeDependencies = readInt32Array(reader);
    }
  }
  return type;
}

/**
 * The pre-5.0 layout: each node inline with its strings, followed by its
 * children (upstream `ReadTypeTree`).
 *
 * Upstream recurses; this walks an explicit stack instead, so a crafted file
 * nesting thousands deep runs out of bytes rather than out of call stack.
 * Reading an object with such a tree is refused, see `TypeTreeReader.ts`.
 */
function readTypeTreeLegacy(reader: BinaryReader, format: number): TypeTreeNode[] {
  const nodes: TypeTreeNode[] = [];
  // Children still to read at each open level; the root is the one child of
  // an imaginary level above it.
  const pending = [1];
  while (pending.length > 0) {
    const top = pending.length - 1;
    if (pending[top] === 0) {
      pending.pop();
      continue;
    }
    pending[top]!--;

    const type = reader.readStringToNull();
    const name = reader.readStringToNull();
    const byteSize = reader.readInt32();
    if (format === V.Unknown_2) reader.readInt32(); // variableCount, unused
    const index = format !== V.Unknown_3 ? reader.readInt32() : 0;
    const typeFlags = reader.readInt32();
    const version = reader.readInt32();
    const metaFlag = format !== V.Unknown_3 ? reader.readInt32() : 0;
    nodes.push({
      type,
      name,
      byteSize,
      index,
      typeFlags,
      version,
      metaFlag,
      level: top,
      typeStrOffset: 0,
      nameStrOffset: 0,
      refTypeHash: 0n,
    });

    pending.push(readCount(reader, `type tree node "${name}" child`));
  }
  return nodes;
}

/**
 * The 5.0+ layout: fixed-size node records, then one string buffer they index
 * into (upstream `TypeTreeBlobRead`).
 */
function readTypeTreeBlob(
  reader: BinaryReader,
  format: number,
): { nodes: TypeTreeNode[]; stringBuffer: Uint8Array } {
  // 6000.6+ (format 23): the bounded blob starts with mhtt and its format number.
  if (format >= V.TypeTreeWithHeader) {
    const magic = reader.readString(4);
    if (magic !== "mhtt") {
      throw new CorruptError(`magic ${JSON.stringify(magic)}, expected "mhtt"`);
    }
    const blobFormat = reader.readInt32();
    if (blobFormat !== format) {
      throw new CorruptError(`blob format ${blobFormat}, expected ${format}`);
    }
  }
  const nodeCount = readCount(reader, "type tree node");
  const stringBufferSize = readCount(reader, "type tree string buffer size");

  const nodes: TypeTreeNode[] = [];
  for (let i = 0; i < nodeCount; i++) {
    const version = reader.readUInt16();
    const level = reader.readUInt8();
    const typeFlags = reader.readUInt8();
    const typeStrOffset = reader.readUInt32();
    const nameStrOffset = reader.readUInt32();
    const byteSize = reader.readInt32();
    const index = reader.readInt32();
    const metaFlag = reader.readInt32();
    // 2019.1+ (format 19): every node record grows a u64 ref type hash.
    const refTypeHash = format >= V.TypeTreeNodeWithTypeFlags ? reader.readUInt64() : 0n;
    nodes.push({
      type: "",
      name: "",
      byteSize,
      index,
      typeFlags,
      version,
      metaFlag,
      level,
      typeStrOffset,
      nameStrOffset,
      refTypeHash,
    });
  }

  const stringBuffer = reader.readBytes(stringBufferSize);
  const strings = new BinaryReader(stringBuffer, "little");
  const limit = stringBufferSize * MAX_STRING_BYTES_PER_BUFFER_BYTE;
  // Nodes share strings, so each offset is decoded once.
  const decoded = new Map<number, string>();
  let used = 0;
  const resolve = (value: number): string => {
    if ((value & COMMON_STRING_FLAG) !== 0) return commonString(value & 0x7fffffff);
    let text = decoded.get(value);
    if (text === undefined) {
      text = readBlobString(strings, value);
      used += strings.position - value;
      if (used > limit) {
        throw new CorruptError(
          `type tree strings overlap: ${used} bytes of them in a ${stringBufferSize}-byte ` +
            `buffer, expected at most ${limit}`,
        );
      }
      decoded.set(value, text);
    }
    return text;
  };
  for (const node of nodes) {
    node.type = resolve(node.typeStrOffset);
    node.name = resolve(node.nameStrOffset);
  }
  return { nodes, stringBuffer };
}

/** Read the string at an offset into the blob's own string buffer. */
function readBlobString(strings: BinaryReader, value: number): string {
  if (value > strings.length) {
    throw new CorruptError(
      `type tree string offset ${value} is past the end of the ${strings.length}-byte buffer`,
    );
  }
  strings.position = value;
  return strings.readStringToNull();
}

/** Upstream `ReadInt32Array`: an `Int32` count, then that many `Int32`s. */
function readInt32Array(reader: BinaryReader): number[] {
  const count = readCount(reader, "type dependency");
  if (count * 4 > reader.remaining) {
    throw new CorruptError(
      `${count} type dependencies at offset ${reader.position} need ${count * 4} bytes, ` +
        `${reader.remaining} remain`,
    );
  }
  const values: number[] = [];
  for (let i = 0; i < count; i++) values.push(reader.readInt32());
  return values;
}

/**
 * Read an `Int32` count and refuse one that cannot be right: negative, which
 * upstream turns into an empty list or an exception depending on where it is,
 * or more than the bytes left, since every counted entry (and every byte of a
 * byte count) takes at least one. The second check matters where an entry can
 * read as empty at the end of the data, such as a format 2-4 external, which
 * is a bare C string.
 *
 * @internal shared with `SerializedFile.ts` and `ObjectReader.ts`, not public API
 * @throws {CorruptError} when the count is negative or larger than what remains
 */
export function readCount(reader: BinaryReader, what: string): number {
  const offset = reader.position;
  const value = reader.readInt32();
  if (value < 0) throw new CorruptError(`${what} count ${value} at offset ${offset} is negative`);
  if (value > reader.remaining) {
    throw new CorruptError(
      `${what} count ${value} at offset ${offset} exceeds the ${reader.remaining} bytes left`,
    );
  }
  return value;
}
