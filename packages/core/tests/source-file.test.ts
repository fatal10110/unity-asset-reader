// `sourceFileOf()` (#542): where `load()` found the file of an object, which
// `unity-asset-reader-write` puts the changed file back with.

import assert from "node:assert/strict";
import { test } from "node:test";

import { loadFixture } from "../../../fixtures/helpers.js";
import { load, sourceFileOf } from "../src/env.js";

const BUNDLE = "editor/6000.3.25f1/lz4/texture";

/** A `UnityWebData1.0` container with one file. */
function webData(path: string, data: Uint8Array): Uint8Array {
  const head = Buffer.alloc(32 + path.length);
  head.write("UnityWebData1.0\0", "latin1");
  head.writeInt32LE(head.length, 16);
  head.writeInt32LE(head.length, 20);
  head.writeInt32LE(data.length, 24);
  head.writeInt32LE(path.length, 28);
  head.write(path, 32, "latin1");
  return new Uint8Array(Buffer.concat([head, data]));
}

test("sourceFileOf() leads from an object through its containers to the input", () => {
  const data = webData("data.unity3d", loadFixture(BUNDLE));
  const env = load([
    { name: "note", data: new Uint8Array(3) },
    { name: "web.data", data },
  ]);
  const { at, data: file } = sourceFileOf(env, env.objects[0]!)!;
  const bundle = at.container!;
  assert.equal(bundle.name, "data.unity3d");
  assert.equal(bundle.header!.unityRevision, "6000.3.25f1");
  assert.deepEqual(
    bundle.files.map(({ path }) => path),
    env.files.slice(1).map(({ path }) => path),
  );
  assert.equal(at.name, bundle.files[at.index]!.path);
  assert.equal(file, bundle.files[at.index]!.data);

  const web = bundle.container!;
  assert.deepEqual([web.name, web.index, web.header], ["web.data", 1, undefined]);
  assert.equal(web.files[bundle.index]!.path, "data.unity3d");
  assert.equal(web.container, undefined);

  // One place per file, so it can be a key.
  for (const object of env.objects) assert.equal(sourceFileOf(env, object)!.at, at);
});

test("sourceFileOf() of a loose file, and of an object the env did not load", () => {
  const { data } = load(loadFixture(BUNDLE)).files[0]!;
  const env = load({ name: "level0", data });
  assert.deepEqual(sourceFileOf(env, env.objects[0]!)!.at, {
    name: "level0",
    index: 0,
    container: undefined,
  });
  assert.equal(sourceFileOf(load(data), env.objects[0]!), undefined);
});
