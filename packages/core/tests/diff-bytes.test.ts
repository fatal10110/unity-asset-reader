// diff() on builds that differ only in the class of their bytes (#487): a
// loose file read with `readFileSync()` is a `Buffer`, and so is every view
// into it, while `loadPath()` gives plain `Uint8Array`s. Equal by construction
// (R12): both sides hold the same bytes.

import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { loadFixture } from "../../../fixtures/helpers.js";
import { diff, load, type Env, type Mesh } from "../src/index.js";

interface File {
  name: string;
  data: Uint8Array;
}

/** The files in a bundle as loose ones, as a caller who unpacked it to disk has them. */
function looseFiles(bundle: string): File[] {
  const env = load([{ name: bundle, data: loadFixture(bundle) }]);
  return env.files.map((f) => ({ name: f.path, data: f.data }));
}

const plain = (files: File[]): Env =>
  load(files.map(({ name, data }) => ({ name, data: new Uint8Array(data) })));
const buffers = (files: File[]): Env =>
  load(files.map(({ name, data }) => ({ name, data: Buffer.from(data) })));
/** The files in `Uint8Array`s of another realm. */
const foreign = (files: File[]): Env =>
  load(
    files.map(({ name, data }) => {
      const copy = runInNewContext(`new Uint8Array(${data.length})`) as Uint8Array;
      copy.set(data);
      return { name, data: copy };
    }),
  );

/**
 * What {@link diff} lists, without the assets: a failing `deepEqual` would
 * print their whole builds and run out of memory.
 */
const changes = (before: Env, after: Env) =>
  diff(before, after).map((e) => [e.change, e.type, e.name, e.sizeDelta, e.fields]);

const le32 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24];

/** Where `bytes` starts in `data`, where it must be exactly once. */
function find(data: Uint8Array, bytes: ArrayLike<number>): number {
  const hits: number[] = [];
  for (let p = 0; p + bytes.length <= data.length; p++) {
    let i = 0;
    while (i < bytes.length && data[p + i] === bytes[i]) i++;
    if (i === bytes.length) hits.push(p);
  }
  assert.equal(hits.length, 1);
  return hits[0]!;
}

/**
 * The loose file of a 2019.4 mesh bundle and a `.resS` with the vertex data of
 * its mesh `detail`. No fixture has a mesh with streamed data
 * (fixtures/BUILDING.md), so the editor's object is rewritten: its vertex data
 * emptied, its m_StreamData naming the same bytes in the `.resS`. The new
 * object goes at the end of the file, whose type trees, if any, stay.
 */
function streamedMesh(bundle: string): File[] {
  const [file, ...more] = looseFiles(bundle);
  assert.ok(file && more.length === 0);
  const reader = [...load([file]).assets("Mesh")].find((a) => a.name === "detail")!.reader;
  const vertices = reader.read<Mesh>().m_VertexData.m_DataSize;
  const object = file.data.subarray(reader.byteStart, reader.byteStart + reader.byteSize);

  // m_DataSize is an int32 length and the bytes, here a multiple of 4.
  // m_StreamData, last in the object, is UInt32 offset, UInt32 size and an
  // empty path.
  assert.equal(vertices.length % 4, 0);
  const at = find(object, [...le32(vertices.length), ...vertices]);
  const end = object.length - 12;
  assert.deepEqual([...object.subarray(end)], new Array(12).fill(0));
  const resS = `${file.name}.resS`;
  const path = [...new TextEncoder().encode(`archive:/${file.name}/${resS}`)];
  const rebuilt = [
    ...object.subarray(0, at),
    ...le32(0),
    ...object.subarray(at + 4 + vertices.length, end),
    ...[...le32(0), ...le32(vertices.length), ...le32(path.length), ...path],
  ];

  // Format 21: a big-endian header with the file's size at 4 and the offset of
  // the objects at 12. An object's entry is its path id, start and size.
  const start = (file.data.length + 7) & ~7;
  const data = new Uint8Array(start + rebuilt.length);
  data.set(file.data);
  data.set(rebuilt, start);
  const view = new DataView(data.buffer);
  assert.equal(view.getUint32(8), 21);
  view.setUint32(4, data.length);
  const dataOffset = view.getUint32(12);
  const id = new Uint8Array(new BigInt64Array([reader.pathId]).buffer);
  const entry = [...id, ...le32(reader.byteStart - dataOffset), ...le32(reader.byteSize)];
  data.set([...le32(start - dataOffset), ...le32(rebuilt.length)], find(data, entry) + 8);
  return [
    { name: file.name, data },
    { name: resS, data: vertices.slice() },
  ];
}

/** The byte of a `.resS` that {@link repainted} changes. */
const REPAINTED = 5;

/** `files` with one byte of its `.resS` changed. */
function repainted(files: File[]): File[] {
  return files.map(({ name, data }) => {
    const copy = new Uint8Array(data);
    if (name.endsWith(".resS")) copy[REPAINTED]! ^= 0xff;
    return { name, data: copy };
  });
}

/** The names of the assets whose streamed data holds the byte `at` of the `.resS`. */
function streamedAt(env: Env, type: "Texture2D" | "Mesh", at: number): string[] {
  return [...env.assets(type)]
    .filter((a) => {
      const { offset, size } = a.reader.read<Mesh>().m_StreamData;
      return offset <= at && at < offset + size;
    })
    .map((a) => a.name);
}

const BUILDS: [what: string, type: "Texture2D" | "Mesh", files: File[], fields?: string[]][] = [
  ["textures", "Texture2D", looseFiles("editor/2019.4.41f2/diff/v1/textures"), ["m_StreamData"]],
  [
    "textures without type trees",
    "Texture2D",
    looseFiles("editor/2019.4.41f2/diff/v1-notypetree/textures"),
  ],
  ["a mesh", "Mesh", streamedMesh("editor/2019.4.41f2/mesh/lz4/mesh"), ["m_StreamData"]],
  [
    "a mesh without type trees",
    "Mesh",
    streamedMesh("editor/2019.4.41f2/mesh/lz4-notypetree/mesh"),
  ],
];

for (const [what, type, files, fields] of BUILDS) {
  test(`${what} with streamed data: the same bytes in a Buffer are unchanged`, () => {
    const env = plain(files);
    // An asset does stream, or diff() would stop at the equal object bytes.
    assert.equal(streamedAt(env, type, REPAINTED).length, 1);
    assert.ok(buffers(files).files.every((f) => Buffer.isBuffer(f.data)));

    assert.deepEqual(changes(env, buffers(files)), []);
    assert.deepEqual(changes(buffers(files), env), []);
    assert.deepEqual(changes(buffers(files), buffers(files)), []);
    assert.deepEqual(changes(env, foreign(files)), []);
    assert.deepEqual(changes(foreign(files), buffers(files)), []);
  });

  test(`${what} with streamed data: a changed byte in a Buffer is still reported`, () => {
    const names = streamedAt(plain(files), type, REPAINTED);
    for (const [before, after] of [
      [plain(files), buffers(repainted(files))],
      [buffers(repainted(files)), plain(files)],
    ] as const) {
      assert.deepEqual(
        changes(before, after),
        names.map((name) => ["modified", type, name, 0, fields]),
      );
    }
  });
}

test("a changed byte of a field in the object is reported when one side is a Buffer", () => {
  const files = streamedMesh("editor/2019.4.41f2/mesh/lz4/mesh");
  const mesh = [...load(files).assets("Mesh")].find((a) => a.name === "detail")!;
  const reader = mesh.reader;
  const indices = reader.read<Mesh>().m_IndexBuffer;
  const changed = files.map(({ name, data }) => ({ name, data: data.slice() }));
  // The rewritten object is the last in the file.
  const object = changed[0]!.data.subarray(reader.byteStart);
  object[find(object, [...le32(indices.length), ...indices]) + 4]! ^= 1;
  for (const [before, after] of [
    [plain(files), buffers(changed)],
    [buffers(files), plain(changed)],
  ] as const) {
    assert.deepEqual(changes(before, after), [
      ["modified", "Mesh", "detail", 0, ["m_IndexBuffer"]],
    ]);
  }
});
