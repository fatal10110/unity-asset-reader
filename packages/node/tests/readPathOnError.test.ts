// readPath() with `onError`: a file that cannot be read is left out and reported,
// as loadPath() does it, and the others are returned (#435).

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { CorruptError, load, type Failure, type OnError } from "unity-asset-reader";

import { loadFixture } from "../../../fixtures/helpers.js";
import { loadPath, readPath } from "../src/index.js";

const root = mkdtempSync(join(tmpdir(), "unity-asset-reader-node-read-on-error-"));
after(() => rmSync(root, { recursive: true, force: true }));

writeFileSync(join(root, "a.bundle"), loadFixture("lz4.bundle"));
// Two files that cannot be read: a part is missing, and a gzip stream that is none.
writeFileSync(join(root, "b.split1"), Uint8Array.of(1));
writeFileSync(join(root, "c.gz"), Uint8Array.of(0x1f, 0x8b, 1, 2, 3));
// It reads, and only load() can tell what it is.
writeFileSync(join(root, "d.zip"), Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4));

const names = (onError?: OnError) => readPath(root, { onError }).map(({ name }) => name);

test("readPath() with onError leaves out and reports what cannot be read", () => {
  const reported: Failure[] = [];
  const left = names((failure) => void reported.push(failure));
  assert.deepEqual(left, ["a.bundle", "d.zip"]);
  assert.deepEqual(names("skip"), left);
  assert.deepEqual(
    reported.map(({ where }) => where).sort((a, b) => (a.file! < b.file! ? -1 : 1)),
    [{ file: join(root, "b") }, { file: join(root, "c.gz") }],
  );
  for (const { error } of reported) assert.ok(error instanceof CorruptError);

  // What loadPath() reports while it reads; load() has the rest.
  const all = loadPath(root, { onError: "skip" }).errors;
  assert.deepEqual(all.slice(0, 2), reported);
  assert.deepEqual(
    load(readPath(root, { onError: "skip" }), { onError: "skip" }).errors.map((f) => f.where),
    [{ file: "d.zip" }],
  );
});

test("readPath() throws by default, and what is not one file's failure in every mode", () => {
  assert.throws(() => names(), CorruptError);
  assert.throws(() => names("throw"), CorruptError);
  assert.throws(() => readPath(join(root, "gone"), { onError: "skip" }), { code: "ENOENT" });
  assert.throws(() => names("ignore" as OnError), {
    name: "TypeError",
    message: 'readPath: onError must be "throw", "skip" or a function, got ignore',
  });
  // What a function throws comes out of the call.
  const stop = new Error("stop");
  assert.throws(
    () =>
      names(() => {
        throw stop;
      }),
    (error) => error === stop,
  );
});
