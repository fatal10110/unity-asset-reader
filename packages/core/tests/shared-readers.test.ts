// The helpers the class readers share (`src/classes/shared.ts`, #394), where a
// class reader's own test does not pin them down.

import assert from "node:assert/strict";
import { test } from "node:test";

import { assumingFit, readVector3 } from "../src/classes/shared.js";
import { CorruptError, UnsupportedError } from "../src/errors.js";
import { ClassID } from "../src/serialized/ClassID.js";
import type { ObjectReader } from "../src/serialized/ObjectReader.js";
import type { UnityVersion } from "../src/serialized/SerializedFile.js";
import { fixturesWith, objectBytes, synthetic } from "./class-readers.js";

const FROM = objectBytes(fixturesWith(ClassID.TextAsset)[0]!, ClassID.TextAsset);

/** A reader over the floats 1, 2, 3, 4 in a file of the given version. */
function floats(version: UnityVersion): ObjectReader {
  return synthetic(FROM, new Uint8Array(new Float32Array([1, 2, 3, 4]).buffer), version);
}

test("readVector3 reads the width it is given, whatever the file's version is", () => {
  for (const version of [
    [0, 0, 0, 0],
    [5, 3, 0, 0],
    [2019, 4, 0, 0],
  ] as const) {
    for (const width of [3, 4] as const) {
      const reader = floats(version);
      assert.deepEqual(readVector3(reader, width), { x: 1, y: 2, z: 3 });
      assert.equal(reader.position, width * 4, `${version.join(".")}, ${width} floats`);
    }
  }
});

test("assumingFit refuses a misfit only when the version is unknown", () => {
  const misfit = (): never => {
    throw new CorruptError("too short");
  };
  const layout = "2019's Shader layout, the only one format 21 allows";
  const stripped = floats([0, 0, 0, 0]);
  assert.equal(
    assumingFit(stripped, layout, () => 7),
    7,
  );
  assert.throws(
    () => assumingFit(stripped, layout, misfit),
    (error: unknown) =>
      error instanceof UnsupportedError &&
      error.kind === "Unity version" &&
      error.message.includes(
        `object ${stripped.pathId}: the object does not fit 2019's Shader layout, the only ` +
          "one format 21 allows (too short)",
      ),
  );
  assert.throws(() => assumingFit(floats([2019, 4, 0, 0]), layout, misfit), CorruptError);
  // Any other error is a bug, not a misfit.
  const bug = new TypeError("bug");
  assert.throws(
    () =>
      assumingFit(stripped, layout, () => {
        throw bug;
      }),
    (error: unknown) => error === bug,
  );
});
