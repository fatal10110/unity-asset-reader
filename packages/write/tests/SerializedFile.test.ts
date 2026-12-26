import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CorruptError,
  load,
  readSerializedFile,
  type SerializedFile,
  UnsupportedError,
} from "unity-asset-reader";
import { writeSerializedFile } from "../src/index.js";
import { type BuiltObject, build, fixtureFiles } from "./files.js";

const FILES = fixtureFiles();

/** `length` bytes that no fixture object holds. */
const filler = (length: number): Uint8Array =>
  Uint8Array.from({ length }, (_, i) => (i * 7 + 0xa5) & 0xff);

const equal = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0;

/** The parts of a parsed file that a change of object data must leave alone. */
function unchangedParts(file: SerializedFile): unknown {
  const { header, objects, ...rest } = file;
  const { fileSize: _, ...sizes } = header;
  return {
    ...rest,
    header: sizes,
    objects: objects.map(({ byteStart: _start, byteSize: _size, ...object }) => object),
  };
}

/** Check `out` against the file it was written from and the changes, reading it with core. */
function check(
  name: string,
  data: Uint8Array,
  changes: ReadonlyMap<bigint, Uint8Array>,
  out: Uint8Array,
): void {
  const before = readSerializedFile(data);
  const after = readSerializedFile(out);
  assert.equal(after.header.fileSize, out.length, name);
  assert.deepEqual(unchangedParts(after), unchangedParts(before), name);
  before.objects.forEach((old, i) => {
    const object = after.objects[i]!;
    const bytes = out.subarray(object.byteStart, object.byteStart + object.byteSize);
    const want =
      changes.get(old.pathId) ?? data.subarray(old.byteStart, old.byteStart + old.byteSize);
    assert.ok(equal(bytes, want), `${name}: bytes of ${old.pathId}`);
    assert.equal(object.byteStart % 16, old.byteStart % 16, `${name}: start of ${old.pathId}`);
  });
}

/** Objects that share no bytes, in the order of their data. */
function assertApart(name: string, file: SerializedFile): void {
  let end = file.header.dataOffset;
  for (const object of [...file.objects].sort(
    (a, b) => a.byteStart - b.byteStart || a.byteSize - b.byteSize,
  )) {
    assert.ok(object.byteStart >= end, `${name}: ${object.pathId} overlaps the one before`);
    end = object.byteStart + object.byteSize;
  }
}

test("the fixtures hold every kind of file the tests below rely on", () => {
  const files = FILES.map(({ data }) => readSerializedFile(data));
  assert.ok(files.length >= 244, `${files.length} files`);
  assert.deepEqual([...new Set(files.map((file) => file.header.version))].sort(), [21, 22, 23]);
  const inOrder = ({ objects }: SerializedFile): boolean =>
    objects.every((object, i) => i === 0 || objects[i - 1]!.byteStart < object.byteStart);
  assert.ok(files.some(inOrder));
  assert.ok(!files.every(inOrder), "a table that is not in the order of the data");
});

test("with no changes the output equals the input, for every fixture file", () => {
  for (const { name, data } of FILES) {
    const out = writeSerializedFile(data, new Map());
    assert.ok(equal(out, data), name);
    assert.notEqual(out.buffer, data.buffer, `${name}: a copy`);
  }
});

test("an object replaced by its own bytes changes nothing, for every fixture file", () => {
  for (const { name, data } of FILES) {
    const own = readSerializedFile(data).objects.map(
      (o) => [o.pathId, data.subarray(o.byteStart, o.byteStart + o.byteSize)] as const,
    );
    assert.ok(equal(writeSerializedFile(data, new Map(own)), data), name);
  }
});

for (const [kind, resize] of [
  ["longer", (size: number) => size + 13],
  ["shorter", (size: number) => Math.floor(size / 2)],
  ["empty", () => 0],
] as const) {
  test(`one object made ${kind}: core reads it and all others, for every fixture file`, () => {
    for (const { name, data } of FILES) {
      const { objects } = readSerializedFile(data);
      // The first, a middle and the last one of the table.
      for (const at of new Set([0, objects.length >> 1, objects.length - 1])) {
        const { pathId, byteSize } = objects[at]!;
        const changes = new Map([[pathId, filler(resize(byteSize))]]);
        const out = writeSerializedFile(data, changes);
        check(name, data, changes, out);
        assertApart(name, readSerializedFile(out));
      }
    }
  });
}

test("every object changed at once, each to another size", () => {
  for (const { name, data } of FILES) {
    const { objects } = readSerializedFile(data);
    const changes = new Map(objects.map((o, i) => [o.pathId, filler((i * 5) % 40)]));
    const out = writeSerializedFile(data, changes);
    check(name, data, changes, out);
    assertApart(name, readSerializedFile(out));
  }
});

test("a file grown and then restored to its old bytes is the input again", () => {
  for (const { name, data } of FILES) {
    const { pathId, byteStart, byteSize } = readSerializedFile(data).objects[0]!;
    const old = data.slice(byteStart, byteStart + byteSize);
    const grown = writeSerializedFile(data, new Map([[pathId, filler(byteSize + 100)]]));
    assert.ok(equal(writeSerializedFile(grown, new Map([[pathId, old]])), data), name);
  }
});

test("load() reads a changed TextAsset out of the output", () => {
  const text = (value: string): Uint8Array => {
    const bytes = Buffer.from(value);
    const padded = Buffer.alloc(4 + Math.ceil(bytes.length / 4) * 4);
    padded.writeInt32LE(bytes.length);
    bytes.copy(padded, 4);
    return padded;
  };
  let seen = 0;
  for (const { name, data } of FILES) {
    const [asset] = load([{ name: "a.assets", data }]).assets("TextAsset");
    if (!asset) continue;
    seen++;
    const bytes = Buffer.concat([text("renamed"), text("a longer text than before".repeat(9))]);
    const out = writeSerializedFile(data, new Map([[asset.pathId, bytes]]));
    const env = load([{ name: "a.assets", data: out }]);
    const after = [...env.assets("TextAsset")].find((a) => a.pathId === asset.pathId)!;
    assert.equal(after.name, "renamed", name);
  }
  assert.ok(seen > 0);
});

// --- built files: formats and layouts no fixture has ---------------------------

/** Three objects on 8 bytes, listed out of the order of their data. */
const TABLE: BuiltObject[] = [
  { pathId: 3n, start: 24, size: 9 },
  { pathId: 1n, start: 0, size: 6 },
  { pathId: 2n, start: 8, size: 12 },
];

for (let format = 9; format <= 23; format++) {
  for (const bigEndian of [false, true]) {
    test(`format ${format}, ${bigEndian ? "big" : "little"}-endian, built`, () => {
      for (const bigIds of format < 14 ? [false, true] : [false]) {
        const data = build(format, TABLE, filler(33), { bigEndian, bigIds });
        const name = `format ${format}, bigIds ${bigIds}`;
        const parsed = readSerializedFile(data);
        assert.equal(parsed.externals[0]!.fileName, "other.assets");
        assert.deepEqual(
          parsed.objects.map((o) => o.pathId),
          [3n, 1n, 2n],
        );
        assert.ok(equal(writeSerializedFile(data, new Map()), data), name);
        for (const pathId of [1n, 2n, 3n]) {
          for (const size of [0, 1, 21]) {
            const changes = new Map([[pathId, filler(size).reverse()]]);
            const out = writeSerializedFile(data, changes);
            check(name, data, changes, out);
            assertApart(name, readSerializedFile(out));
          }
        }
      }
    });
  }
}

test("objects that share bytes keep them when one of them changes", () => {
  const table: BuiltObject[] = [
    { pathId: 1n, start: 0, size: 40 },
    { pathId: 2n, start: 8, size: 8 }, // inside 1
    { pathId: 3n, start: 8, size: 8 }, // the same bytes as 2
    { pathId: 4n, start: 32, size: 16 }, // the end of 1, and 8 more
    { pathId: 5n, start: 48, size: 4 },
  ];
  const data = build(22, table, filler(52));
  assert.ok(equal(writeSerializedFile(data, new Map()), data));
  for (const { pathId } of table) {
    for (const size of [0, 3, 8, 60]) {
      const changes = new Map([[pathId, new Uint8Array(size).fill(0x11)]]);
      check(`${pathId}, ${size} bytes`, data, changes, writeSerializedFile(data, changes));
    }
  }
  const all = new Map(table.map(({ pathId }, i) => [pathId, new Uint8Array(20).fill(i)]));
  check("all", data, all, writeSerializedFile(data, all));
});

test("bytes of no object stay when nothing before them changes", () => {
  const table: BuiltObject[] = [
    { pathId: 1n, start: 0, size: 5 },
    { pathId: 2n, start: 64, size: 5 },
    { pathId: 3n, start: 72, size: 5 },
  ];
  const data = build(22, table, filler(90));
  const changes = new Map([[2n, filler(30)]]);
  const out = writeSerializedFile(data, changes);
  check("gap", data, changes, out);
  const [first, second] = readSerializedFile(data).objects;
  const gap = [first!.byteStart + first!.byteSize, second!.byteStart] as const;
  assert.ok(equal(out.subarray(...gap), data.subarray(...gap)));
  assert.ok(equal(out.subarray(-13), data.subarray(-13)), "bytes after the last object");
});

test("a file with no objects is copied", () => {
  const data = build(22, [], new Uint8Array(0));
  assert.ok(equal(writeSerializedFile(data, new Map()), data));
});

// --- what it refuses -----------------------------------------------------------

test("refuses a path id the file does not have", () => {
  const data = build(22, TABLE, filler(33));
  assert.throws(
    () => writeSerializedFile(data, new Map([[99n, filler(1)]])),
    (e) => e instanceof RangeError && /no object with path id 99/.test(e.message),
  );
});

test("refuses an object of 2^32 bytes, in every format", () => {
  // Never written to, so the system does not back it with memory.
  const huge = new Uint8Array(2 ** 32);
  for (const format of [21, 22]) {
    const data = build(format, TABLE, filler(33));
    assert.throws(
      () => writeSerializedFile(data, new Map([[2n, huge]])),
      (e) => e instanceof RangeError && /object 2 would take 4294967296 bytes/.test(e.message),
    );
  }
});

test("refuses a file of 2^32 bytes below format 22", () => {
  const half = new Uint8Array(2 ** 31);
  const changes = new Map([
    [1n, half],
    [2n, half],
  ]);
  assert.throws(
    () => writeSerializedFile(build(21, TABLE, filler(33)), changes),
    (e) => e instanceof RangeError && /format 21 holds at most 4294967295/.test(e.message),
  );
});

test("refuses formats below 9, whose metadata follows the objects", () => {
  // Format 6 has no version string, platform or 64-bit id flag: all counts are 0.
  const data = new Uint8Array(16 + 14);
  const view = new DataView(data.buffer);
  view.setUint32(0, 14);
  view.setUint32(4, data.length);
  view.setUint32(8, 6);
  view.setUint32(12, 16);
  assert.equal(readSerializedFile(data).header.version, 6);
  assert.throws(
    () => writeSerializedFile(data, new Map()),
    (e) => e instanceof UnsupportedError && e.found === 6 && /expected 9 to 23/.test(e.message),
  );
});

test("refuses a file that does not hold together", () => {
  const corrupt = (data: Uint8Array, message: RegExp): void =>
    assert.throws(
      () => writeSerializedFile(data, new Map()),
      (e) => e instanceof CorruptError && message.test(e.message),
    );
  const data = build(22, TABLE, filler(33));
  corrupt(data.subarray(0, -1), /file size of \d+ bytes, but the file has \d+/);
  corrupt(
    build(22, [TABLE[0]!, { ...TABLE[1]!, pathId: 3n }], filler(33)),
    /lists path id 3 twice/,
  );
  corrupt(build(22, [{ pathId: 1n, start: 30, size: 4 }], filler(33)), /outside the object data/);
  const early = build(22, TABLE, filler(33));
  new DataView(early.buffer).setBigInt64(32, 48n); // data offset: where the metadata starts
  corrupt(early, /outside the object data/);
});
