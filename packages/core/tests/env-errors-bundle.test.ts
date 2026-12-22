// `onError` on `load()` and `open()`: an `AssetBundle` object that cannot be
// read, which `env.get()` and `asset.path` read for its container paths (#433).

import assert from "node:assert/strict";
import { test } from "node:test";

import { loadFixture } from "../../../fixtures/helpers.js";
import { load, type LoadInput } from "../src/env.js";
import { CorruptError, type Failure } from "../src/errors.js";
import { open } from "../src/open.js";

const PATH = "assets/fixtures/texture/checker.png";
const good: LoadInput = {
  name: "texture.bundle",
  data: loadFixture("editor/6000.3.25f1/lz4/texture"),
};
const [serialized] = load(good).files as [{ path: string; data: Uint8Array }];

/** The good SerializedFile, its `AssetBundle` object (path id 1) starting with 16 bytes of `ff`. */
const unreadable = Uint8Array.from(serialized.data);
const [bundleObject] = load({ name: "a", data: serialized.data }).assets("AssetBundle");
assert.equal(bundleObject!.pathId, 1n);
unreadable.fill(0xff, bundleObject!.reader.byteStart, bundleObject!.reader.byteStart + 16);

/** A SerializedFile by its header, with metadata that does not parse. */
const corrupt = Uint8Array.from(serialized.data).fill(0xff, 48);

/** A `UnityWebData1.0` container holding one file. */
function webData(name: string, data: Uint8Array): Uint8Array {
  const signature = Buffer.from("UnityWebData1.0\0");
  const head = signature.length + 16 + name.length;
  const table = Buffer.from(Uint32Array.of(head, head, data.length, name.length).buffer);
  return new Uint8Array(Buffer.concat([signature, table, Buffer.from(name), data]));
}

const inputs: LoadInput[] = [{ name: "data/other.assets", data: unreadable }, good];
const where = { file: "data/other.assets", pathId: 1n };
const message = /^data\/other\.assets: AssetBundle 1: (?!.*other\.assets).*m_Name byte count -1/;

test("without onError, an unreadable AssetBundle makes get() and path throw", () => {
  for (const options of [undefined, { onError: "throw" }] as const) {
    const env = load(inputs, options);
    const textures = [...env.assets("Texture2D")];
    assert.equal(textures.length, 2);
    // Twice: a failed read is not kept.
    for (let i = 0; i < 2; i++) {
      assert.throws(() => env.get(PATH), { name: "CorruptError", message });
      for (const texture of textures) {
        assert.throws(() => texture.path, { name: "CorruptError", message });
      }
    }
    // Nothing was left out, and reading the list does not throw.
    assert.deepEqual(env.errors, []);
  }
});

test("onError: get() and path serve the good bundle next to an unreadable AssetBundle", async () => {
  for (const env of [load(inputs, { onError: "skip" }), await open(inputs, { onError: "skip" })]) {
    const [other, texture] = env.assets("Texture2D");
    assert.equal(env.get(PATH), texture);
    assert.equal(texture!.path, PATH);
    // The paths the unreadable object lists are missing, nothing else of its file.
    assert.equal(other!.path, undefined);
    assert.equal(other!.name, texture!.name);

    assert.deepEqual(
      env.errors.map((f) => f.where),
      [where],
    );
    assert.ok(env.errors[0]!.error instanceof CorruptError);
    assert.match(env.errors[0]!.error.message, message);
    assert.equal(env.errors, env.errors);

    // The object itself is still there, and throws where it is read.
    const [bundle] = env.assets("AssetBundle");
    assert.equal(bundle!.file, "other.assets");
    assert.throws(() => bundle!.data, { name: "CorruptError", message });
    assert.equal(env.errors.length, 1);
  }
});

test("onError: the callback is called once, at the first get(), path or errors", () => {
  const accesses = {
    get: (env: ReturnType<typeof load>) => env.get(PATH),
    path: (env: ReturnType<typeof load>) => [...env.assets()].map((a) => a.path),
    errors: (env: ReturnType<typeof load>) => env.errors,
  };
  for (const [name, access] of Object.entries(accesses)) {
    const reported: Failure[] = [];
    const env = load(inputs, { onError: (failure) => void reported.push(failure) });
    assert.equal(env.objects.length, 2 * load(good).objects.length);
    assert.deepEqual(reported, [], name);
    access(env);
    assert.deepEqual(
      reported.map((f) => f.where),
      [where],
      name,
    );
    for (const again of Object.values(accesses)) again(env);
    assert.equal(reported.length, 1, name);
    assert.equal(env.errors[0], reported[0], name);
  }
});

test("env.errors is complete when read first: files, then AssetBundle objects", () => {
  const env = load(
    [
      { name: "game.data", data: webData("level.assets", unreadable) },
      ...inputs,
      { name: "bad.assets", data: corrupt },
      { name: "cut.bundle", data: (good.data as Uint8Array).subarray(0, 64) },
    ],
    { onError: "skip" },
  );
  assert.deepEqual(
    env.errors.map((f) => f.where),
    [
      { file: "cut.bundle" },
      { file: "bad.assets" },
      { file: "level.assets", container: "game.data", pathId: 1n },
      where,
    ],
  );
  assert.match(env.errors[2]!.error.message, /^game\.data: level\.assets: AssetBundle 1: /);
  const { errors } = env;
  assert.ok(env.get(PATH));
  assert.equal(env.errors, errors);
  assert.equal(errors.length, 4);
});

test("what the callback throws comes out of the access, and the next one reports again", () => {
  const stop = new Error("stop");
  const seen: (string | undefined)[] = [];
  let failing = true;
  const env = load(
    [
      { name: "a.assets", data: unreadable },
      { name: "bad.assets", data: corrupt },
      good,
      { name: "b.assets", data: unreadable },
    ],
    {
      onError: ({ where: { file } }) => {
        seen.push(file);
        if (failing && file === "b.assets") throw stop;
      },
    },
  );
  assert.throws(
    () => env.get(PATH),
    (error) => error === stop,
  );
  assert.throws(
    () => env.errors,
    (error) => error === stop,
  );
  assert.equal(stop.message, "stop");
  failing = false;
  assert.ok(env.get(PATH));
  // The files are parsed already, so only the AssetBundle objects are reported again.
  assert.deepEqual(seen, [
    "bad.assets",
    "a.assets",
    "b.assets",
    "a.assets",
    "b.assets",
    "a.assets",
    "b.assets",
  ]);
  assert.deepEqual(
    env.errors.map((f) => f.where.file),
    ["bad.assets", "a.assets", "b.assets"],
  );
});
