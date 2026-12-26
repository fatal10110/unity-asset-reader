// Ported from UnityPy/helpers/TypeTreeHelper.py (MIT, © K0lb3)
import {
  CorruptError,
  type SerializedType,
  type TypeTreeNodeData,
  type TypeTreeObject,
  type TypeTreeValue,
  UnsupportedError,
} from "unity-asset-reader";
import { UTF8 } from "./BundleFile.js";

/** `m_MetaFlag` bit: align the stream to 4 bytes after this node's value. */
const ALIGN_BYTES = 0x4000;

/** Element types whose vectors are one `Uint8Array`, like `TypelessData`. */
const BYTE_TYPES = new Set(["UInt8", "SInt8", "char"]);

/**
 * Unity 6000.7+: type flag of the field that `[SerializeReference]` data comes
 * before. No type tree of an earlier format has it.
 */
const REGISTRY_FRAME_FLAG = 0x10;

/** Class, namespace and assembly of the sentinel that ends a version 1 registry. */
const TERMINUS = { class: "Terminus", ns: "UnityEngine.DMAT", asm: "FAKE_ASM" };

/** The counts of vectors, strings and byte arrays are Int32. */
const INT32_MAX = 0x7fffffff;

/** An integer field: its bytes, and its range, `bigint` when its values are. */
interface Integer {
  size: 1 | 2 | 4 | 8;
  min: number | bigint;
  max: number | bigint;
}

const SINT8: Integer = { size: 1, min: -0x80, max: 0x7f };
const UINT8: Integer = { size: 1, min: 0, max: 0xff };
const SINT16: Integer = { size: 2, min: -0x8000, max: 0x7fff };
const UINT16: Integer = { size: 2, min: 0, max: 0xffff };
const SINT32: Integer = { size: 4, min: -0x80000000, max: INT32_MAX };
const UINT32: Integer = { size: 4, min: 0, max: 0xffffffff };
const SINT64: Integer = { size: 8, min: -(2n ** 63n), max: 2n ** 63n - 1n };
const UINT64: Integer = { size: 8, min: 0n, max: 2n ** 64n - 1n };

const INTEGERS: ReadonlyMap<string, Integer> = new Map([
  ["SInt8", SINT8],
  ["UInt8", UINT8],
  ["char", UINT8],
  ["short", SINT16],
  ["SInt16", SINT16],
  ["UInt16", UINT16],
  ["unsigned short", UINT16],
  ["int", SINT32],
  ["SInt32", SINT32],
  ["UInt32", UINT32],
  ["unsigned int", UINT32],
  ["Type*", UINT32],
  ["long long", SINT64],
  ["SInt64", SINT64],
  ["UInt64", UINT64],
  ["unsigned long long", UINT64],
  ["FileSize", UINT64],
]);

/** What the write of one object carries along. */
interface Walk {
  out: Output;
  refTypes: readonly SerializedType[];
  /** As core's reader has it: the registry fields met while it is set have no bytes. */
  classHasRegistry: boolean;
  /** Field names and element indices from the object down to the value being written. */
  path: (string | number)[];
}

/**
 * Turn the values of an object back into its bytes: the inverse of
 * `readTypeTree()`, for a value it returned, changed or not.
 *
 * Every field the type tree has must be there, with the type `readTypeTree()`
 * gives it, and no other. Only a `number` in a `float` field is rounded. An
 * error names the path of the field, such as `m_Component[2].component.m_PathID`.
 *
 * An unchanged value gives the object's own bytes, except for what
 * `readTypeTree()` does not return:
 *
 * - padding is written as zeros;
 * - a `bool` byte other than 0 and 1 is written as 1;
 * - text that was not valid UTF-8 has U+FFFD in place of the invalid bytes;
 * - a NaN keeps its bits only where the JavaScript engine keeps them, and a
 *   signalling NaN in a `float` field becomes a quiet one.
 *
 * @param nodes the type tree the value was read with: `serializedType.nodes` of
 *   the object, or the one given to `load()` in `typeTrees`
 * @param value the object's fields by name, as `readTypeTree()` returns them
 * @param file the byte order, and the ref types that `[SerializeReference]` data
 *   is written with. The result of `readSerializedFile()` has both
 * @returns the object's bytes, to pass to `writeSerializedFile()`
 * @throws {TypeError} for a missing field, a value of the wrong type, and a
 *   field the type tree does not have
 * @throws {RangeError} for a number the field cannot hold, text with a lone
 *   surrogate, and a referenced object whose class `refTypes` does not have, or
 *   which ends a version 1 registry
 * @throws {UnsupportedError} for an `EntityId` of a size other than 4 or 8, a
 *   ref type without a type tree, a class with two fields of one name, of which
 *   the value has only the last, an empty node list, and the type tree of a
 *   Unity 6000.7 script with `[SerializeReference]` fields
 * @throws {CorruptError} for a type tree whose array or pair lacks a node
 */
export function writeTypeTree(
  nodes: readonly TypeTreeNodeData[],
  value: TypeTreeObject,
  file: { bigEndian: boolean; refTypes?: readonly SerializedType[] },
): Uint8Array {
  if (nodes.length === 0) {
    throw new UnsupportedError("object without a type tree", "an empty node list");
  }
  // Unity 6000.7+: the data is in a frame that has no node of its own.
  const framed = nodes.find((node) => ((node.typeFlags ?? 0) & REGISTRY_FRAME_FLAG) !== 0);
  if (framed) {
    throw new UnsupportedError(
      "[SerializeReference] data to write",
      framed.name,
      "Unity 6000.7 and later store it in another layout",
    );
  }
  const walk: Walk = {
    out: new Output(!file.bigEndian),
    refTypes: file.refTypes ?? [],
    classHasRegistry: false,
    path: [],
  };
  // The root's own align flag is not applied: the reader does not apply it either.
  writeClass(walk, nodes, 0, value);
  return walk.out.finish();
}

/** The bytes written so far, in a buffer that grows. */
class Output {
  private bytes = new Uint8Array(1024);
  private view = new DataView(this.bytes.buffer);
  private length = 0;

  constructor(private readonly little: boolean) {}

  /** Make room for `size` more bytes, zeros, and return where they start. */
  private take(size: number): number {
    const start = this.length;
    this.length += size;
    if (this.length > this.bytes.length) {
      const grown = new Uint8Array(Math.max(this.length, this.bytes.length * 2));
      grown.set(this.bytes);
      this.bytes = grown;
      this.view = new DataView(grown.buffer);
    }
    return start;
  }

  /** An integer that fits `size` bytes. The setters take negative ones modulo 2^n. */
  integer(size: Integer["size"], value: number | bigint): void {
    const at = this.take(size);
    if (typeof value === "bigint") this.view.setBigUint64(at, value, this.little);
    else if (size === 1) this.view.setUint8(at, value);
    else if (size === 2) this.view.setUint16(at, value, this.little);
    else this.view.setUint32(at, value, this.little);
  }

  float32(value: number): void {
    const at = this.take(4);
    this.view.setFloat32(at, value, this.little);
  }

  float64(value: number): void {
    const at = this.take(8);
    this.view.setFloat64(at, value, this.little);
  }

  raw(bytes: Uint8Array): void {
    const at = this.take(bytes.length);
    this.bytes.set(bytes, at);
  }

  align(): void {
    this.take(-this.length & 3);
  }

  finish(): Uint8Array {
    return this.bytes.slice(0, this.length);
  }
}

/** The path of the value being written, such as `m_Component[2].component.m_PathID`. */
function pathOf(walk: Walk): string {
  const path = walk.path.map((step) => (typeof step === "number" ? `[${step}]` : `.${step}`));
  return path.join("").replace(/^\./, "") || "the value";
}

function wrongType(walk: Walk, expected: string, value: unknown): TypeError {
  let found: string = typeof value;
  if (value === null) found = "null";
  else if (Array.isArray(value)) found = `array of ${value.length}`;
  else if (value instanceof Uint8Array) found = "Uint8Array";
  return new TypeError(`${pathOf(walk)}: expected ${expected}, found ${found}`);
}

/** The first node after the subtree of node `i`. */
function endOf(nodes: readonly TypeTreeNodeData[], i: number): number {
  const { level } = nodes[i]!;
  let end = i + 1;
  while (end < nodes.length && nodes[end]!.level > level) end++;
  return end;
}

/** One node's value, then its alignment. The order of the cases is that of core's reader. */
function writeValue(
  walk: Walk,
  nodes: readonly TypeTreeNodeData[],
  i: number,
  value: TypeTreeValue,
): void {
  const { out } = walk;
  const node = nodes[i]!;
  let align = (node.metaFlag & ALIGN_BYTES) !== 0;

  const integer = INTEGERS.get(node.type);
  if (integer) {
    writeInteger(walk, integer, value);
  } else if (node.type === "float") {
    if (typeof value !== "number") throw wrongType(walk, "a number", value);
    if (Number.isFinite(value) && !Number.isFinite(Math.fround(value))) {
      throw new RangeError(`${pathOf(walk)}: ${value} is out of range for a float`);
    }
    out.float32(value);
  } else if (node.type === "double") {
    if (typeof value !== "number") throw wrongType(walk, "a number", value);
    out.float64(value);
  } else if (node.type === "bool") {
    if (typeof value !== "boolean") throw wrongType(walk, "a boolean", value);
    out.integer(1, value ? 1 : 0);
  } else if (node.type === "string") {
    if (typeof value !== "string") throw wrongType(walk, "a string", value);
    if (/\p{Surrogate}/u.test(value)) {
      throw new RangeError(
        `${pathOf(walk)}: the text has a lone surrogate, which UTF-8 cannot hold`,
      );
    }
    writeBytes(walk, UTF8.encode(value));
    out.align();
  } else if (node.type === "TypelessData") {
    writeBytes(walk, value);
  } else {
    const child = i + 1;
    const hasChild = child < endOf(nodes, i);
    if (hasChild && nodes[child]!.type === "Array") {
      // vector, map, set, staticvector: the Array node's flag aligns the whole.
      if ((nodes[child]!.metaFlag & ALIGN_BYTES) !== 0) align = true;
      writeArray(walk, nodes, child, node.type === "map", value);
    } else if (node.type === "pair") {
      writePair(walk, nodes, i, value);
    } else if (node.type === "ReferencedObject") {
      writeReferencedObject(walk, nodes, i, value);
    } else if (node.type === "ManagedReferencesRegistry") {
      writeRegistry(walk, nodes, i, value);
    } else if (node.type === "EntityId" && !hasChild) {
      // Unity 6000.2 to 6000.4: an Int32; 6000.5 and later: a UInt64.
      if (node.byteSize !== 4 && node.byteSize !== 8) {
        throw new UnsupportedError(
          "EntityId size",
          node.byteSize,
          `${pathOf(walk)}: Unity writes 4 or 8 bytes`,
        );
      }
      writeInteger(walk, node.byteSize === 4 ? SINT32 : UINT64, value);
    } else {
      writeClass(walk, nodes, i, value);
    }
  }

  if (align) out.align();
}

function writeInteger(walk: Walk, { size, min, max }: Integer, value: TypeTreeValue): void {
  if ((typeof value !== "number" && typeof value !== "bigint") || typeof value !== typeof min) {
    throw wrongType(walk, `a ${typeof min}`, value);
  }
  if (value < min || value > max || (typeof value === "number" && !Number.isInteger(value))) {
    throw new RangeError(`${pathOf(walk)}: ${value} is not an integer from ${min} to ${max}`);
  }
  walk.out.integer(size, value);
}

/** The `Int32` count before the elements of a vector or the bytes of a string. */
function writeCount(walk: Walk, count: number): void {
  if (count > INT32_MAX) {
    throw new RangeError(`${pathOf(walk)}: length ${count} is over the limit of ${INT32_MAX}`);
  }
  walk.out.integer(4, count);
}

/** A count and as many bytes. */
function writeBytes(walk: Walk, value: TypeTreeValue): void {
  if (!(value instanceof Uint8Array)) throw wrongType(walk, "a Uint8Array", value);
  writeCount(walk, value.length);
  walk.out.raw(value);
}

/** The value of an `Array` node: a count, then the element node that many times. */
function writeArray(
  walk: Walk,
  nodes: readonly TypeTreeNodeData[],
  i: number,
  isMap: boolean,
  value: TypeTreeValue,
): void {
  const end = endOf(nodes, i);
  const element = i + 1 < end ? endOf(nodes, i + 1) : end;
  if (element >= end) {
    throw new CorruptError(`${pathOf(walk)}: the type tree Array lacks its size or element node`);
  }
  const { type, metaFlag } = nodes[element]!;
  if (BYTE_TYPES.has(type) && (metaFlag & ALIGN_BYTES) === 0) {
    writeBytes(walk, value);
    return;
  }
  if (!Array.isArray(value)) throw wrongType(walk, "an array", value);
  writeCount(walk, value.length);
  // Deviation: UnityPy applies the align flag of a map's pair node; AssetStudio
  // and core's reader do not. A pair anywhere else is a node like any other.
  const write = isMap && type === "pair" ? writePair : writeValue;
  // By index, not `forEach`, which would skip the holes of a sparse array.
  for (let k = 0; k < value.length; k++) {
    walk.path.push(k);
    write(walk, nodes, element, value[k]!);
    walk.path.pop();
  }
}

/** `[first, second]`, without the pair node's own alignment. */
function writePair(
  walk: Walk,
  nodes: readonly TypeTreeNodeData[],
  i: number,
  value: TypeTreeValue,
): void {
  const end = endOf(nodes, i);
  const second = i + 1 < end ? endOf(nodes, i + 1) : end;
  if (second >= end) {
    throw new CorruptError(`${pathOf(walk)}: the type tree pair lacks its first or second node`);
  }
  if (!Array.isArray(value) || value.length !== 2) {
    throw wrongType(walk, "an array of 2", value);
  }
  [i + 1, second].forEach((node, k) => {
    walk.path.push(k);
    writeValue(walk, nodes, node, value[k]!);
    walk.path.pop();
  });
}

/** The fields of one class value: each is written once, and none is left over. */
class Fields {
  readonly value: TypeTreeObject;
  private readonly written = new Set<string>();

  constructor(
    private readonly walk: Walk,
    value: TypeTreeValue,
  ) {
    if (
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      value instanceof Uint8Array
    ) {
      throw wrongType(walk, "an object", value);
    }
    this.value = value;
  }

  /** An own property only: names come from the file, so one can be `constructor`. */
  has(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.value, name);
  }

  write(name: string, write: (value: TypeTreeValue) => void): void {
    const { path } = this.walk;
    path.push(name);
    if (this.written.has(name)) {
      throw new UnsupportedError("type tree with two fields of one name", pathOf(this.walk));
    }
    if (!this.has(name)) throw new TypeError(`${pathOf(this.walk)}: the field is missing`);
    this.written.add(name);
    write(this.value[name]!);
    path.pop();
  }

  /** Refuse what was not written, such as a misspelled name: its value would be lost. */
  end(): void {
    for (const name of Object.keys(this.value)) {
      if (this.written.has(name)) continue;
      this.walk.path.push(name);
      throw new TypeError(`${pathOf(this.walk)}: the type tree has no such field here`);
    }
  }
}

/**
 * Every child of node `i`, by name. As in core's reader, only the outermost
 * `ManagedReferencesRegistry` has bytes: the tree of a ref type can have a
 * registry field too, but the object's one registry holds every entry.
 */
function writeClass(
  walk: Walk,
  nodes: readonly TypeTreeNodeData[],
  i: number,
  value: TypeTreeValue,
): void {
  const outer = walk.classHasRegistry;
  const fields = new Fields(walk, value);
  const end = endOf(nodes, i);
  for (let c = i + 1; c < end; c = endOf(nodes, c)) {
    if (nodes[c]!.type === "ManagedReferencesRegistry") {
      if (walk.classHasRegistry) continue;
      walk.classHasRegistry = true;
    }
    fields.write(nodes[c]!.name, (field) => writeValue(walk, nodes, c, field));
  }
  fields.end();
  walk.classHasRegistry = outer;
}

/**
 * One `[SerializeReference]` entry: its fields in order, and `data` with the ref
 * type that `type` names. A null entry (empty class) and the sentinel have none.
 *
 * @returns whether it is the sentinel that ends a version 1 registry
 */
function writeReferencedObject(
  walk: Walk,
  nodes: readonly TypeTreeNodeData[],
  i: number,
  value: TypeTreeValue,
): boolean {
  const fields = new Fields(walk, value);
  let terminus = false;
  const end = endOf(nodes, i);
  for (let c = i + 1; c < end && !terminus; c = endOf(nodes, c)) {
    const { type, name } = nodes[c]!;
    if (type !== "ReferencedObjectData") {
      fields.write(name, (field) => writeValue(walk, nodes, c, field));
      continue;
    }
    const { class: cls, ns, asm } = (fields.value.type ?? {}) as TypeTreeObject;
    terminus = cls === TERMINUS.class && ns === TERMINUS.ns && asm === TERMINUS.asm;
    if (terminus || cls === "") continue;
    fields.write(name, (field) => {
      const refType = walk.refTypes.find(
        (r) => r.className === cls && r.namespace === ns && r.assemblyName === asm,
      );
      if (!refType) {
        throw new RangeError(
          `${pathOf(walk)}: the file has no ref type "${cls}" "${ns}" "${asm}" to write it with`,
        );
      }
      if (refType.nodes === null || refType.nodes.length === 0) {
        throw new UnsupportedError("ref type without a type tree", String(cls), pathOf(walk));
      }
      writeValue(walk, refType.nodes, 0, field);
    });
  }
  fields.end();
  return terminus;
}

/**
 * A `ManagedReferencesRegistry`. Version 2 (Unity 2021+) is a class like any
 * other. In version 1 (2019.3 to 2020) one `ReferencedObject` child stands for
 * every entry, `00000000`, `00000001` and so on, and a sentinel ends them.
 *
 * Deviation: UnityPy writes a version 1 registry as a class, with the first entry
 * only and no sentinel.
 */
function writeRegistry(
  walk: Walk,
  nodes: readonly TypeTreeNodeData[],
  i: number,
  value: TypeTreeValue,
): void {
  const fields = new Fields(walk, value);
  const end = endOf(nodes, i);
  for (let c = i + 1; c < end; c = endOf(nodes, c)) {
    const { type, name, metaFlag } = nodes[c]!;
    if (type !== "ReferencedObject") {
      fields.write(name, (field) => writeValue(walk, nodes, c, field));
      continue;
    }
    const writeEntry = (entry: TypeTreeValue): boolean => {
      const terminus = writeReferencedObject(walk, nodes, c, entry);
      if ((metaFlag & ALIGN_BYTES) !== 0) walk.out.align();
      return terminus;
    };
    for (let k = 0; ; k++) {
      const id = k.toString(16).toUpperCase().padStart(8, "0");
      if (!fields.has(id)) break;
      fields.write(id, (entry) => {
        if (writeEntry(entry)) {
          throw new RangeError(`${pathOf(walk)}: a "Terminus" entry would end the registry here`);
        }
      });
    }
    writeEntry({ type: TERMINUS });
  }
  fields.end();
}
