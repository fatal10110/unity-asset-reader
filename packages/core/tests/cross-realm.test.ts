// Bytes made in another realm (#462): `instanceof Uint8Array` does not hold for
// them, but `load()` and `open()` read them like this realm's own.

import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { golden, loadFixture, sha256 } from "../../../fixtures/helpers.js";
import { load, type Env, type LoadSource } from "../src/env.js";
import { open } from "../src/open.js";

const BUNDLE = "editor/6000.3.25f1/lz4/texture";
const EXPECTED = Object.entries(golden(BUNDLE).files).map(([path, { sha256 }]) => [path, sha256]);

/** `bytes` as a `Uint8Array` of another realm, 8 bytes into a longer buffer. */
function foreign(bytes: Uint8Array): Uint8Array {
  const array = runInNewContext(
    `new Uint8Array(new ArrayBuffer(${bytes.length + 16}), 8, ${bytes.length})`,
  ) as Uint8Array;
  array.set(bytes);
  assert.ok(!(array instanceof Uint8Array), "made in another realm");
  return array;
}

const hashes = (env: Env) => env.files.map(({ path, data }) => [path, sha256(data)]);

test("load() and open() read a bundle in a Uint8Array from another realm", async () => {
  const data = foreign(loadFixture(BUNDLE));
  for (const source of [data, { name: "texture.bundle", data }]) {
    assert.deepStrictEqual(hashes(load(source)), EXPECTED);
    assert.deepStrictEqual(hashes(await open(source)), EXPECTED);
  }
});

test("such an array is viewed as this realm's Uint8Array, not copied", async () => {
  const data = foreign(new Uint8Array([1, 2, 3]));
  const source = { name: "a.resS", data };
  for (const env of [load(source), await open(source)]) {
    const file = env.files[0]!.data;
    assert.ok(file instanceof Uint8Array);
    assert.equal(file.buffer, data.buffer);
    assert.equal(file.byteOffset, 8);
    assert.equal(file.length, 3);
  }
});

test("an array of this realm is used as it is, a subclass included", async () => {
  for (const data of [new Uint8Array([1, 2, 3]), Buffer.from([1, 2, 3])]) {
    const source = { name: "a.resS", data };
    assert.equal(load(source).files[0]!.data, data);
    assert.equal((await open(source)).files[0]!.data, data);
  }
});

test("other typed arrays and DataView are refused, whatever realm or tag", async () => {
  const kinds = [
    "new Int8Array(4)",
    "new Uint8ClampedArray(4)",
    "new Uint16Array(4)",
    "new Float32Array(4)",
    "new BigUint64Array(4)",
    "new DataView(new ArrayBuffer(4))",
    // A tag the caller sets does not make it bytes.
    "Object.defineProperty(new Int8Array(4), Symbol.toStringTag, { value: 'Uint8Array' })",
    "({ [Symbol.toStringTag]: 'Uint8Array', length: 4 })",
  ];
  for (const kind of kinds) {
    for (const value of [runInNewContext(kind), (0, eval)(kind)] as LoadSource[]) {
      const named = { name: "a", data: value } as LoadSource;
      assert.throws(() => load(value), TypeError, kind);
      assert.throws(() => load(named), { name: "TypeError", message: /^a: expected/ }, kind);
      await assert.rejects(open(value), TypeError, kind);
      await assert.rejects(open(named), { name: "TypeError", message: /^a: expected/ }, kind);
    }
  }
});
