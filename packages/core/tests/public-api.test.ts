// What a caller may change without changing later results (#392): `env.objects`
// is the caller's own array, `asset.name` leaves the reader where it was, and
// `asset.release()` gives `asset.data` afresh.

import assert from "node:assert/strict";
import { test } from "node:test";

import { fixtureNames, golden, loadFixture } from "../../../fixtures/helpers.js";
import {
  ClassID,
  CorruptError,
  ResourceNotFoundError,
  load,
  resolveOrThrow,
} from "../src/index.js";

const SPRITES = "editor/6000.3.25f1/sprite/sprites";
/** Its AssetBundle declares dependencies. */
const DEPENDENT = "editor/2019.4.41f2/lz4/main";

test("reordering or emptying env.objects changes nothing the env gives", () => {
  const untouched = load(loadFixture(SPRITES));
  const expected = [...untouched.assets()].map(({ pathId, path }) => ({ pathId, path }));
  assert.ok(expected.length > 1);
  const listed = expected.find(({ path }) => path !== undefined)!;

  const mutations: ((objects: unknown[]) => void)[] = [
    (objects) => objects.reverse(),
    (objects) => objects.splice(0),
  ];
  for (const mutate of mutations) {
    const env = load(loadFixture(SPRITES));
    mutate(env.objects);
    const assets = [...env.assets()];
    assert.deepStrictEqual(
      assets.map(({ pathId, path }) => ({ pathId, path })),
      expected,
    );
    assert.equal(env.get(listed.path!)?.pathId, untouched.get(listed.path!)!.pathId);
    const { reader, pathId } = assets[0]!;
    const found = env.resolve({ m_FileID: 0, m_PathID: pathId }, reader);
    assert.ok(found.status === "found" && found.object === reader);
  }
});

test("emptying env.objects keeps the dependencies resolveOrThrow names", () => {
  const env = load(loadFixture(DEPENDENT));
  const from = env.objects[0]!;
  env.objects.length = 0;
  assert.throws(
    () => resolveOrThrow(env, { m_FileID: 1, m_PathID: 1n }, from, "the pointer"),
    (error: unknown) =>
      error instanceof ResourceNotFoundError &&
      /\(this bundle declares dependencies: .+\)$/.test(error.message),
  );
});

test("reading asset.name leaves the reader's position where it was", () => {
  const seen = new Set<number>();
  for (const fixture of fixtureNames()) {
    if (golden(fixture).serialized === undefined) continue;
    for (const asset of load({ name: fixture, data: loadFixture(fixture) }).assets()) {
      if (asset.byteSize < 4) continue;
      asset.reader.position = 4;
      void asset.name;
      assert.equal(asset.reader.position, 4, `${fixture}: ${asset.typeName} ${asset.pathId}`);
      seen.add(asset.classId);
    }
  }
  // The classes named in a way of their own, and one named through NamedObject.
  for (const id of [ClassID.Shader, ClassID.MonoBehaviour, ClassID.GameObject, ClassID.TextAsset]) {
    assert.ok(seen.has(id), `no object of class ${id}`);
  }
});

test("a name that cannot be read leaves the reader's position where it was", () => {
  const [asset] = load(loadFixture(SPRITES)).assets("Texture2D");
  const { reader } = asset!;
  reader.position = 0;
  reader.readBytes(4).fill(0x7f); // m_Name's length, in a view into the file
  reader.position = 8; // the failed read stops at 4
  assert.throws(() => asset!.name, CorruptError);
  assert.equal(reader.position, 8);
});

test("a change to asset.data is gone after asset.release()", () => {
  const [asset] = load(loadFixture(SPRITES)).assets("Texture2D");
  const { width } = asset!.data;
  asset!.data.width = width + 1;
  assert.equal(asset!.data.width, width + 1);
  asset!.release();
  assert.equal(asset!.data.width, width);
});
