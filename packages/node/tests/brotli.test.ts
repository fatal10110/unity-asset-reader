// loadPath() and readPath() unwrap brotli with node:zlib; core refuses it (#332).
// There is no Unity-built .br fixture. These files are fixtures compressed here,
// with Unity's marker in a metadata block (RFC 7932, 9.2) in front.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { after, test } from "node:test";
import { brotliCompressSync, constants, createBrotliCompress, gzipSync } from "node:zlib";
import { CorruptError, load, open, UnsupportedError } from "unity-asset-reader";

import { loadFixture } from "../../../fixtures/helpers.js";
import { loadPath, readPath } from "../src/index.js";

const MARKER = "UnityWeb Compressed Content (brotli)";
const MIB = 1024 * 1024;
const tmp = mkdtempSync(join(tmpdir(), "unity-asset-reader-node-brotli-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

/** Write `files` (name → bytes) into a new folder. */
function folder(name: string, files: Record<string, Uint8Array>): string {
  const root = join(tmp, name);
  mkdirSync(root);
  for (const [path, data] of Object.entries(files)) writeFileSync(join(root, path), data);
  return root;
}

/** `data` as one brotli stream that starts with the marker. */
async function brotli(data: Uint8Array): Promise<Uint8Array> {
  // The window size and the metadata block, which ends on a byte boundary.
  const head = brotliCompressSync(MARKER, {
    finishFlush: constants.BROTLI_OPERATION_EMIT_METADATA,
  });
  assert.equal(head.indexOf("brotli"), 0x20);
  // Flushed first, a stream starts with the window size and an empty block, two
  // bytes together, so what follows is on a byte boundary too.
  const stream = createBrotliCompress();
  stream.flush(() => stream.end(data));
  const body = await buffer(stream);
  assert.deepEqual([...body.subarray(0, 2)], [head[0], 0]);
  return Uint8Array.from(Buffer.concat([head, body.subarray(2)]));
}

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

/** Matches the `CorruptError` of a brotli file, naming it. */
const corrupt = (path: string) => (error: unknown) => {
  assert.ok(error instanceof CorruptError, String(error));
  assert.ok(error.message.startsWith(`${path}: brotli stream of `), error.message);
  assert.match(error.message, /failed to inflate: unexpected end of file$/);
  return true;
};

test("a brotli-compressed fixture reads as the fixture itself", async () => {
  for (const name of ["webdata.data", "lz4.bundle"]) {
    const plain = loadFixture(name);
    const root = folder(`same-${name}`, { [name]: plain, [`${name}.br`]: await brotli(plain) });
    const path = join(root, `${name}.br`);

    const env = loadPath(path);
    const expected = loadPath(join(root, name));
    assert.ok(expected.files.length > 0);
    assert.deepEqual(env.files, expected.files);
    assert.equal(env.objects.length, expected.objects.length);

    assert.deepEqual(readPath(path), [
      { name: `${name}.br`, data: plain, parts: 0, unpackedBytes: plain.length },
    ]);
  }
});

test("load() and open() refuse brotli, naming the package that reads it", async () => {
  const data = await brotli(loadFixture("webdata.data"));
  const refused = (error: unknown) => {
    assert.ok(error instanceof UnsupportedError, String(error));
    assert.equal(error.found, "brotli");
    assert.match(error.message, /unity-asset-reader-node/);
    return true;
  };
  assert.throws(() => load(data), refused);
  await assert.rejects(open(data), refused);
});

test("a folder's leaf keeps its .br name; a resource file's bytes are its own", async () => {
  const leaf = Uint8Array.from({ length: 40 }, (_, i) => (i * 7) & 0xff);
  const data = await brotli(leaf);
  const env = loadPath(folder("leaves", { "a.resS.br": data, "b.resS": data }));
  assert.deepEqual(
    env.files.map((f) => [f.path, f.data]),
    [
      ["a.resS.br", leaf],
      ["b.resS", data],
    ],
  );
});

test("a .br file without Unity's marker is not unwrapped", () => {
  const data = Uint8Array.from(brotliCompressSync(loadFixture("lz4.bundle")));
  const [input] = readPath(join(folder("unmarked", { "a.br": data }), "a.br"));
  assert.deepEqual(input!.data, data);
  assert.equal(input!.unpackedBytes, 0);
});

test("a brotli stream that is cut short is refused, naming the file", async () => {
  const data = await brotli(loadFixture("lz4.bundle"));
  const root = folder("corrupt", {
    cut: data.subarray(0, data.length - 1),
    marker: data.subarray(0, 0x20 + 6),
  });
  for (const name of ["cut", "marker"]) {
    const path = join(root, name);
    assert.throws(() => loadPath(path), corrupt(path));
    assert.throws(() => readPath(path), corrupt(path));
  }
});

test("inflating stops at maxDecompressedBytes, and onError leaves only that file out", async () => {
  const bomb = await brotli(new Uint8Array(64 * MIB));
  assert.ok(bomb.length < 1000, `${bomb.length} bytes`);
  // Inflating to the end would find the last byte missing and be a CorruptError.
  const cut = bomb.subarray(0, bomb.length - 1);
  const root = folder("bomb", { "bomb.br": cut, "lz4.bundle": loadFixture("lz4.bundle") });
  const path = join(root, "bomb.br");
  const options = { maxDecompressedBytes: MIB };
  assert.throws(() => loadPath(path, options), over(path, MIB));
  assert.throws(() => readPath(path, options), over(path, MIB));
  assert.throws(() => loadPath(path), CorruptError);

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

  const told: unknown[] = [];
  const inputs = readPath(root, { ...options, onError: ({ where }) => told.push(where) });
  assert.deepEqual(
    inputs.map((input) => input.name),
    ["lz4.bundle"],
  );
  assert.deepEqual(told, [{ file: path }]);
});

test("gzip and brotli layers count together, to the byte", async () => {
  const leaf = new Uint8Array(100).fill(7);
  const inner = await brotli(leaf);
  const outer = gzipSync(inner);
  const root = folder("mixed", { "a.br.gz": outer, "b.gz.br": await brotli(gzipSync(leaf)) });
  const path = join(root, "a.br.gz");
  const total = inner.length + leaf.length;

  const [input] = readPath(path, { maxDecompressedBytes: total });
  assert.deepEqual(input!.data, leaf);
  assert.equal(input!.unpackedBytes, total);
  assert.throws(() => readPath(path, { maxDecompressedBytes: total - 1 }), over(path, total - 1));
  assert.deepEqual(readPath(join(root, "b.gz.br"))[0]!.data, leaf);
});

test("a limit of 0 takes a brotli stream of nothing, and refuses one byte", async () => {
  const root = folder("zero", {
    empty: await brotli(new Uint8Array()),
    one: await brotli(Uint8Array.of(1)),
  });
  const options = { maxDecompressedBytes: 0 };
  assert.equal(readPath(join(root, "empty"), options)[0]!.data.length, 0);
  assert.throws(() => readPath(join(root, "one"), options), over(join(root, "one"), 0));
});

test("gzip and brotli wrappers share one depth cap", async () => {
  let data: Uint8Array = Uint8Array.of(1, 2, 3);
  for (let i = 0; i < 8; i++) data = gzipSync(await brotli(data));
  const root = folder("deep", { ok: data, deep: gzipSync(data) });
  assert.deepEqual(readPath(join(root, "ok"))[0]!.data, Uint8Array.of(1, 2, 3));
  assert.throws(() => readPath(join(root, "deep")), /deep: unsupported container nesting: 17/);
});
