import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CorruptError,
  ObjectReader,
  readSerializedFile,
  type SerializedFile,
  type SerializedType,
  type TypeTreeNode,
  type TypeTreeObject,
  type TypeTreeValue,
  UnsupportedError,
} from "unity-asset-reader";
import { writeSerializedFile, writeTypeTree } from "../src/index.js";
import { build, fixtureFiles } from "./files.js";

const ALIGN = 0x4000;
const FILES = fixtureFiles();

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

/** A hand-built type tree node. */
function at(
  level: number,
  type: string,
  name: string,
  { metaFlag = 0, byteSize = -1 } = {},
): TypeTreeNode {
  return {
    type,
    name,
    byteSize,
    index: 0,
    typeFlags: 0,
    version: 1,
    metaFlag,
    level,
    typeStrOffset: 0,
    nameStrOffset: 0,
    refTypeHash: 0n,
  };
}

/** The tree of a class `Base` with `fields`, whose levels start at 1. */
const base = (...fields: TypeTreeNode[]): TypeTreeNode[] => [at(0, "Base", "Base"), ...fields];

/** The nodes of a vector field at level 1; the levels of `element` start at 3. */
const vector = (name: string, ...element: TypeTreeNode[]): TypeTreeNode[] => [
  at(1, "vector", name),
  at(2, "Array", "Array"),
  at(3, "int", "size"),
  ...element,
];

const BUILT = build(17, [{ pathId: 1n, start: 0, size: 0 }], new Uint8Array(0));

/** Read `bytes` with core, as an object with the type tree `nodes`. */
function read(
  nodes: TypeTreeNode[],
  bytes: Uint8Array,
  { bigEndian = false, refTypes = [] as SerializedType[] } = {},
): TypeTreeObject {
  const file: SerializedFile = { ...readSerializedFile(BUILT), bigEndian, refTypes };
  const info = file.objects[0]!;
  return new ObjectReader(bytes, file, {
    ...info,
    byteStart: 0,
    byteSize: bytes.length,
    serializedType: { ...info.serializedType!, nodes },
  }).readTypeTree();
}

const LITTLE = { bigEndian: false };

/** Write `value`, check the bytes, and check that core reads the value back from them. */
function check(
  nodes: TypeTreeNode[],
  value: TypeTreeObject,
  expected: string,
  file: { bigEndian: boolean; refTypes?: SerializedType[] } = LITTLE,
): void {
  const bytes = writeTypeTree(nodes, value, file);
  assert.equal(hex(bytes), expected.replace(/\s/g, ""));
  assert.deepEqual(read(nodes, bytes, file), value);
}

// --- Fixtures -------------------------------------------------------------------

/** Every fixture object with a type tree. */
function* objects() {
  for (const { name, data } of FILES) {
    const file = readSerializedFile(data);
    for (const info of file.objects) {
      const nodes = info.serializedType?.nodes;
      if (!nodes?.length) continue;
      const bytes = data.subarray(info.byteStart, info.byteStart + info.byteSize);
      yield { name, data, file, info, nodes, bytes, reader: new ObjectReader(data, file, info) };
    }
  }
}

test("every fixture object gives its own bytes, with no exception", () => {
  let count = 0;
  const registries = new Set<string>();
  const different: string[] = [];
  for (const { name, file, info, nodes, bytes, reader } of objects()) {
    const out = writeTypeTree(nodes, reader.readTypeTree(), file);
    if (Buffer.compare(out, bytes) !== 0) different.push(`${name}: ${info.pathId}`);
    count++;
    if (nodes.some((node) => node.type === "ManagedReferencesRegistry")) {
      registries.add(file.unityVersion);
    }
  }
  assert.deepEqual(different, []);
  assert.ok(count > 2000, `${count} objects`);
  // Registries of version 1 (2019.4, 2020.3) and version 2.
  for (const version of ["2019.4.41f2", "2020.3.30f1", "6000.3.25f1"]) {
    assert.ok(registries.has(version), `no registry of ${version}`);
  }
});

test("a changed object is read back from the file it is written into", () => {
  let texts = 0;
  for (const { name, data, file, info, nodes, reader } of objects()) {
    if (info.classId !== 49) continue; // TextAsset
    const value = { ...reader.readTypeTree(), m_Script: "changed \u{1f600}, longer than it was" };
    const bytes = writeTypeTree(nodes, value, file);
    const out = writeSerializedFile(data, new Map([[info.pathId, bytes]]));
    const after = readSerializedFile(out);
    const changed = after.objects.find((object) => object.pathId === info.pathId)!;
    assert.deepEqual(new ObjectReader(out, after, changed).readTypeTree(), value, name);
    texts++;
  }
  assert.ok(texts > 0);
});

// --- Value shapes ---------------------------------------------------------------

test("every primitive type at its limits, in both byte orders", () => {
  const cases: [types: string[], value: TypeTreeValue, bigEndian: string][] = [
    [["SInt8"], -0x80, "80"],
    [["SInt8"], 0x7f, "7f"],
    [["UInt8", "char"], 0xff, "ff"],
    [["short", "SInt16"], -0x8000, "8000"],
    [["short", "SInt16"], 0x7ffe, "7ffe"],
    [["UInt16", "unsigned short"], 0xfffe, "fffe"],
    [["int", "SInt32"], -0x80000000, "80000000"],
    [["int", "SInt32"], 0x7ffffffe, "7ffffffe"],
    [["UInt32", "unsigned int", "Type*"], 0xfffffffe, "fffffffe"],
    [["long long", "SInt64"], -(2n ** 63n), "8000000000000000"],
    [["long long", "SInt64"], 2n ** 63n - 2n, "7ffffffffffffffe"],
    [["UInt64", "unsigned long long", "FileSize"], 2n ** 64n - 2n, "fffffffffffffffe"],
    [["float"], -1.5, "bfc00000"],
    [["float"], -0, "80000000"],
    [["float"], Infinity, "7f800000"],
    [["double"], 0.1, "3fb999999999999a"],
    [["bool"], true, "01"],
    [["bool"], false, "00"],
  ];
  for (const [types, value, big] of cases) {
    const little = hex(Buffer.from(big, "hex").reverse());
    for (const type of types) {
      check(base(at(1, type, "x")), { x: value }, big, { bigEndian: true });
      check(base(at(1, type, "x")), { x: value }, little);
    }
  }
});

test("a number in a float field is rounded to the nearest float", () => {
  const out = writeTypeTree(base(at(1, "float", "x")), { x: 0.1 }, { bigEndian: true });
  assert.equal(hex(out), "3dcccccd");
});

test("strings, byte arrays and vectors, with counts in the file's byte order", () => {
  const nodes = base(
    at(1, "string", "text"),
    at(1, "TypelessData", "data", { metaFlag: ALIGN }),
    ...vector("bytes", at(3, "SInt8", "data")),
    ...vector("shorts", at(3, "SInt16", "data")),
  );
  const value = {
    text: "\ufeffé",
    data: Uint8Array.of(1, 2, 3),
    bytes: Uint8Array.of(0xff),
    shorts: [1, -2],
  };
  check(
    nodes,
    value,
    "05000000 efbbbfc3a9 000000 03000000 010203 00 01000000 ff 02000000 0100 feff",
  );
  check(
    nodes,
    value,
    "00000005 efbbbfc3a9 000000 00000003 010203 00 00000001 ff 00000002 0001 fffe",
    {
      bigEndian: true,
    },
  );
});

test("the align flags of a field, an Array and its elements; not those of the root and a map's pair", () => {
  const flag = { metaFlag: ALIGN };
  check(base(at(1, "bool", "a", flag), at(1, "UInt8", "b")), { a: true, b: 2 }, "01000000 02");
  check(
    base(
      at(1, "vector", "a"),
      at(2, "Array", "Array", flag),
      at(3, "int", "size"),
      at(3, "UInt8", "data"),
      at(1, "UInt8", "b"),
    ),
    { a: Uint8Array.of(1), b: 2 },
    "01000000 01000000 02",
  );
  // Bytes that are aligned one by one are an array of numbers.
  check(
    base(...vector("a", at(3, "UInt8", "data", flag))),
    { a: [1, 2] },
    "02000000 01000000 02000000",
  );
  check([at(0, "Base", "Base", flag), at(1, "UInt8", "a")], { a: 1 }, "01");
  const pairs = (type: string) =>
    base(
      at(1, type, "a"),
      at(2, "Array", "Array"),
      at(3, "int", "size"),
      at(3, "pair", "data", flag),
      at(4, "UInt8", "first"),
      at(4, "UInt8", "second"),
    );
  const value = {
    a: [
      [1, 2],
      [3, 4],
    ],
  };
  check(pairs("map"), value, "02000000 0102 0304");
  check(pairs("vector"), value, "02000000 01020000 03040000");
});

test("classes: nested, empty, and with a field named __proto__", () => {
  const nodes = base(
    at(1, "PPtr<Object>", "ptr"),
    at(2, "int", "m_FileID"),
    at(2, "SInt64", "m_PathID"),
    at(1, "Empty", "nothing"),
    at(1, "UInt8", "__proto__"),
  );
  const value = JSON.parse('{ "nothing": {}, "__proto__": 7 }');
  value.ptr = { m_FileID: 1, m_PathID: -1n };
  check(nodes, value, "01000000 ffffffffffffffff 07");
});

test("an EntityId is an Int32 or a UInt64 by its size; another size is refused", () => {
  const id = (byteSize: number) => base(at(1, "EntityId", "id", { byteSize }));
  check(id(4), { id: -2 }, "feffffff");
  check(id(8), { id: 2n ** 64n - 2n }, "feffffffffffffff");
  assert.throws(
    () => writeTypeTree(id(16), { id: 1n }, LITTLE),
    (e: unknown) => e instanceof UnsupportedError && e.kind === "EntityId size" && e.found === 16,
  );
});

// --- [SerializeReference] -------------------------------------------------------

const ENTRY = [
  at(2, "ReferencedObject", "00000000"),
  at(3, "ReferencedManagedType", "type"),
  at(4, "string", "class"),
  at(4, "string", "ns"),
  at(4, "string", "asm"),
  at(3, "ReferencedObjectData", "data"),
];
const V1 = base(
  at(1, "ManagedReferencesRegistry", "references"),
  at(2, "int", "version"),
  ...ENTRY,
  at(1, "UInt8", "after"),
);

/** The ref type `N.<className>` of assembly `A`. */
const refType = (className: string, nodes: TypeTreeNode[] | null): SerializedType => ({
  ...readSerializedFile(BUILT).objects[0]!.serializedType!,
  className,
  namespace: "N",
  assemblyName: "A",
  nodes,
});
const REFS = {
  bigEndian: false,
  // The tree of a class with [SerializeReference] fields has a registry of its own.
  refTypes: [
    refType("C", [
      at(0, "C", "Base", { metaFlag: ALIGN }),
      at(1, "UInt8", "x"),
      at(1, "ManagedReferencesRegistry", "references"),
      at(2, "int", "version"),
    ]),
    refType("Stripped", null),
  ],
};
const type = (name: string) => ({ class: name, ns: "N", asm: "A" });
const registry = (entries: TypeTreeObject): TypeTreeObject => ({
  references: { version: 1, ...entries },
  after: 9,
});

test("a version 1 registry: numbered entries, a null one, and the sentinel after them", () => {
  const c = "01000000 43000000 01000000 4e000000 01000000 41000000";
  const none = "00000000 00000000 00000000";
  const terminus =
    `08000000 ${hex(Buffer.from("Terminus"))} 10000000 ${hex(Buffer.from("UnityEngine.DMAT"))} ` +
    `08000000 ${hex(Buffer.from("FAKE_ASM"))}`;
  check(
    V1,
    registry({
      "00000000": { type: type("C"), data: { x: 5 } },
      "00000001": { type: { class: "", ns: "", asm: "" } },
    }),
    `01000000 ${c} 05000000 ${none} ${terminus} 09`,
    REFS,
  );
  check(V1, registry({}), `01000000 ${terminus} 09`, REFS);

  // The eleventh entry is 0000000A.
  const many: TypeTreeObject = {};
  for (let k = 0; k < 11; k++) {
    many[k.toString(16).toUpperCase().padStart(8, "0")] = { type: type("C"), data: { x: k } };
  }
  const bytes = writeTypeTree(V1, registry(many), REFS);
  assert.deepEqual(read(V1, bytes, REFS), registry(many));
});

test("referenced data that cannot be written", () => {
  const one = (entry: TypeTreeObject) => registry({ "00000000": entry });
  const write = (value: TypeTreeObject, file: Parameters<typeof writeTypeTree>[2] = REFS) =>
    writeTypeTree(V1, value, file);
  const data = { x: 5 };
  assert.throws(() => write(one({ type: type("D"), data })), {
    name: "RangeError",
    message: 'references.00000000.data: the file has no ref type "D" "N" "A" to write it with',
  });
  assert.throws(() => write(one({ type: type("C"), data }), LITTLE), RangeError);
  assert.throws(
    () => write(one({ type: type("Stripped"), data })),
    (e: unknown) =>
      e instanceof UnsupportedError &&
      e.kind === "ref type without a type tree" &&
      e.message.includes("references.00000000.data"),
  );
  assert.throws(() => write(one({ type: type("C") })), {
    name: "TypeError",
    message: "references.00000000.data: the field is missing",
  });
  // A null entry has no data, a ref type's own registry no bytes.
  assert.throws(() => write(one({ type: { class: "", ns: "", asm: "" }, data })), {
    name: "TypeError",
    message: "references.00000000.data: the type tree has no such field here",
  });
  assert.throws(
    () => write(one({ type: type("C"), data: { x: 5, references: { version: 1 } } })),
    /^TypeError: references\.00000000\.data\.references: the type tree has no such field here$/,
  );
  // Entries after a gap, or after a sentinel, would be lost.
  assert.throws(
    () => write(registry({ "00000001": { type: type("C"), data } })),
    /^TypeError: references\.00000001: /,
  );
  assert.throws(
    () => write(one({ type: { class: "Terminus", ns: "UnityEngine.DMAT", asm: "FAKE_ASM" } })),
    /^RangeError: references\.00000000: /,
  );
});

// --- Values that do not fit -----------------------------------------------------

test("a value that does not fit its field throws with the field's path", () => {
  const nested = base(
    ...vector("list", at(3, "Item", "data"), at(4, "int", "n"), at(4, "string", "s")),
  );
  const map = base(
    at(1, "map", "m"),
    at(2, "Array", "Array"),
    at(3, "int", "size"),
    at(3, "pair", "data"),
    at(4, "string", "first"),
    at(4, "UInt8", "second"),
  );
  const x = (name: string) => base(at(1, name, "x"));
  const bytes = base(...vector("x", at(3, "UInt8", "data")));
  const numbers = base(...vector("x", at(3, "int", "data")));
  const cases: [nodes: TypeTreeNode[], value: unknown, name: string, message: string][] = [
    // Missing, unknown and misplaced fields.
    [nested, {}, "TypeError", "list: the field is missing"],
    [nested, { list: [{ n: 1, s: "" }, { n: 1 }] }, "TypeError", "list[1].s: the field is missing"],
    [x("int"), { x: 1, y: 2 }, "TypeError", "y: the type tree has no such field here"],
    [base(at(1, "int", "constructor")), {}, "TypeError", "constructor: the field is missing"],
    // Wrong types.
    [x("int"), null, "TypeError", "the value: expected an object, found null"],
    [x("int"), [1], "TypeError", "the value: expected an object, found array of 1"],
    [x("Item"), { x: 1 }, "TypeError", "x: expected an object, found number"],
    [x("int"), { x: undefined }, "TypeError", "x: expected a number, found undefined"],
    [x("int"), { x: 1n }, "TypeError", "x: expected a number, found bigint"],
    [x("SInt64"), { x: 1 }, "TypeError", "x: expected a bigint, found number"],
    [x("float"), { x: "1" }, "TypeError", "x: expected a number, found string"],
    [x("double"), { x: 1n }, "TypeError", "x: expected a number, found bigint"],
    [x("bool"), { x: 1 }, "TypeError", "x: expected a boolean, found number"],
    [x("string"), { x: 1 }, "TypeError", "x: expected a string, found number"],
    [x("TypelessData"), { x: [1] }, "TypeError", "x: expected a Uint8Array, found array of 1"],
    [bytes, { x: [1] }, "TypeError", "x: expected a Uint8Array, found array of 1"],
    [numbers, { x: Uint8Array.of(1) }, "TypeError", "x: expected an array, found Uint8Array"],
    [numbers, { x: new Array(1) }, "TypeError", "x[0]: expected a number, found undefined"],
    [map, { m: [["a", 1], ["b"]] }, "TypeError", "m[1]: expected an array of 2, found array of 1"],
    // Out of range.
    [map, { m: [["a", 256]] }, "RangeError", "m[0][1]: 256 is not an integer from 0 to 255"],
    [x("SInt8"), { x: 128 }, "RangeError", "x: 128 is not an integer from -128 to 127"],
    [x("SInt16"), { x: -32769 }, "RangeError", "x: -32769 is not an integer from -32768 to 32767"],
    [x("UInt16"), { x: 65536 }, "RangeError", "x: 65536 is not an integer from 0 to 65535"],
    [x("int"), { x: 1.5 }, "RangeError", "x: 1.5 is not an integer from -2147483648 to 2147483647"],
    [x("int"), { x: NaN }, "RangeError", "x: NaN is not an integer from -2147483648 to 2147483647"],
    [x("UInt32"), { x: -1 }, "RangeError", "x: -1 is not an integer from 0 to 4294967295"],
    [
      x("SInt64"),
      { x: 2n ** 63n },
      "RangeError",
      "x: 9223372036854775808 is not an integer from -9223372036854775808 to 9223372036854775807",
    ],
    [
      x("UInt64"),
      { x: -1n },
      "RangeError",
      "x: -1 is not an integer from 0 to 18446744073709551615",
    ],
    [x("float"), { x: 1e39 }, "RangeError", "x: 1e+39 is out of range for a float"],
    [
      x("string"),
      { x: "a\ud800" },
      "RangeError",
      "x: the text has a lone surrogate, which UTF-8 cannot hold",
    ],
  ];
  for (const [nodes, value, name, message] of cases) {
    assert.throws(() => writeTypeTree(nodes, value as TypeTreeObject, LITTLE), { name, message });
  }
});

test("type trees that cannot be written", () => {
  assert.throws(() => writeTypeTree([], {}, LITTLE), UnsupportedError);
  // The value has only one of the two.
  assert.throws(
    () => writeTypeTree(base(at(1, "int", "x"), at(1, "int", "x")), { x: 1 }, LITTLE),
    (e: unknown) => e instanceof UnsupportedError && e.found === "x",
  );
  const array = base(at(1, "vector", "x"), at(2, "Array", "Array"), at(3, "int", "size"));
  assert.throws(() => writeTypeTree(array, { x: [] }, LITTLE), CorruptError);
  const pair = base(at(1, "pair", "x"), at(2, "int", "first"));
  assert.throws(() => writeTypeTree(pair, { x: [1, 2] }, LITTLE), CorruptError);
});

// --- What the value does not hold -----------------------------------------------

test("the documented exceptions: padding, bool bytes, invalid UTF-8 and signalling NaNs", () => {
  const cases: [type: string, input: string, output: string][] = [
    ["string", "01000000 61ffffff", "01000000 61000000"],
    ["bool", "02", "01"],
    ["string", "01000000 ff000000", "03000000 efbfbd00"],
    ["float", "0100807f", "0100c07f"],
    ["float", "0100c07f", "0100c07f"], // a quiet NaN keeps its bits here
  ];
  for (const [name, input, output] of cases) {
    const nodes = base(at(1, name, "x"));
    const value = read(nodes, Buffer.from(input.replace(/ /g, ""), "hex"));
    assert.equal(hex(writeTypeTree(nodes, value, LITTLE)), output.replace(/ /g, ""), input);
  }
});
