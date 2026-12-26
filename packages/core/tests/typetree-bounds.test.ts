// Hostile type trees and objects end in a CorruptError within bounded work (#372).
// Hand-built negative inputs, so no goldens.
import assert from "node:assert/strict";
import { test } from "node:test";

import { loadFixture } from "../../../fixtures/helpers.js";
import { load } from "../src/env.js";
import { CorruptError } from "../src/errors.js";
import { ObjectReader } from "../src/serialized/ObjectReader.js";
import { readSerializedFile } from "../src/serialized/SerializedFile.js";
import type { SerializedType, TypeTreeNode } from "../src/serialized/TypeTree.js";
import {
  readTypeTree,
  readTypeTreeName,
  setTypeTreeSupplier,
} from "../src/serialized/TypeTreeReader.js";

/** `[level, type, name]`, and the meta flag when it is not 0. */
type Row = [number, string, string, number?];

function tree(rows: Row[]): TypeTreeNode[] {
  return rows.map(([level, type, name, metaFlag = 0]) => ({
    type,
    name,
    byteSize: -1,
    index: 0,
    typeFlags: 0,
    version: 1,
    metaFlag,
    level,
    typeStrOffset: 0,
    nameStrOffset: 0,
    refTypeHash: 0n,
  }));
}

/** Little-endian `Int32`s, a string standing for its length, bytes and padding. */
function data(...parts: (number | string)[]): Uint8Array {
  const out: number[] = [];
  for (const part of parts) {
    const value = typeof part === "number" ? part : part.length;
    out.push(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, value >>> 24);
    if (typeof part === "number") continue;
    out.push(...new TextEncoder().encode(part));
    while (out.length % 4) out.push(0);
  }
  return Uint8Array.from(out);
}

/** A SerializedFile of format 21 (2019.4), which has version 1 registries. */
const FIXTURE = readSerializedFile(
  load(loadFixture("editor/2019.4.41f2/uncompressed/main")).files[0]!.data,
);

/**
 * An object of a 2019.4 file (format 21) holding `bytes`, with the type tree `rows`. The copy of
 * `refTypes` keeps out the limits of the fixture's file, which `bytes` may be larger than.
 */
function objectOver(
  rows: Row[],
  bytes: Uint8Array,
  refTypes = [...FIXTURE.refTypes],
): ObjectReader {
  const info = FIXTURE.objects[0]!;
  const serializedType = { ...info.serializedType!, nodes: tree(rows) };
  return new ObjectReader(
    bytes,
    { ...FIXTURE, refTypes },
    { ...info, byteStart: 0, byteSize: bytes.length, serializedType },
  );
}

const corrupt = (pattern: RegExp) => (e: unknown) =>
  e instanceof CorruptError && pattern.test(e.message);

/** A vector named `name` at `level`; its element's rows follow, from `level + 2`. */
const vector = (level: number, name: string): Row[] => [
  [level, "vector", name],
  [level + 1, "Array", "Array"],
  [level + 2, "int", "size"],
];

const string = (level: number, name: string): Row => [level, "string", name];

// --- registry entries without bytes ---------------------------------------------

test("a v1 registry whose entries take no bytes is corrupt, not an endless loop", () => {
  const registry: Row[] = [
    [0, "MonoBehaviour", "Base"],
    [1, "ManagedReferencesRegistry", "references"],
    [2, "ReferencedObject", "00000000"],
  ];
  const noBytes = corrupt(/registry entry 0 of object .* takes no bytes at offset 0/);
  assert.throws(() => readTypeTree(objectOver(registry, new Uint8Array(8))), noBytes);

  // The same with a child of 0 bytes, and with an align flag that has nothing to skip.
  const child: Row[] = [...registry, [3, "Empty", "e"]];
  assert.throws(() => readTypeTree(objectOver(child, new Uint8Array(8))), noBytes);
  const aligned: Row[] = [...registry.slice(0, 2), [2, "ReferencedObject", "00000000", 0x4000]];
  assert.throws(() => readTypeTree(objectOver(aligned, new Uint8Array(8))), noBytes);

  // Naming the object walks the fields before `m_Name`, the registry included.
  const named = objectOver([...registry, string(1, "m_Name")], new Uint8Array(8));
  assert.throws(() => readTypeTreeName(named), noBytes);
});

// --- elements without bytes -----------------------------------------------------

const TOO_MANY = /holds more values than its \d+ bytes allow/;

test("a vector of 0-byte elements with many fields is refused by the object's size", () => {
  const rows: Row[] = [
    [0, "MonoBehaviour", "Base"],
    ...vector(1, "v"),
    [3, "Element", "data"],
    ...Array.from({ length: 200 }, (_, i): Row => [4, "Empty", `f${i}`]),
  ];
  for (const size of [20_000, 400_000]) {
    const bytes = new Uint8Array(size);
    new DataView(bytes.buffer).setInt32(0, size - 4, true);
    const reader = objectOver(rows, bytes);
    assert.throws(() => readTypeTree(reader), corrupt(TOO_MANY), `${size} bytes`);
  }
});

test("many vectors of 0-byte elements share one limit", () => {
  // Each vector alone is within it: as many elements as there are bytes left.
  const rows: Row[] = [
    [0, "MonoBehaviour", "Base"],
    ...Array.from({ length: 100 }, (_, i): Row[] => [
      ...vector(1, `v${i}`),
      [3, "Empty", "data"],
    ]).flat(),
  ];
  const bytes = new Uint8Array(20_000);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < 100; i++) view.setInt32(i * 4, 19_000, true);
  assert.throws(() => readTypeTree(objectOver(rows, bytes)), corrupt(TOO_MANY));
});

test("registry fields left out count against the limit too", () => {
  const skipped = Array.from(
    { length: 200 },
    (_, i): Row => [4, "ManagedReferencesRegistry", `r${i}`],
  );
  const rows: Row[] = [
    [0, "MonoBehaviour", "Base"],
    [1, "ManagedReferencesRegistry", "references"],
    ...vector(1, "v"),
    [3, "Element", "data"],
    ...skipped,
  ];
  const bytes = new Uint8Array(20_000);
  new DataView(bytes.buffer).setInt32(0, 19_996, true);
  assert.throws(() => readTypeTree(objectOver(rows, bytes)), corrupt(TOO_MANY));
});

test("a small vector of 0-byte elements still reads", () => {
  const rows: Row[] = [
    [0, "MonoBehaviour", "Base"],
    ...vector(1, "v"),
    [3, "Element", "data"],
    [4, "Empty", "a"],
    [4, "Empty", "b"],
    [1, "int", "after"],
  ];
  const element = { a: {}, b: {} };
  assert.deepEqual(readTypeTree(objectOver(rows, data(3, 7))), {
    v: [element, element, element],
    after: 7,
  });
});

test("a vector of single bytes in nested structs still reads", () => {
  const rows: Row[] = [
    [0, "MonoBehaviour", "Base"],
    ...vector(1, "v"),
    [3, "Outer", "data"],
    [4, "Inner", "inner"],
    [5, "bool", "on"],
  ];
  const bytes = new Uint8Array(20_004).fill(1);
  new DataView(bytes.buffer).setInt32(0, 20_000, true);
  const value = readTypeTree(objectOver(rows, bytes)).v as unknown[];
  assert.equal(value.length, 20_000);
  assert.deepEqual(value[19_999], { inner: { on: true } });
});

test("a supplied type tree past the limit is named by its script", () => {
  const rows: Row[] = [
    [0, "MonoBehaviour", "Base"],
    ...vector(1, "v"),
    [3, "Element", "data"],
    ...Array.from({ length: 200 }, (_, i): Row => [4, "Empty", `f${i}`]),
  ];
  const bytes = new Uint8Array(20_000);
  new DataView(bytes.buffer).setInt32(0, 19_996, true);
  const info = FIXTURE.objects[0]!;
  const reader = new ObjectReader(bytes, FIXTURE, {
    ...info,
    byteStart: 0,
    byteSize: bytes.length,
    serializedType: null,
  });
  setTypeTreeSupplier(reader, () => ({ nodes: tree(rows), script: "A:B" }));
  assert.throws(
    () => readTypeTree(reader),
    corrupt(/^supplied type tree of script A:B .*more values/),
  );
});

// --- depth ----------------------------------------------------------------------

/** A format 9 file (Unity 4) with one object whose type tree is `depth` nodes deep. */
function legacyFile(depth: number): Uint8Array {
  const meta: number[] = [];
  const i32 = (...values: number[]) => values.forEach((v) => meta.push(...data(v)));
  const str = (text: string) => meta.push(...new TextEncoder().encode(text), 0);
  str("4.7.2f1");
  i32(5, 1, 114); // target platform, one type: MonoBehaviour
  for (let i = 0; i < depth; i++) {
    str("T");
    str("f");
    // byteSize, index, typeFlags, version, metaFlag, then the child count.
    i32(-1, 0, 0, 1, 0, i < depth - 1 ? 1 : 0);
  }
  i32(0); // bigIDEnabled
  i32(1, 1, 0, 0, 114, 114); // one object: path id, start, size, type id, class id
  i32(0); // externals
  str("");

  const out = new Uint8Array(20 + meta.length);
  const view = new DataView(out.buffer);
  // Metadata size, file size, format, data offset; then little-endian (0).
  [meta.length, out.length, 9, out.length].forEach((v, i) => view.setUint32(i * 4, v));
  out.set(meta, 20);
  return out;
}

test("a 20,000-deep pre-5.0 type tree is corrupt, not a stack overflow", () => {
  const bytes = legacyFile(20_000);
  const sf = readSerializedFile(bytes);
  assert.equal(sf.types[0]!.nodes!.length, 20_000);
  const reader = new ObjectReader(bytes, sf, sf.objects[0]!);
  assert.throws(() => readTypeTree(reader), corrupt(/nests values more than 256 deep/));
});

test("a type tree as deep as the 5.0+ layout can store still reads", () => {
  // Levels are one byte there: 0 to 255.
  const bytes = legacyFile(256);
  const sf = readSerializedFile(bytes);
  let value: unknown = readTypeTree(new ObjectReader(bytes, sf, sf.objects[0]!));
  let depth = 0;
  while (typeof value === "object" && value !== null && "f" in value) {
    value = value.f;
    depth++;
  }
  assert.equal(depth, 255);
});

test("referenced data leading back into its own type is corrupt, not a stack overflow", () => {
  const referenced = (level: number): Row[] => [
    [level, "ReferencedObject", "next"],
    [level + 1, "ReferencedManagedType", "type"],
    string(level + 2, "class"),
    string(level + 2, "ns"),
    string(level + 2, "asm"),
    [level + 1, "ReferencedObjectData", "data"],
  ];
  const loop: SerializedType = {
    ...FIXTURE.objects[0]!.serializedType!,
    className: "Loop",
    namespace: "",
    assemblyName: "A",
    nodes: tree([[0, "Loop", "Base"], ...referenced(1)]),
  };
  const link = data("Loop", "", "A");
  const bytes = new Uint8Array(link.length * 20_000);
  for (let i = 0; i < 20_000; i++) bytes.set(link, i * link.length);
  const reader = objectOver([[0, "MonoBehaviour", "Base"], ...referenced(1)], bytes, [loop]);
  assert.throws(() => readTypeTree(reader), corrupt(/nests values more than 256 deep/));
});
