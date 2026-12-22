// The textures images() keeps while it runs (#389): each atlas decoded once,
// its pixels never shared with the caller, and a bound on what is kept.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { load, type ObjectReader, type Texture2DData } from "unity-asset-reader";
import { golden, loadFixture, reverseRows, sha256 } from "../../../fixtures/helpers.js";
import type { RgbaImage } from "../src/convert.js";
import { images } from "../src/image.js";
import { locateSprite } from "../src/sprite.js";
import { TextureCache } from "../src/texture-cache.js";

// As in decode.test.ts (#119).
const WASM = "decoder/wasm/texture2ddecoder.wasm";
const skip = existsSync(fileURLToPath(new URL(`../../${WASM}`, import.meta.url)))
  ? false
  : `packages/${WASM} not built (npm run build:wasm)`;
if (skip && process.env.REQUIRE_WASM === "1") {
  throw new Error(`REQUIRE_WASM=1 but ${skip}; the decode tests must not skip here`);
}

for (const [fixture, skipped] of [
  ["editor/6000.3.25f1/sprite/sprites", false], // RGBA32: no WASM
  ["editor/2019.4.41f2/split-alpha/sprites", skip], // ETC1, with alpha textures
] as const) {
  test(`${fixture}: images() decodes each atlas once`, { skip: skipped }, async () => {
    const env = load([{ name: fixture, data: loadFixture(fixture) }]);
    const assets = new Map([...env.assets("Texture2D", "Sprite")].map((a) => [a.pathId, a]));
    const decoded = new Set<ObjectReader>();
    let reused = 0;
    for await (const image of images(env)) {
      const asset = assets.get(image.pathId)!;
      const file = golden(fixture).serialized![asset.file]!;
      const id = String(asset.pathId);
      const want = asset.type === "Sprite" ? file.sprites![id]! : file.textures![id]!;
      assert.equal(sha256(reverseRows(image.rgba, image.width)), want.rgbaSha256, asset.name);
      // The pixels are the caller's: what it does to them reaches no later image.
      image.rgba.fill(0);
      const { texture, alphaTexture } =
        asset.type === "Sprite"
          ? locateSprite(asset.reader, env)
          : { texture: asset.reader, alphaTexture: undefined };
      for (const used of [texture, alphaTexture]) {
        if (!used) continue;
        if (decoded.has(used)) reused++;
        // Zeroed source bytes: decoding this texture again would give other pixels.
        used.read<Texture2DData>().imageData.fill(0);
        decoded.add(used);
      }
    }
    assert.equal(decoded.size, [...env.assets("Texture2D")].length);
    assert.ok(reused > decoded.size, `${reused} reuses`);
  });
}

/** A cache of `maxBytes`, and `use`, which gets an image of `bytes` from it and logs the makes. */
function logged(maxBytes: number) {
  const cache = new TextureCache(maxBytes);
  const readers = new Map<string, ObjectReader>();
  const made: string[] = [];
  const reader = (name: string): ObjectReader => {
    // Only its identity matters to the cache.
    if (!readers.has(name)) readers.set(name, { name } as unknown as ObjectReader);
    return readers.get(name)!;
  };
  const use = (name: string, bytes: number, alpha?: string): Promise<RgbaImage> =>
    cache.get(reader(name), alpha === undefined ? undefined : reader(alpha), async () => {
      made.push(alpha === undefined ? name : `${name}+${alpha}`);
      return { data: new Uint8Array(bytes), width: bytes / 4, height: 1 };
    });
  return { use, made };
}

test("the cache drops the least recently used textures past its bound", async () => {
  const { use, made } = logged(100);
  const a = await use("a", 40);
  await use("b", 40);
  assert.strictEqual(await use("a", 40), a); // now b is the oldest
  await use("c", 40); // 120 bytes: b goes
  assert.deepEqual(made, ["a", "b", "c"]);
  await use("a", 40);
  await use("c", 40);
  assert.deepEqual(made, ["a", "b", "c"]);
  await use("b", 40); // a goes
  await use("c", 40);
  await use("a", 40);
  assert.deepEqual(made, ["a", "b", "c", "b", "a"]);
});

test("the cache keeps one texture larger than its bound, until another is used", async () => {
  const { use, made } = logged(100);
  await use("small", 40);
  await use("large", 400);
  await use("large", 400);
  assert.deepEqual(made, ["small", "large"]);
  await use("small", 40); // large goes
  await use("small", 40);
  await use("large", 400);
  assert.deepEqual(made, ["small", "large", "small", "large"]);
});

test("the cache keeps a merged texture apart from its own, per alpha texture", async () => {
  const { use, made } = logged(1000);
  const all = [["t"], ["t", "a"], ["t", "b"], ["u", "a"], ["a"]] as const;
  for (let round = 0; round < 2; round++) for (const [t, alpha] of all) await use(t, 40, alpha);
  assert.deepEqual(made, ["t", "t+a", "t+b", "u+a", "a"]);
});

test("the cache keeps nothing of a texture that fails", async () => {
  const cache = new TextureCache(100);
  const reader = {} as ObjectReader;
  const fail = () => Promise.reject(new Error("broken"));
  await assert.rejects(cache.get(reader, undefined, fail), /broken/);
  const image = { data: new Uint8Array(4), width: 1, height: 1 };
  assert.strictEqual(await cache.get(reader, undefined, async () => image), image);
});
