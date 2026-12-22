// `maxDecompressedBytes`: what one input of `load()` / `open()` may unpack to (#374).

import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";

import { golden, loadFixture } from "../../../fixtures/helpers.js";
import { load } from "../src/env.js";
import { CorruptError, UnsupportedError } from "../src/errors.js";
import { open } from "../src/open.js";

const MIB = 1024 * 1024;
const gzipped = (data: Uint8Array) => new Uint8Array(gzipSync(data, { level: 9 }));

interface Block {
  data: Uint8Array;
  /** What the blocks info claims the block expands to; `data.length` by default. */
  declared?: number;
  /** Compression type: 0 stored, 1 LZMA, 2 LZ4. */
  type?: number;
}

/** A UnityFS (format 6) bundle with a stored blocks info and one node over all its blocks. */
function bundle(blocks: Block[], { node = "", infoSize = 0 } = {}): Uint8Array {
  const u16 = (n: number) => [n >>> 8, n & 0xff];
  const u32 = (n: number) => [...u16(n >>> 16), ...u16(n & 0xffff)];
  const u64 = (n: number) => [...u32(Math.floor(n / 2 ** 32)), ...u32(n >>> 0)];
  const cstr = (text: string) => [...Buffer.from(text), 0];
  const total = blocks.reduce((sum, { data }) => sum + data.length, 0);

  const info = [...new Array<number>(16).fill(0), ...u32(blocks.length)];
  for (const { data, declared = data.length, type = 0 } of blocks) {
    info.push(...u32(declared), ...u32(data.length), ...u16(type));
  }
  info.push(...u32(node ? 1 : 0));
  if (node) info.push(...u64(0), ...u64(total), ...u32(0), ...cstr(node));

  const start = [...cstr("UnityFS"), ...u32(6), ...cstr("5.x.x"), ...cstr("2022.3.0f1")];
  const size = start.length + 20 + info.length + total;
  const head = [
    ...start,
    ...u64(size),
    ...u32(info.length),
    ...u32(infoSize || info.length),
    ...u32(0x40),
  ];
  return new Uint8Array(
    Buffer.concat([Uint8Array.from([...head, ...info]), ...blocks.map(({ data }) => data)]),
  );
}

/** Matches the error of an input over `limit`, reaching `found` bytes. */
const over =
  (limit: number, found: number, trail = "") =>
  (error: unknown) => {
    assert.ok(error instanceof UnsupportedError, String(error));
    assert.equal(error.kind, "decompressed size");
    assert.equal(error.found, found);
    assert.equal(
      error.message,
      `${trail}unsupported decompressed size: ${found} ` +
        `(above the ${limit} byte limit of maxDecompressedBytes)`,
    );
    return true;
  };

/** Run `run`, returning the size of the largest `new Uint8Array(<size>)` in it. */
function largestAllocation(run: () => void): number {
  const Original = globalThis.Uint8Array;
  let largest = 0;
  globalThis.Uint8Array = new Proxy(Original, {
    construct(target, args, newTarget) {
      if (typeof args[0] === "number") largest = Math.max(largest, args[0]);
      return Reflect.construct(target, args, newTarget) as object;
    },
  });
  try {
    run();
  } finally {
    globalThis.Uint8Array = Original;
  }
  return largest;
}

test("a 104-byte bundle declaring 128 MiB of LZMA is refused before it is allocated", () => {
  const block = new Uint8Array(21);
  block.set([0x5d, 0, 0, 0x80, 0]);
  const data = bundle([{ data: block, declared: 128 * MIB, type: 1 }]);
  assert.equal(data.length, 104);

  const largest = largestAllocation(() => {
    assert.throws(
      () => load({ name: "bomb.bundle", data }, { maxDecompressedBytes: MIB }),
      over(MIB, 128 * MIB, "bomb.bundle: "),
    );
  });
  assert.ok(largest <= MIB, `allocated ${largest} bytes`);
});

test("open() stops a double gzip of 1 GiB at the first chunk past the limit", async () => {
  // 16 gzip members of 64 MiB each, which Node joins into 1 GiB.
  const member = gzipped(new Uint8Array(64 * MIB));
  const data = gzipped(new Uint8Array(Buffer.concat(new Array<Uint8Array>(16).fill(member))));
  assert.ok(data.length < 4096, `${data.length} bytes`);

  await assert.rejects(
    open({ name: "bomb.gz", data }, { maxDecompressedBytes: 2 * MIB }),
    (error: unknown) => {
      assert.ok(error instanceof UnsupportedError, String(error));
      assert.equal(error.kind, "decompressed size");
      assert.match(error.message, /^bomb\.gz: unsupported decompressed size/);
      // Not the 1 GiB an inflate-then-check would report.
      assert.ok(Number(error.found) < 3 * MIB, `inflated ${error.found} bytes`);
      return true;
    },
  );
});

test("gzip layers and the bundle inside them count together", async () => {
  const inner = bundle([{ data: new Uint8Array(1000) }], { node: "a.resS" });
  const once = gzipped(inner);
  const input = { name: "a.gz", data: gzipped(once) };
  const total = once.length + inner.length + 1000;

  const env = await open(input, { maxDecompressedBytes: total });
  assert.deepEqual(env.files, [{ path: "a.resS", data: new Uint8Array(1000) }]);
  await assert.rejects(
    open(input, { maxDecompressedBytes: total - 1 }),
    over(total - 1, total, "a.gz: "),
  );
});

test("a bundle inside a bundle counts on top of it", () => {
  const inner = bundle([{ data: new Uint8Array(1000) }], { node: "a.resS" });
  const data = bundle([{ data: inner }], { node: "inner.bundle" });
  const total = inner.length + 1000;

  assert.equal(load(data, { maxDecompressedBytes: total }).files.length, 1);
  assert.throws(
    () => load({ name: "outer.bundle", data }, { maxDecompressedBytes: total - 1 }),
    over(total - 1, total, "outer.bundle: inner.bundle: "),
  );
});

test("every input has a limit of its own", async () => {
  const data = bundle([{ data: new Uint8Array(1000) }], { node: "a.resS" });
  const options = { maxDecompressedBytes: 1000 };
  assert.equal(load([data, data], options).files.length, 2);
  assert.equal((await open([data, data], options)).files.length, 2);
});

test("the declared size of the blocks info is held to the limit, not added to the blocks", () => {
  const blocks = [{ data: new Uint8Array(1000) }];
  assert.equal(load(bundle(blocks), { maxDecompressedBytes: 1000 }).files.length, 0);
  assert.throws(
    () => load(bundle(blocks, { infoSize: 64 * MIB }), { maxDecompressedBytes: 1000 }),
    over(1000, 64 * MIB, "input 0: "),
  );
});

test("the LZMA level of a legacy UnityWeb bundle is held to the limit", () => {
  const data = loadFixture("unityweb-lzma.bundle");
  assert.throws(
    () => load(data, { maxDecompressedBytes: 100 }),
    (error: unknown) => error instanceof UnsupportedError && error.kind === "decompressed size",
  );
});

test("what the caller unpacked counts, in load() and in open()", async () => {
  const limit = 1000;
  const options = { maxDecompressedBytes: limit };
  // A file nothing unpacks further: it fits exactly, then is one byte over.
  const leaf = { name: "a.resS", data: new Uint8Array(8) };
  assert.equal(load({ ...leaf, unpackedBytes: limit }, options).files.length, 1);
  assert.throws(
    () => load({ ...leaf, unpackedBytes: limit + 1 }, options),
    over(limit, limit + 1, "a.resS: "),
  );

  // A bundle, then a gzip layer, on top of it.
  const packed = {
    name: "b",
    data: bundle([{ data: new Uint8Array(100) }], { node: "a.resS" }),
    unpackedBytes: limit,
  };
  const isOver = (error: unknown) =>
    error instanceof UnsupportedError && error.kind === "decompressed size";
  assert.equal(load(packed).files.length, 1);
  assert.throws(() => load(packed, options), isOver);
  await assert.rejects(open(packed, options), isOver);
  const wrapped = { name: "c", data: gzipped(leaf.data), unpackedBytes: limit };
  await assert.rejects(open(wrapped, options), over(limit, limit + 8, "c: "));
});

test("an unpackedBytes that is no byte count is refused in every mode", async () => {
  for (const [value, type] of [
    ["1", TypeError],
    [-1, RangeError],
    [1.5, RangeError],
  ] as const) {
    const input = { name: "a", data: new Uint8Array(1), unpackedBytes: value as number };
    assert.throws(() => load(input, { onError: "skip" }), type);
    await assert.rejects(open(input, { onError: "skip" }), type);
  }
});

test("a file that is not unpacked does not count", () => {
  const data = new Uint8Array(1000);
  assert.equal(load({ name: "a.resS", data }, { maxDecompressedBytes: 0 }).files.length, 1);
});

test("an LZ4 block too short for its declared size is refused before it is allocated", () => {
  const data = bundle([{ data: new Uint8Array(10), declared: 1024 * MIB, type: 2 }]);
  const largest = largestAllocation(() => {
    assert.throws(
      () => load(data),
      (error: unknown) =>
        error instanceof CorruptError && /block of 10 bytes cannot expand/.test(error.message),
    );
  });
  assert.ok(largest < 1000, `allocated ${largest} bytes`);
});

test("a higher limit does not lift the 2 GiB buffer limit of one bundle", () => {
  const data = bundle([{ data: new Uint8Array(1), declared: 0x80000000 }]);
  assert.throws(
    () => load(data, { maxDecompressedBytes: 2 ** 40 }),
    (error: unknown) => error instanceof UnsupportedError && error.kind === "bundle size",
  );
});

test("fixtures load the same with the default limit and with it passed", async () => {
  for (const name of ["lzma.bundle", "lz4.bundle", "gzip-lz4.bundle.gz", "unityweb-lzma.bundle"]) {
    const input = { name, data: loadFixture(name) };
    const { files } = await open(input);
    assert.deepEqual(
      files.map((f) => f.path),
      Object.keys(golden(name).files),
    );
    assert.deepEqual((await open(input, { maxDecompressedBytes: 0x7fffffff })).files, files);
  }
});

test("a maxDecompressedBytes that is no byte count is refused, by open() before it fetches", async () => {
  const fetch = () => assert.fail("fetched");
  for (const [value, type] of [
    ["1", TypeError],
    [null, TypeError],
    [-1, RangeError],
    [1.5, RangeError],
    [NaN, RangeError],
    [Infinity, RangeError],
  ] as const) {
    const options = { maxDecompressedBytes: value as number };
    assert.throws(() => load([], options), type);
    await assert.rejects(open("https://example.com/a.bundle", { ...options, fetch }), type);
  }
});
