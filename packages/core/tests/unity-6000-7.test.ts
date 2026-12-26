// Unity 6000.7's file formats (#558): UnityFS 9, SerializedFile 26 with shared
// type tree parts, and the [SerializeReference] frame. The fixtures are compared
// with Unity's own WebExtract and binary2text; UnityPy 1.25.4 cannot read them.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { loadFixture } from "../../../fixtures/helpers.js";
import { readBundle } from "../src/bundle/BundleFile.js";
import { readMonoBehaviour } from "../src/classes/MonoBehaviour.js";
import { load } from "../src/env.js";
import { CorruptError, UnsupportedError } from "../src/errors.js";
import { ClassID } from "../src/serialized/ClassID.js";
import type { ObjectReader } from "../src/serialized/ObjectReader.js";
import { readSerializedFile } from "../src/serialized/SerializedFile.js";
import { readTypeTree, type TypeTreeObject } from "../src/serialized/TypeTreeReader.js";
import { assertMatchesUnityTools, type UnityToolGolden } from "./unity-tool-goldens.js";

const GOLDENS: Record<string, UnityToolGolden> = JSON.parse(
  readFileSync(new URL("../../../fixtures/unity-tool-goldens.json", import.meta.url), "utf8"),
).fixtures;

const DIR = "editor/6000.7.0f1";
const REFERENCES = `${DIR}/references/lz4/references`;
const objectsOf = (name: string, options = {}): ObjectReader[] =>
  load([{ name, data: loadFixture(name) }], options).objects;

// --- against Unity's tools ------------------------------------------------------

for (const [name, golden] of Object.entries(GOLDENS)) {
  test(`${name} reads as WebExtract and binary2text give it`, () => {
    const typed = !name.includes("notypetree");
    const compared = assertMatchesUnityTools(name, loadFixture(name), golden);
    assert.equal(compared > 0, typed);
  });
}

/** Keys the readers add to Unity's fields, or resolve from other files. */
const DERIVED = new Set(["imageData", "platform", "vertexCount", "vertices", "normals"]);
for (const key of ["tangents", "colors", "uv", "skin", "indices"]) DERIVED.add(key);

/** Assert that a class reader's result holds the type tree's fields, all of them. */
function assertSameFields(read: unknown, tree: unknown, path: string): void {
  if (ArrayBuffer.isView(read)) {
    const bytes = typeof tree === "string" ? new TextEncoder().encode(tree) : tree;
    assert.deepEqual([...(read as Uint8Array)], [...(bytes as Uint8Array)], path);
  } else if (Array.isArray(read)) {
    assert.equal(read.length, (tree as unknown[]).length, path);
    for (const [i, item] of read.entries()) {
      assertSameFields(item, (tree as unknown[])[i], `${path}[${i}]`);
    }
  } else if (read !== null && typeof read === "object") {
    const fields = tree as Record<string, unknown>;
    for (const [key, value] of Object.entries(read)) {
      if (key in fields) assertSameFields(value, fields[key], `${path}.${key}`);
      // 6000.7 has no such lists; the Shader reader keeps them, empty.
      else if (/^m_(Vector|Matrix)Params$/.test(key)) assert.deepEqual(value, [], path);
      else assert.ok(DERIVED.has(key), `${path}.${key} is not in the type tree`);
    }
    for (const key of Object.keys(fields)) assert.ok(key in read, `${path}.${key} was not read`);
  } else if (typeof read === "boolean") {
    assert.equal(read, Boolean(tree), path);
  } else if (typeof read === "bigint" || typeof tree === "bigint") {
    assert.equal(BigInt(read as number), BigInt(tree as number), path);
  } else {
    assert.ok(Object.is(read, tree), `${path}: ${String(read)}, expected ${String(tree)}`);
  }
}

test("the class readers read what the type trees describe, for every class in the fixtures", () => {
  const classes = new Set<number>();
  for (const name of Object.keys(GOLDENS)) {
    if (name.includes("notypetree") || name.includes("/stripped/")) continue;
    for (const object of objectsOf(name)) {
      if (object.type === ClassID.MonoBehaviour) continue; // read by its type tree itself
      assertSameFields(object.read(), readTypeTree(object), `${name} ${object.pathId}`);
      classes.add(object.type);
    }
  }
  for (const id of [ClassID.Shader, ClassID.Mesh, ClassID.Texture2D, ClassID.GameObject]) {
    assert.ok(classes.has(id), `no object of class ${id}`);
  }
});

test("files without type trees read the same as those with them", () => {
  let same = 0;
  for (const name of Object.keys(GOLDENS).filter((n) => n.includes("lz4-notypetree"))) {
    const typed = new Map(
      objectsOf(name.replace("lz4-notypetree", "lz4")).map((object) => [object.pathId, object]),
    );
    for (const object of objectsOf(name)) {
      assert.equal(object.serializedType?.nodes, null);
      const twin = typed.get(object.pathId)!;
      // Unity writes a few objects differently each time, such as a compressed mesh.
      const bytes = (o: ObjectReader): string => {
        o.position = 0;
        return Buffer.from(o.readBytes(o.byteSize)).toString("hex");
      };
      if (object.type === ClassID.MonoBehaviour || bytes(object) !== bytes(twin)) continue;
      assert.deepEqual(object.read(), twin.read(), `${name} ${object.pathId}`);
      same++;
    }
  }
  assert.ok(same > 50, `only ${same} objects compared`);
});

// --- [SerializeReference] -------------------------------------------------------

const nameOf = (object: ObjectReader): string => readMonoBehaviour(object).m_Name;

const behaviour = (name: string, script: string, options = {}): ObjectReader =>
  objectsOf(name, options).find(
    (object) => object.type === ClassID.MonoBehaviour && nameOf(object) === script,
  )!;

test("[SerializeReference] objects come back as `references`, in the shape of registry version 2", () => {
  const { references, list } = readTypeTree(behaviour(REFERENCES, "many")) as {
    references: { version: number; RefIds: TypeTreeObject[] };
    list: { rid: bigint }[];
  };
  assert.equal(references.version, 3);
  // The null reference names no class and has no data.
  assert.deepEqual(references.RefIds[0], { rid: -2n, type: { class: "", ns: "", asm: "" } });
  const byId = new Map(references.RefIds.map((entry) => [entry.rid, entry]));
  assert.equal(byId.size, references.RefIds.length);
  const at = (i: number) => byId.get(list[i]!.rid)!;
  assert.equal(at(0), at(3)); // one object, referenced twice
  assert.deepEqual(at(0).data, { id: 1, b: 200, s: "héllo", tail: 9 });
  const { inner } = at(6).data as { inner: { rid: bigint } };
  assert.equal(inner.rid, list[6]!.rid); // an object that references itself
  assert.deepEqual(at(12).type, {
    class: "RefSpaced/Nested",
    ns: "Uar.Deep",
    asm: "Assembly-CSharp",
  });
});

test("a script without [SerializeReference] fields has no `references`", () => {
  assert.equal("references" in readTypeTree(behaviour(REFERENCES, "none")), false);
});

/** `script` of the references bundle, its frame changed by `change` (from the frame's version on). */
function changedFrame(script: string, change: (view: DataView, frame: number) => void): () => void {
  const files = readBundle(loadFixture(REFERENCES)).files;
  const data = files[0]!.data.slice();
  const [object] = load([{ name: "file", data }]).objects.filter(
    (o) => o.type === ClassID.MonoBehaviour && nameOf(o) === script,
  );
  // The header: GameObject, m_Enabled, m_Script and the name with its length.
  const name = 4 + ((script.length + 3) & ~3);
  change(new DataView(data.buffer), object!.byteStart + 28 + name);
  return () => readTypeTree(object!);
}

test("a broken [SerializeReference] frame is refused", () => {
  const refused = (change: (view: DataView, frame: number) => void, kind: Function, text: RegExp) =>
    assert.throws(
      changedFrame("null", change),
      (error: unknown) => error instanceof kind && text.test((error as Error).message),
    );
  changedFrame("null", () => {})(); // reads as it is
  refused((v, at) => v.setInt32(at, 4, true), UnsupportedError, /registry version: 4/);
  refused((v, at) => v.setInt32(at + 4, 20, true), CorruptError, /frame .* ends at .* expected/);
  refused((v, at) => v.setInt32(at + 8, 99, true), CorruptError, /type count 99/);
  refused((v, at) => v.setInt32(at + 12, 99, true), CorruptError, /object count 99/);
  // The one entry, after its 8-byte id: its type, then the size of its data.
  refused((v, at) => v.setInt32(at + 24, 0, true), CorruptError, /has type 0 of 0/);
  refused((v, at) => v.setInt32(at + 28, 4, true), CorruptError, /read 0 bytes but expected 4/);
});

test("a type tree from a typed 6000.7 build reads the scripts of one built without", () => {
  const untyped = `${DIR}/references/lz4-notypetree/references`;
  for (const [name, script] of [
    ["none", "NoReference"],
    ["null", "NullReference"],
  ] as const) {
    const typed = behaviour(REFERENCES, name);
    const typeTrees = { [`Assembly-CSharp:${script}`]: typed.serializedType!.nodes! };
    assert.deepEqual(readTypeTree(behaviour(untyped, name, { typeTrees })), readTypeTree(typed));
  }
  // The data of a real reference needs its ref type's tree, which such a file has not.
  const nodes = behaviour(REFERENCES, "many").serializedType!.nodes!;
  const typeTrees = { "Assembly-CSharp:ManyReferences": nodes };
  assert.throws(
    () => readTypeTree(behaviour(untyped, "many", { typeTrees })),
    (error: unknown) =>
      error instanceof UnsupportedError && /data without a type tree/.test(error.message),
  );
});

test("a supplied type tree with the registry as a field is refused for a 6000.7 file", () => {
  const untyped = `${DIR}/references/lz4-notypetree/references`;
  const nodes = [
    { level: 0, type: "MonoBehaviour", name: "Base", byteSize: -1, metaFlag: 0 },
    { level: 1, type: "int", name: "a", byteSize: -1, metaFlag: 0 },
    { level: 1, type: "ManagedReferencesRegistry", name: "references", byteSize: -1, metaFlag: 0 },
  ];
  const typeTrees = { "Assembly-CSharp:NullReference": nodes };
  const reader = behaviour(untyped, "null", { typeTrees });
  assert.throws(
    () => readTypeTree(reader),
    (error: unknown) =>
      error instanceof UnsupportedError && /6000\.7 or later/.test((error as Error).message),
  );
});

test("a supplied type tree without typeFlags is refused where they are needed", () => {
  const untyped = `${DIR}/references/lz4-notypetree/references`;
  for (const [name, script] of [
    ["none", "NoReference"],
    ["null", "NullReference"],
    ["many", "ManyReferences"],
    ["wrapped", "WrappedReferences"],
  ] as const) {
    const typed = behaviour(REFERENCES, name);
    const nodes = typed.serializedType!.nodes!.map(({ type, name, level, byteSize, metaFlag }) => ({
      type,
      name,
      level,
      byteSize,
      metaFlag,
    }));
    const reader = behaviour(untyped, name, {
      typeTrees: { [`Assembly-CSharp:${script}`]: nodes },
    });
    if (name === "none") {
      assert.deepEqual(readTypeTree(reader), readTypeTree(typed));
      continue;
    }
    assert.throws(
      () => readTypeTree(reader),
      (error: unknown) =>
        error instanceof UnsupportedError && error.kind === "type tree without typeFlags",
      name,
    );
  }
});

// --- UnityFS 9 ------------------------------------------------------------------

/** An uncompressed UnityFS 9 bundle of one file in blocks of 5 bytes; `offsets` overrides theirs. */
function bundle9(options: { offsets?: number[]; version?: number; cut?: number } = {}): Uint8Array {
  const content = Uint8Array.from({ length: 15 }, (_, i) => i + 1);
  const info: number[] = new Array(16).fill(0);
  const be = (value: number, size: number): number[] =>
    Array.from({ length: size }, (_, i) => Math.floor(value / 2 ** (8 * (size - 1 - i))) & 0xff);
  info.push(...be(3, 4));
  for (let i = 0; i < 3; i++) {
    info.push(...be(5, 4), ...be(5, 4), ...be(0, 2), ...be(options.offsets?.[i] ?? 16 * i, 8));
  }
  const ascii = (text: string) => [...new TextEncoder().encode(`${text}\0`)];
  info.push(...be(1, 4), ...be(0, 8), ...be(15, 8), ...be(0, 4), ...ascii("file"));
  const pad = (bytes: number[]) => {
    while (bytes.length % 16 !== 0) bytes.push(0xee);
  };
  const out = [...ascii("UnityFS"), ...be(options.version ?? 9, 4), ...ascii("5.x.x")];
  out.push(...ascii("6000.7.0f1"));
  const sizeAt = out.length;
  out.push(...be(0, 8), ...be(info.length, 4), ...be(info.length, 4), ...be(0x240, 4));
  pad(out);
  out.push(...info);
  pad(out);
  for (let i = 0; i < 3; i++) {
    out.push(...content.subarray(5 * i, 5 * i + 5));
    pad(out);
  }
  out.splice(sizeAt, 8, ...be(out.length, 8));
  return Uint8Array.from(out).subarray(0, out.length - (options.cut ?? 0));
}

test("UnityFS 9: blocks start on 16-byte boundaries, and the bytes between are not data", () => {
  const { files, blocks, header } = readBundle(bundle9());
  assert.equal(header.version, 9);
  assert.deepEqual(blocks[1], { uncompressedSize: 5, compressedSize: 5, flags: 0 });
  assert.deepEqual(
    [...files[0]!.data],
    Array.from({ length: 15 }, (_, i) => i + 1),
  );
  // Nothing needs the padding after the last block.
  assert.deepEqual(readBundle(bundle9({ cut: 11 })).files, files);
  assert.throws(() => readBundle(bundle9({ cut: 12 })), CorruptError);
});

test("UnityFS 9: a block that is not where its offset says is refused", () => {
  assert.throws(
    () => readBundle(bundle9({ offsets: [0, 5, 10] })),
    (error: unknown) =>
      error instanceof CorruptError && /block 1 is at offset 5 .* expected 16/.test(error.message),
  );
});

test("a UnityFS version nobody has seen is refused as unsupported", () => {
  assert.throws(
    () => readBundle(bundle9({ version: 10 })),
    (error: unknown) =>
      error instanceof UnsupportedError && /UnityFS format version: 10/.test(error.message),
  );
});

// --- SerializedFile 26 ----------------------------------------------------------

/** A node: its level and name, and for a shared part its position in the blob's list of hashes. */
type Row = [level: number, name: string, shared?: number];
interface Blob {
  rows: Row[];
  /** The hashes the blob lists, each one repeated byte. */
  hashes?: number[];
}

const le32 = (n: number): number[] => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24];

function blobBytes({ rows, hashes = [] }: Blob, format = 33): number[] {
  const strings: number[] = [];
  const records = rows.flatMap(([level, name, shared], index) => {
    const offset = strings.length;
    strings.push(...new TextEncoder().encode(`${name}\0`));
    const flags = shared === undefined ? 0 : 0x20;
    const record = [1, 0, level, flags, ...le32(offset), ...le32(offset), ...le32(4)];
    return [...record, ...le32(index), ...le32(0), ...le32(shared ?? 0), ...le32(0)];
  });
  const magic = [...new TextEncoder().encode("mhtt")];
  const out = [...magic, ...le32(format), ...le32(rows.length), ...le32(strings.length)];
  out.push(...records, ...strings, ...le32(hashes.length));
  for (const hash of hashes) out.push(...new Array(16).fill(hash));
  return out;
}

/** A format 26 file with one type and no objects; `table` holds the shared parts by hash. */
function file26(type: Blob, table: [hash: number, blob: Blob][], blobFormat?: number): Uint8Array {
  const framed = (hash: number, blob: Blob): number[] => {
    const bytes = blob.rows.length === 0 ? [] : blobBytes(blob, blobFormat);
    return [...new Array(16).fill(hash), ...le32(bytes.length), ...bytes];
  };
  const metadata = [...new TextEncoder().encode("6000.7.0f1\0"), ...le32(19), 1, ...le32(1)];
  metadata.push(...le32(28), 0, 0xff, 0xff, ...new Array(16).fill(0), ...framed(0, type));
  metadata.push(...le32(0)); // type dependencies
  metadata.push(...le32(0), ...le32(0), ...le32(0), ...le32(0)); // objects, scripts, externals, refs
  metadata.push(...le32(table.length), ...table.flatMap(([hash, blob]) => framed(hash, blob)));
  metadata.push(0); // user information
  const data = new Uint8Array(48 + metadata.length);
  const view = new DataView(data.buffer);
  view.setUint32(8, 26);
  view.setUint32(20, metadata.length);
  view.setBigInt64(24, BigInt(data.length));
  view.setBigInt64(32, BigInt(data.length));
  data.set(metadata, 48);
  return data;
}

const nodesOf = (data: Uint8Array) =>
  readSerializedFile(data).types[0]!.nodes!.map((n) => [n.level, n.name, n.index, n.typeFlags]);

test("format 26: a shared part takes its node's name, level and index, at every depth", () => {
  const root: Blob = {
    rows: [
      [0, "Base"],
      [1, "first", 1],
      [1, "second", 0],
    ],
    hashes: [0xa, 0xb],
  };
  const table: [number, Blob][] = [
    [
      0xa,
      {
        rows: [
          [0, "A"],
          [1, "x"],
        ],
      },
    ],
    [
      0xb,
      {
        rows: [
          [0, "B"],
          [1, "a", 0],
          [1, "y"],
        ],
        hashes: [0xa],
      },
    ],
  ];
  assert.deepEqual(nodesOf(file26(root, table)), [
    [0, "Base", 0, 0],
    [1, "first", 1, 0],
    [2, "a", 2, 0],
    [3, "x", 3, 0],
    [2, "y", 3, 0],
    [1, "second", 2, 0],
    [2, "x", 3, 0],
  ]);
});

test("format 26: shared parts that cannot be put in place are refused", () => {
  const root: Blob = {
    rows: [
      [0, "Base"],
      [1, "part", 0],
    ],
    hashes: [0xa],
  };
  const leaf: Blob = { rows: [[0, "A"]] };
  const refused = (data: Uint8Array, text: RegExp) =>
    assert.throws(
      () => readSerializedFile(data),
      (error: unknown) => error instanceof CorruptError && text.test(error.message),
    );
  nodesOf(file26(root, [[0xa, leaf]])); // reads as it is
  refused(file26(root, []), /is not in the file/);
  refused(
    file26(root, [
      [0xa, leaf],
      [0xa, leaf],
    ]),
    /stored twice/,
  );
  refused(file26(root, [[0xa, { rows: [] }]]), /is empty/);
  refused(file26({ ...root, hashes: [] }, []), /refers to shared type tree 0 of 0/);
  refused(file26(root, [[0xa, leaf]], 26), /blob format 26, expected 33/);
  const withChild: Blob = { ...root, rows: [...root.rows, [2, "child"]] };
  refused(file26(withChild, [[0xa, leaf]]), /has children and a shared type tree/);
  const itself: Blob = {
    rows: [
      [0, "A"],
      [1, "again", 0],
    ],
    hashes: [0xa],
  };
  refused(file26(root, [[0xa, itself]]), /contains itself/);
});

test("format 26: nested classes may take more nodes than the metadata has bytes", () => {
  const bundle = readBundle(loadFixture(`${DIR}/nested/lz4/nested`));
  const { header, types } = readSerializedFile(bundle.files[0]!.data);
  const nodes = types.reduce((sum, type) => sum + (type.nodes?.length ?? 0), 0);
  assert.ok(nodes > header.metadataSize, `${nodes} nodes in ${header.metadataSize} bytes`);
});

/** A part of two fields that are both the part `hash`. */
const double = (hash: number): Blob => ({
  rows: [
    [0, "D"],
    [1, "l", 0],
    [1, "r", 0],
  ],
  hashes: [hash],
});

/** A file whose type tree has 2 ** (levels + 1) - 1 nodes, and `padding` bytes of metadata. */
function doubling(levels: number, padding = 0): Uint8Array {
  const table: [number, Blob][] = [[1, { rows: [[0, "leaf"]] }]];
  for (let hash = 2; hash <= levels; hash++) table.push([hash, double(hash - 1)]);
  const file = file26(double(levels), table);
  const data = new Uint8Array(file.length + padding);
  data.set(file);
  const view = new DataView(data.buffer);
  view.setUint32(20, data.length - 48);
  view.setBigInt64(24, BigInt(data.length));
  view.setBigInt64(32, BigInt(data.length));
  return data;
}

// Node.js runs out of memory at about 15 million nodes, and nothing can catch that.
test("format 26: shared parts that double at every level are refused before they fill memory", () => {
  // Padding packs to almost nothing, so it must not buy nodes.
  for (const data of [doubling(60), doubling(60, 8_000_000)]) {
    assert.throws(
      () => readSerializedFile(data),
      (error: unknown) =>
        error instanceof CorruptError && /expand to more than 4 nodes/.test(error.message),
    );
  }
});

test("format 26: the files of one input share the nodes they may take beyond what they store", () => {
  // Each takes just under half of them.
  const file = doubling(18);
  const paths = ["a", "b", "c"];
  const header = 16 + 4 + paths.length * 13;
  const entries = paths.flatMap((path, i) => [
    ...le32(header + i * file.length),
    ...le32(file.length),
    ...le32(1),
    path.charCodeAt(0),
  ]);
  const web = [...new TextEncoder().encode("UnityWebData1.0\0"), ...le32(header), ...entries];
  for (const _ of paths) web.push(...file);
  const data = Uint8Array.from(web);

  const failed: string[] = [];
  const env = load(
    [
      { name: "one", data },
      { name: "two", data },
    ],
    {
      onError: ({ where, error }) => failed.push(`${where.container} ${where.file} ${error.name}`),
    },
  );
  assert.equal(env.objects.length, 0);
  assert.deepEqual(failed, ["one c CorruptError", "two c CorruptError"]);

  // Without `onError` a second try starts counting again, so it stops at the same file.
  const strict = load([{ name: "one", data }]);
  for (let i = 0; i < 2; i++) assert.throws(() => strict.objects, /one: c: .*used up/);
});

test("format 26: shared parts nested past the deepest level are refused", () => {
  const refused = (data: Uint8Array, text: RegExp) =>
    assert.throws(
      () => readSerializedFile(data),
      (error: unknown) => error instanceof CorruptError && text.test(error.message),
    );
  // Each part's root stands for the next part, so the level never grows.
  const chain: [number, Blob][] = [];
  for (let i = 0; i < 255; i++) chain.push([i, { rows: [[0, "N", 0]], hashes: [i + 1] }]);
  chain.push([255, { rows: [[0, "N"]] }]);
  const root = (level: number): Blob => ({
    rows: [
      [0, "Base"],
      [level, "n", 0],
    ],
    hashes: [0],
  });
  refused(file26(root(1), chain), /nest more than 255 deep/);
  // Two levels that fit a byte each, but not together.
  const leaf: Blob = {
    rows: [
      [0, "N"],
      [100, "x"],
    ],
  };
  assert.equal(nodesOf(file26(root(155), [[0, leaf]])).at(-1)![0], 255);
  refused(file26(root(156), [[0, leaf]]), /"x" is more than 255 deep/);
});

test("the formats between 23 and 26, and later ones, are refused as unsupported", () => {
  for (const version of [24, 25, 27]) {
    const data = file26({ rows: [[0, "Base"]] }, []);
    new DataView(data.buffer).setUint32(8, version);
    assert.throws(
      () => readSerializedFile(data),
      (error: unknown) =>
        error instanceof UnsupportedError && /expected 2 to 23 or 26/.test(error.message),
    );
  }
});
