// loadPath() unwraps gzip itself, sync with node:zlib: core's load() refuses it
// because the platform inflate is async (#348).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { gzipSync } from "node:zlib";
import { CorruptError, load, UnsupportedError } from "unity-asset-reader";

import { golden, loadFixture } from "../../../fixtures/helpers.js";
import { loadPath, readPath } from "../src/index.js";

const FIXTURE = "gzip-lz4.bundle.gz";
const tmp = mkdtempSync(join(tmpdir(), "unity-asset-reader-node-gzip-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

/** Write `files` (name → bytes) into a new folder. */
function folder(name: string, files: Record<string, Uint8Array>): string {
  const root = join(tmp, name);
  mkdirSync(root);
  for (const [path, data] of Object.entries(files)) writeFileSync(join(root, path), data);
  return root;
}

test("load() refuses the gzip fixture that loadPath() unwraps", () => {
  assert.throws(() => load(loadFixture(FIXTURE)), UnsupportedError);
});

test("loadPath() of a gzip-wrapped bundle gives the env of the bundle inside", () => {
  const root = folder("single", {
    [FIXTURE]: loadFixture(FIXTURE),
    "lz4.bundle": loadFixture("lz4.bundle"),
  });
  const env = loadPath(join(root, FIXTURE));
  const expected = loadPath(join(root, "lz4.bundle"));
  assert.deepEqual(
    env.files.map((f) => f.path),
    ["CAB-lz4", "CAB-lz4.resS"],
  );
  assert.deepEqual(env.files, expected.files);
  assert.equal(env.objects.length, expected.objects.length);
});

test("loadPath() of a folder unwraps every wrapper, keeping a leaf's .gz name", () => {
  const leaf = Uint8Array.from({ length: 40 }, (_, i) => (i * 7) & 0xff);
  const root = folder("scan", {
    [`${FIXTURE}.gz`]: gzipSync(loadFixture(FIXTURE)),
    "a.resS.gz": gzipSync(leaf),
  });
  const env = loadPath(root);
  // Inputs go in name order: `a.resS.gz` before the bundle.
  assert.deepEqual(
    env.files.map((f) => f.path),
    ["a.resS.gz", "CAB-lz4", "CAB-lz4.resS"],
  );
  assert.deepEqual(env.files[0]!.data, leaf);
});

test("loadPath() refuses a gzip file that does not inflate, naming it", () => {
  const data = loadFixture(FIXTURE);
  const root = folder("corrupt", { [FIXTURE]: data.subarray(0, data.length - 1) });
  assert.throws(
    () => loadPath(root),
    (error: unknown) => {
      assert.ok(error instanceof CorruptError);
      assert.ok(error.message.startsWith(`${join(root, FIXTURE)}: gzip stream of `), error.message);
      return true;
    },
  );
});

test("loadPath() refuses gzip nested past the depth cap", () => {
  let data: Uint8Array = gzipSync(Uint8Array.of(1, 2, 3));
  for (let i = 0; i < 16; i++) data = gzipSync(data);
  const root = folder("deep", { "deep.gz": data });
  assert.throws(
    () => loadPath(root),
    (error: unknown) => {
      assert.ok(error instanceof UnsupportedError);
      assert.match(error.message, /deep\.gz: unsupported container nesting: 17/);
      return true;
    },
  );
});

const MIB = 1024 * 1024;

/** Matches the error of a file over `limit`, naming it. */
const over = (path: string, limit: number) => (error: unknown) => {
  assert.ok(error instanceof UnsupportedError, String(error));
  assert.equal(error.kind, "decompressed size");
  assert.equal(
    error.message,
    `${path}: unsupported decompressed size: ${limit + 1} ` +
      `(above the ${limit} byte limit of maxDecompressedBytes)`,
  );
  return true;
};

test("a small double gzip past the limit is refused without inflating the rest", () => {
  const inner = gzipSync(new Uint8Array(64 * MIB), { level: 9 });
  // Inflating to the end would find the wrong length there and be a CorruptError.
  inner[inner.length - 1]! ^= 0xff;
  const data = gzipSync(inner, { level: 9 });
  assert.ok(data.length < 1000, `${data.length} bytes`);
  const root = folder("bomb", { "bomb.gz": data, "lz4.bundle": loadFixture("lz4.bundle") });
  const path = join(root, "bomb.gz");
  const options = { maxDecompressedBytes: MIB };
  assert.throws(() => loadPath(path, options), over(path, MIB));
  assert.throws(() => loadPath(root, options), over(path, MIB));
  assert.throws(() => readPath(path, options), over(path, MIB));
  assert.throws(() => loadPath(path), CorruptError);

  // With `onError` only that file is left out, reported by its path on disk.
  const env = loadPath(root, { ...options, onError: "skip" });
  assert.deepEqual(
    env.files.map((f) => f.path),
    ["CAB-lz4", "CAB-lz4.resS"],
  );
  assert.deepEqual(
    env.errors.map((f) => f.where),
    [{ file: path }],
  );
  assert.ok(over(path, MIB)(env.errors[0]!.error));
});

test("the gzip layers count together, and with the bundle inside them", () => {
  const bundle = loadFixture("lz4.bundle");
  const inner = gzipSync(bundle);
  const root = folder("together", { "lz4.bundle": bundle, "twice.gz": gzipSync(inner) });
  const layers = inner.length + bundle.length;
  const twice = join(root, "twice.gz");

  // The least limit the bundle loads under, by itself.
  const loads = (path: string, maxDecompressedBytes: number): boolean => {
    try {
      loadPath(path, { maxDecompressedBytes });
      return true;
    } catch (error) {
      assert.ok(error instanceof UnsupportedError && error.kind === "decompressed size");
      return false;
    }
  };
  let low = 0;
  let high = MIB;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (loads(join(root, "lz4.bundle"), middle)) high = middle;
    else low = middle + 1;
  }
  assert.ok(low > 0);
  assert.equal(loads(twice, layers + low), true);
  assert.equal(loads(twice, layers + low - 1), false);
  // With `onError`, `load()` gets the limit too.
  const errors = (maxDecompressedBytes: number) =>
    loadPath(twice, { maxDecompressedBytes, onError: "skip" }).errors;
  assert.deepEqual(errors(layers + low), []);
  assert.deepEqual(
    errors(layers + low - 1).map((f) => f.where),
    [{ file: twice }],
  );

  // The two steps count the same way.
  const inputs = readPath(twice, { maxDecompressedBytes: layers });
  assert.deepEqual(
    inputs.map((input) => input.unpackedBytes),
    [layers],
  );
  assert.equal(load(inputs, { maxDecompressedBytes: layers + low }).files.length, 2);
  assert.throws(() => load(inputs, { maxDecompressedBytes: layers + low - 1 }), UnsupportedError);
  assert.throws(
    () => readPath(twice, { maxDecompressedBytes: layers - 1 }),
    over(twice, layers - 1),
  );
});

test("a limit of 0 takes a gzip of nothing, and refuses one byte", () => {
  const root = folder("zero", { "empty.gz": gzipSync(new Uint8Array()), "one.gz": gzipSync("1") });
  const options = { maxDecompressedBytes: 0 };
  assert.equal(readPath(join(root, "empty.gz"), options)[0]!.data.length, 0);
  assert.throws(() => readPath(join(root, "one.gz"), options), over(join(root, "one.gz"), 0));
});

test("a file that is not unpacked does not count, and each file has its own limit", () => {
  const leaf = new Uint8Array(100);
  const root = folder("own", { a: leaf, "b.gz": gzipSync(leaf), "c.gz": gzipSync(leaf) });
  assert.equal(loadPath(root, { maxDecompressedBytes: 100 }).files.length, 3);
});

test("a maxDecompressedBytes that is no byte count is refused before anything is read", () => {
  for (const [value, type] of [
    ["1", TypeError],
    [-1, RangeError],
    [1.5, RangeError],
  ] as const) {
    const options = { maxDecompressedBytes: value as number };
    assert.throws(() => readPath(join(tmp, "missing"), options), type);
    assert.throws(() => loadPath(join(tmp, "missing"), { ...options, onError: "skip" }), type);
  }
});

test("fixtures load the same with the default limit and with it passed", () => {
  for (const name of ["lzma.bundle", "lz4.bundle", FIXTURE, "unityweb-lzma.bundle"]) {
    const root = folder(`same-${name}`, { [name]: loadFixture(name) });
    const { files } = loadPath(root);
    assert.deepEqual(
      files.map((f) => f.path),
      Object.keys(golden(name).files),
    );
    assert.deepEqual(loadPath(root, { maxDecompressedBytes: 0x7fffffff }).files, files);
  }
});
