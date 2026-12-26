// Small files whose entries share bytes do not grow past their size (#486).
// Hand-built negative inputs, so no goldens.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { readBundle } from "../src/bundle/BundleFile.js";
import { readWebFile } from "../src/bundle/WebFile.js";
import { load } from "../src/env.js";
import { CorruptError } from "../src/errors.js";
import { readSerializedFile } from "../src/serialized/SerializedFile.js";

/** Name, offset into the payload, size. */
type Entry = [string, number, number];

const le32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24];
const be32 = (n: number) => le32(n).reverse();
const cstr = (text: string) => [...new TextEncoder().encode(text), 0];

/** A `UnityWebData` file whose entries point into `payload`. */
function web(entries: Entry[], payload: Uint8Array): Uint8Array {
  const names = entries.map(([name]) => cstr(name).slice(0, -1));
  const header = 20 + names.reduce((sum, name) => sum + 12 + name.length, 0);
  const table = entries.flatMap(([, offset, size], i) => [
    ...le32(header + offset),
    ...le32(size),
    ...le32(names[i]!.length),
    ...names[i]!,
  ]);
  return Uint8Array.from([...cstr("UnityWebData1.0"), ...le32(header), ...table, ...payload]);
}

/** A stored UnityFS bundle whose nodes point into `payload`. */
function unityFs(entries: Entry[], payload: Uint8Array): Uint8Array {
  const info = [
    ...new Array<number>(16).fill(0),
    ...[1, payload.length, payload.length].flatMap(be32),
    ...[0, 0], // one block, stored
    ...be32(entries.length),
    ...entries.flatMap(([name, offset, size]) => [
      ...[0, offset, 0, size, 0].flatMap(be32),
      ...cstr(name),
    ]),
  ];
  const start = [...cstr("UnityFS"), ...be32(6), ...cstr("5.x.x"), ...cstr("2017.4.1f1")];
  const size = start.length + 20 + info.length + payload.length;
  const sizes = [0, size, info.length, info.length, 0x40].flatMap(be32);
  return Uint8Array.from([...start, ...sizes, ...info, ...payload]);
}

/** A SerializedFile (format 17) with one type, its nodes naming these string offsets. */
function typeTreeFile(offsets: number[], strings: Uint8Array): Uint8Array {
  const nodes = new Uint8Array(24 * offsets.length);
  const view = new DataView(nodes.buffer);
  offsets.forEach((offset, i) => {
    nodes[24 * i + 2] = i ? 1 : 0; // level
    view.setUint32(24 * i + 4, offset, true);
    view.setUint32(24 * i + 8, offset, true);
  });
  const meta = Buffer.concat([
    Uint8Array.from([
      ...cstr("2017.4.1f1"),
      ...le32(5), // target platform
      1, // type trees
      ...le32(1), // one type: class 28, not stripped, no script, its hash
      ...le32(28),
      ...[0, 0xff, 0xff],
      ...new Array<number>(16).fill(0),
      ...le32(offsets.length),
      ...le32(strings.length),
    ]),
    nodes,
    strings,
    new Uint8Array(13), // no objects, scripts or externals, no user information
  ]);
  const size = 20 + meta.length;
  return new Uint8Array(
    Buffer.concat([
      Uint8Array.from([meta.length, size, 17, size].flatMap(be32)),
      new Uint8Array(4),
      meta,
    ]),
  );
}

const CONTAINERS = [
  ["web file", web, readWebFile],
  ["node", unityFs, readBundle],
] as const;

const LIMITS = [undefined, { maxDecompressedBytes: 1024 * 1024 }];

for (const [what, build, read] of CONTAINERS) {
  test(`${what}: entries that overlap are corrupt, in any order`, () => {
    const cases: [Entry[], string][] = [
      [
        [
          ["a", 0, 8],
          ["b", 0, 8],
        ],
        `${what} "b" at offset \\d+ overlaps "a", which ends at \\d+`,
      ],
      [
        [
          ["a", 0, 5],
          ["b", 4, 4],
        ],
        '"b" .* overlaps "a"',
      ],
      [
        [
          ["a", 4, 4],
          ["b", 0, 5],
        ],
        '"a" .* overlaps "b"',
      ],
      [
        [
          ["a", 0, 8],
          ["b", 2, 1],
        ],
        '"b" .* overlaps "a"',
      ],
      [
        [
          ["a", 0, 8],
          ["empty", 2, 0],
          ["b", 7, 1],
        ],
        '"b" .* overlaps "a"',
      ],
    ];
    for (const [entries, message] of cases) {
      assert.throws(
        () => read(build(entries, new Uint8Array(8))),
        (e: unknown) => e instanceof CorruptError && new RegExp(message).test(e.message),
        JSON.stringify(entries),
      );
    }
  });

  test(`${what}: adjacent entries in any order, and empty ones anywhere, still load`, () => {
    const entries: Entry[] = [
      ["last", 5, 3],
      ["empty inside", 2, 0],
      ["first", 0, 5],
      ["empty at the start", 0, 0],
      ["empty at the start too", 0, 0],
      ["empty at the end", 8, 0],
    ];
    const { files } = read(build(entries, Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)));
    assert.deepEqual(
      files.map((file) => [file.path, ...file.data]),
      [
        ["last", 6, 7, 8],
        ["empty inside"],
        ["first", 1, 2, 3, 4, 5],
        ["empty at the start"],
        ["empty at the start too"],
        ["empty at the end"],
      ],
    );
  });

  test(`${what}: 8 entries on one nested file, 8 levels deep, are corrupt`, () => {
    // They were 16,777,216 files.
    let data: Uint8Array = new Uint8Array(1);
    for (let depth = 0; depth < 8; depth++) {
      const { length } = data;
      data = build(
        Array.from({ length: 8 }, (_, i): Entry => [String(i), 0, length]),
        data,
      );
    }
    for (const options of LIMITS) assert.throws(() => load(data, options), CorruptError);
  });
}

test("type tree nodes that share one long string load without a copy for each", () => {
  // 100,000 nodes decoding it twice each would be 6.5 GB of text.
  const text = "a".repeat(32766);
  const data = typeTreeFile(new Array<number>(100_000).fill(0), Uint8Array.from(cstr(text)));
  for (const options of LIMITS) {
    const env = load({ name: "level0", data }, options && { maxDecompressedBytes: data.length });
    assert.equal(env.objects.length, 0);
  }
  const nodes = readSerializedFile(data).types[0]!.nodes!;
  assert.equal(nodes.length, 100_000);
  assert.ok(nodes.every((node) => node.type === text && node.name === text));
});

test("type tree nodes that read one long string from every offset are corrupt", () => {
  const strings = Uint8Array.from(cstr("a".repeat(32766)));
  const data = typeTreeFile(
    Array.from({ length: 32767 }, (_, i) => i),
    strings,
  );
  for (const options of LIMITS) {
    assert.throws(
      () =>
        load({ name: "level0", data }, options && { maxDecompressedBytes: data.length }).objects,
      (e: unknown) =>
        e instanceof CorruptError &&
        /type tree strings overlap: \d+ bytes of them in a 32767-byte buffer, .* 262136/.test(
          e.message,
        ),
    );
  }
});

test("type tree strings that share their ends still load", () => {
  const data = typeTreeFile([0, 2, 4, 6, 7], Uint8Array.from(cstr("m_Name")));
  assert.deepEqual(
    readSerializedFile(data).types[0]!.nodes!.map((node) => node.name),
    ["m_Name", "Name", "me", "", ""],
  );
});

/** A SerializedFile (format 17) without type trees: TextAssets at these offsets into `payload`. */
function textAssets(entries: [offset: number, size: number][], payload: Uint8Array): Uint8Array {
  const table = Buffer.alloc(20 * entries.length);
  entries.forEach(([offset, size], i) => {
    table.writeUInt32LE(i + 1, 20 * i); // path id, 8 bytes
    table.writeUInt32LE(offset, 20 * i + 8);
    table.writeUInt32LE(size, 20 * i + 12); // then type index 0
  });
  const meta = Buffer.concat([
    Uint8Array.from([
      ...cstr("2017.4.1f1"),
      ...le32(5), // target platform
      0, // no type trees
      ...le32(1), // one type: class 49, not stripped, no script, its hash
      ...le32(49),
      ...[0, 0xff, 0xff],
      ...new Array<number>(16).fill(0),
      ...le32(entries.length),
      0, // the table is 4-aligned in the file, whose header is 20 bytes
    ]),
    table,
    new Uint8Array(9), // no scripts or externals, no user information
  ]);
  const start = 20 + meta.length;
  return new Uint8Array(
    Buffer.concat([
      Uint8Array.from([meta.length, start + payload.length, 17, start].flatMap(be32)),
      new Uint8Array(4),
      meta,
      payload,
    ]),
  );
}

/** A TextAsset's `m_Name` of `length` characters, then an empty `m_Script`. */
const named = (length: number) =>
  Uint8Array.from([...le32(length), ...new Array<number>(length).fill(97), ...le32(0)]);

test("10,000 objects on the same 200,000 bytes are corrupt", () => {
  // Their names were 2 GB of text, which ended the process.
  const payload = named(200_000);
  const data = textAssets(
    Array.from({ length: 10_000 }, () => [0, payload.length]),
    payload,
  );
  for (const options of LIMITS) {
    assert.throws(
      () =>
        load({ name: "level0", data }, options && { maxDecompressedBytes: data.length }).objects,
      (e: unknown) =>
        e instanceof CorruptError &&
        /objects overlap: the first 17 of 10000 take 3400136 bytes in a 400\d{3}-byte file/.test(
          e.message,
        ),
    );
  }
});

test("objects that share bytes still load up to 8 times the file", () => {
  const payload = named(10_000);
  const shared = (count: number) =>
    textAssets(
      Array.from({ length: count }, () => [0, payload.length]),
      payload,
    );
  const names = [...load({ name: "level0", data: shared(8) }).assets()].map((a) => a.name);
  assert.deepEqual(names, new Array<string>(8).fill("a".repeat(10_000)));
  assert.throws(() => readSerializedFile(shared(9)), /objects overlap: the first 9 of 9 take/);
});

test("an object that starts past the end does not raise the limit for the others", () => {
  const entries: [number, number][] = [[0xfffffff0, 1]];
  for (let i = 0; i < 10_000; i++) entries.push([0, 200_000]);
  assert.throws(
    () => readSerializedFile(textAssets(entries, new Uint8Array(200_000))),
    /objects overlap: the first 18 of 10001 take 3400000 bytes/,
  );
});

test("an object that runs past the end is still named, not counted as overlap", () => {
  const data = textAssets([[0, 0xffffffff]], named(4));
  assert.equal(readSerializedFile(data).objects.length, 1);
  assert.throws(
    () => load({ name: "level0", data }).objects,
    /object 1 data at \d+ of 4294967295 bytes ends at \d+, past the end/,
  );
});

/**
 * A SerializedFile (format 17) with one type and `count` objects of it, all on the same `size`
 * bytes. The type has `fields` direct children: `size` of one byte, then empty ones.
 */
function emptyObjects(fields: number, count: number, size = 0): Uint8Array {
  const nodes = Buffer.alloc(24 * (fields + 1));
  const strings = [...cstr("Base"), ...cstr("UInt8")];
  for (let i = 1; i <= fields; i++) {
    nodes[24 * i + 2] = 1; // level
    nodes.writeUInt32LE(i <= size ? 5 : 0, 24 * i + 4); // type "UInt8" or "Base"
    nodes.writeUInt32LE(strings.length, 24 * i + 8); // name
    strings.push(...cstr(`f${i.toString(36)}`));
  }
  const table = Buffer.alloc(20 * count);
  for (let i = 0; i < count; i++) {
    table.writeUInt32LE(i + 1, 20 * i); // path id, 8 bytes
    table.writeUInt32LE(size, 20 * i + 12); // at offset 0, then type index 0
  }
  const front = [
    ...cstr("2017.4.1f1"),
    ...le32(5), // target platform
    1, // type trees
    ...le32(1), // one type: a class without a reader, not stripped, no script, its hash
    ...le32(1000),
    ...[0, 0xff, 0xff],
    ...new Array<number>(16).fill(0),
    ...le32(fields + 1),
    ...le32(strings.length),
  ];
  const meta = Buffer.concat([
    Uint8Array.from(front),
    nodes,
    Uint8Array.from([...strings, ...le32(count)]),
    // The table is 4-aligned in the file, whose header is 20 bytes.
    new Uint8Array(-(front.length + strings.length) & 3),
    table,
    new Uint8Array(9), // no scripts or externals, no user information
  ]);
  const start = 20 + meta.length;
  return new Uint8Array(
    Buffer.concat([
      Uint8Array.from([meta.length, start + size, 17, start].flatMap(be32)),
      new Uint8Array(4),
      meta,
      new Uint8Array(size),
    ]),
  );
}

const OVER_FILE =
  /level0: .*the objects of a \d+-byte file hold more than \d+ values beyond .* at object \d+, "f/;

test("10,000 empty objects that share a type tree of 6,000 nodes are corrupt", () => {
  // Their 60 million values ended a process with a heap of 1 GB.
  const data = emptyObjects(5_999, 10_000);
  const assets = [...load({ name: "level0", data }).assets()];
  // One value per node, the root aside; each object alone is within its own limit.
  const readable = Math.floor((data.length * 4) / 5_999);
  assert.ok(readable < 300);
  const values = assets.slice(0, readable).map((asset) => asset.data as object);
  assert.ok(values.every((value) => Object.keys(value).length === 5_999));
  for (const asset of assets.slice(readable)) {
    assert.throws(
      () => asset.data,
      (e: unknown) => e instanceof CorruptError && OVER_FILE.test(e.message),
    );
  }
});

test("an object counts once towards the limit of its file, however often it is read", () => {
  const data = emptyObjects(1_000, 200);
  const assets = [...load({ name: "level0", data }).assets()];
  const readable = Math.floor((data.length * 4) / 1_000);
  assert.ok(readable < assets.length);
  for (let i = 0; i < 2 * readable; i++) {
    assert.equal(assets[0]!.name, "");
    assert.equal(Object.keys(assets[0]!.data as object).length, 1_000);
    assets[0]!.release();
  }
  for (const asset of assets.slice(0, readable)) assert.ok(asset.data);
  assert.throws(() => assets[readable]!.data, OVER_FILE);
  // What was read stays readable, and another load of the file starts anew.
  assets[1]!.release();
  assert.ok(assets[1]!.data);
  assert.ok([...load({ name: "level0", data }).assets()][readable]!.data);
});

test("values that the bytes of an object pay for do not count towards the limit of its file", () => {
  // 1,000 values in 250 bytes, 4 per byte, and 200,000 in all, over the 4 per byte of the file.
  const data = emptyObjects(1_000, 200, 250);
  assert.ok(data.length * 4 < 200_000);
  for (const asset of load({ name: "level0", data }).assets()) {
    assert.equal(Object.keys(asset.data as object).length, 1_000);
  }
});

const OVER_FILE_TOTAL =
  /^level0: .*the objects of a \d+-byte file hold more than \d+ values, at object \d+, "f/;

/** Reads the file on stdin, holding the data of every asset; prints how many it could read. */
const READ_ALL = `
import { readFileSync } from "node:fs";
import { load } from ${JSON.stringify(new URL("../src/env.ts", import.meta.url).href)};
const env = load({ name: "level0", data: new Uint8Array(readFileSync(0)) });
let read = 0;
const errors = [];
for (const asset of env.assets()) {
  try {
    asset.data;
    read++;
  } catch (error) {
    errors.push(error);
  }
}
const names = [...new Set(errors.map((error) => error.name))];
console.log(JSON.stringify({ read, refused: errors.length, names, message: errors[0]?.message }));
`;

test("980 objects on the same 3,000 bytes are corrupt, read with a heap of 1 GB (#519)", () => {
  // Each holds 12,000 values, 4 per byte of its own: 11.8 million, which ended the process.
  const data = emptyObjects(12_000, 980, 3_000);
  assert.equal(data.length, 369_389);
  const child = spawnSync(
    process.execPath,
    ["--max-old-space-size=1024", "--import=tsx", "--input-type=module", "--eval", READ_ALL],
    // The working directory is where `tsx` is looked up.
    { input: data, encoding: "utf8", cwd: fileURLToPath(new URL(".", import.meta.url)) },
  );
  assert.equal(child.status, 0, child.stderr);
  const { read, refused, names, message } = JSON.parse(child.stdout);
  assert.equal(read, Math.floor((data.length * 8) / 12_000));
  assert.equal(refused, 980 - read);
  assert.deepEqual(names, ["CorruptError"]);
  assert.match(message, OVER_FILE_TOTAL);
});

test("an object whose bytes are shared counts once, however often it is read", () => {
  const data = emptyObjects(1_000, 400, 250);
  const assets = [...load({ name: "level0", data }).assets()];
  const readable = Math.floor((data.length * 8) / 1_000);
  assert.ok(readable < assets.length);
  for (let i = 0; i < 2 * readable; i++) {
    assert.equal(Object.keys(assets[0]!.data as object).length, 1_000);
    assets[0]!.release();
  }
  for (const asset of assets.slice(0, readable)) assert.ok(asset.data);
  assert.throws(
    () => assets[readable]!.data,
    (e: unknown) => e instanceof CorruptError && OVER_FILE_TOTAL.test(e.message),
  );
  // What was read stays readable, and another load of the file starts anew.
  assets[1]!.release();
  assert.ok(assets[1]!.data);
  assert.ok([...load({ name: "level0", data }).assets()][readable]!.data);
});
