// readPath(): the files loadPath() loads, for a caller that needs them too (#385).

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { gzipSync } from "node:zlib";
import { load } from "unity-asset-reader";

import { loadFixture } from "../../../fixtures/helpers.js";
import { loadPath, readPath } from "../src/index.js";

const root = mkdtempSync(join(tmpdir(), "unity-asset-reader-node-read-"));
after(() => rmSync(root, { recursive: true, force: true }));

const bundle = loadFixture("lz4.bundle");
writeFileSync(join(root, "a.split0"), bundle.subarray(0, 100));
writeFileSync(join(root, "a.split1"), bundle.subarray(100));
writeFileSync(join(root, "b.gz"), gzipSync(bundle));

test("readPath() returns each input merged and unwrapped, with its part count", () => {
  const inputs = readPath(root);
  assert.deepEqual(
    inputs.map(({ name, parts }) => [name, parts]),
    [
      ["a", 2],
      ["b.gz", 0],
    ],
  );
  for (const { data } of inputs) assert.deepEqual(data, new Uint8Array(bundle));
  assert.deepEqual(readPath(join(root, "a.split1")), [inputs[0]]);
});

test("load(readPath(path)) is loadPath(path)", () => {
  assert.deepEqual(load(readPath(root)).files, loadPath(root).files);
});

test("readPath() does not load what it reads", () => {
  // A bundle cut short: only load() can tell.
  const cut = join(root, "cut.bundle");
  writeFileSync(cut, bundle.subarray(0, 100));
  after(() => rmSync(cut, { force: true }));
  assert.equal(readPath(cut).length, 1);
  assert.throws(() => loadPath(cut));
});
