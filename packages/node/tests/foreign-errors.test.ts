// Errors of another realm (#488): Jest runs the package in a `vm` context whose
// `Error` is not the one that Node's `fs` and `zlib` throw.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";

import * as source from "../src/index.js";

const entry = fileURLToPath(new URL("../dist/index.cjs", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "unity-asset-reader-node-foreign-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

/** The built package in a context of its own, as Jest runs it. */
function underJest(): typeof source {
  const module = { exports: {} };
  runInNewContext(`(function (module, exports, require) {${readFileSync(entry, "utf8")}\n})`, {
    Uint8Array,
  })(module, module.exports, createRequire(entry));
  return module.exports as typeof source;
}

test("loadPath() keeps the code and path of a file system error in another realm", () => {
  const path = join(tmp, "dangling");
  symlinkSync(join(tmp, "missing"), path);
  after(() => rmSync(path, { force: true }));
  const thrown = (run: () => unknown): NodeJS.ErrnoException => {
    try {
      run();
    } catch (error) {
      return error as NodeJS.ErrnoException;
    }
    return assert.fail("did not throw");
  };
  const expected = thrown(() => source.loadPath(tmp));
  assert.equal(expected.code, "ENOENT");
  const { code, path: named, message } = thrown(() => underJest().loadPath(tmp));
  assert.deepEqual([code, named, message], [expected.code, expected.path, expected.message]);
});

test("loadPath() gives zlib's reason in another realm", () => {
  const path = join(tmp, "damaged.gz");
  const data = gzipSync(new Uint8Array(100));
  data[data.length - 5]! ^= 0xff;
  writeFileSync(path, data);
  assert.throws(() => underJest().loadPath(path), {
    name: "CorruptError",
    message: `${path}: gzip stream of ${data.length} bytes failed to inflate: incorrect data check`,
  });
});
