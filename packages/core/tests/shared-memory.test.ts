// Input in shared memory (#488) is copied once when it comes in: browsers'
// `TextDecoder` and `DecompressionStream` refuse it. Node's do not, so that a
// bundle there can be read is checked in examples/tests/shared-memory.spec.mts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { load } from "../src/env.js";
import { open } from "../src/open.js";

const BYTES = [1, 2, 3];

test("load() and open() copy bytes in shared memory", async () => {
  const buffer = new SharedArrayBuffer(8);
  for (const data of [new Uint8Array(buffer, 4, 3), Buffer.from(buffer, 4, 3)]) {
    data.set(BYTES);
    const source = { name: "a.resS", data };
    for (const env of [load(source), await open(source)]) {
      const file = env.files[0]!.data;
      assert.ok(file.buffer instanceof ArrayBuffer);
      assert.deepEqual([...file], BYTES);
    }
  }
});
