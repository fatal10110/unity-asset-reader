// What an env keeps for its assets (#395): `Asset` objects built only when
// asked for, and `asset.release()`.

import assert from "node:assert/strict";
import { test } from "node:test";

import { loadFixture } from "../../../fixtures/helpers.js";
import { load, type Env } from "../src/env.js";
import { UnsupportedError } from "../src/errors.js";
import { ClassID } from "../src/serialized/ClassID.js";

const SPRITES = "editor/6000.3.25f1/sprite/sprites";

/**
 * The class ids of the objects an `Asset` is built for, as they are built:
 * building one reads the object's `byteSize`, and so does nothing else here.
 */
function watchBuilds(env: Env): number[] {
  const built: number[] = [];
  for (const object of env.objects) {
    const { byteSize } = object;
    Object.defineProperty(object, "byteSize", {
      get: () => {
        built.push(object.type);
        return byteSize;
      },
    });
  }
  return built;
}

/** The path of the first asset an `AssetBundle` lists. */
function listedPath(env: Env): string {
  const listed = [...env.assets()].find((asset) => asset.path !== undefined);
  assert.ok(listed);
  return listed.path!;
}

test("assets(...types) builds only the assets of those types, once", () => {
  const env = load(loadFixture(SPRITES));
  const built = watchBuilds(env);
  const textures = [...env.assets("Texture2D")];
  assert.ok(textures.length > 0 && textures.length < env.objects.length);
  assert.deepStrictEqual(
    built,
    textures.map(() => ClassID.Texture2D),
  );

  const again = [...env.assets("Texture2D")];
  again.forEach((asset, i) => assert.equal(asset, textures[i]));
  assert.equal(built.length, textures.length);

  const all = [...env.assets()];
  assert.equal(built.length, env.objects.length);
  assert.deepStrictEqual(
    all.map((asset) => asset.reader),
    env.objects,
  );
  for (const texture of textures) assert.ok(all.includes(texture));
});

test("env.get() and asset.path build only the AssetBundles and the asset asked for", () => {
  const path = listedPath(load(loadFixture(SPRITES)));

  const env = load(loadFixture(SPRITES));
  const built = watchBuilds(env);
  const bundles = env.objects.filter((object) => object.type === ClassID.AssetBundle);
  assert.ok(bundles.length > 0);
  const found = env.get(path)!;
  assert.equal(built.length, bundles.length + 1);
  assert.equal(found.path, path);
  assert.equal(built.length, bundles.length + 1);
  assert.equal(
    [...env.assets()].find((asset) => asset.reader === found.reader),
    found,
  );
});

test("release() drops data: the next access reads an equal new object", () => {
  const env = load(loadFixture("editor/6000.3.25f1/lz4/main"));
  for (const asset of env.assets()) {
    const what = `${asset.typeName} ${asset.pathId}`;
    asset.release(); // Nothing kept yet.
    const { name, path } = asset;
    const first = asset.data;
    assert.equal(asset.data, first, `${what}: kept without a release`);
    asset.release();
    const second = asset.data;
    assert.notEqual(second, first, `${what}: read again`);
    assert.deepStrictEqual(second, first, what);
    assert.equal(asset.data, second, `${what}: kept again`);
    assert.equal(asset.name, name);
    assert.equal(asset.path, path);
  }
});

test("release() of an AssetBundle keeps the container paths", () => {
  const env = load(loadFixture(SPRITES));
  const path = listedPath(env);
  const found = env.get(path)!;
  for (const bundle of env.assets("AssetBundle")) bundle.release();
  assert.equal(found.path, path);
  assert.equal(env.get(path), found);
});

test("release() after a failed read: data is read, and refused, again", () => {
  const env = load(loadFixture("editor/6000.3.25f1/lz4-notypetree/lz4-notypetree"));
  const manifest = [...env.assets()].find((a) => a.classId === ClassID.AssetBundleManifest)!;
  assert.throws(() => manifest.data, UnsupportedError);
  manifest.release();
  assert.throws(() => manifest.data, UnsupportedError);
});
