// The plain formats decode without the WASM decoder (#389). Its own file, so
// its own process: nothing here calls initTexture() or decodes a block format,
// so these tests run without a built WASM too.

import assert from "node:assert/strict";
import { test } from "node:test";
import { load, TextureFormat, UnsupportedError } from "unity-asset-reader";
import type { Asset, Env, Texture2DData } from "unity-asset-reader";
import { golden, loadFixture, reverseRows, sha256 } from "../../../fixtures/helpers.js";
import { decodeTexture2D } from "../src/decode.js";
import { decodeImage, images } from "../src/image.js";
import { decodeSprite } from "../src/sprite.js";

const PLAIN = "editor/6000.3.25f1/plain/textures";
const SPRITES = "editor/6000.3.25f1/sprite/sprites"; // RGBA32 atlases

const loadEnv = (name: string): Env => load([{ name, data: loadFixture(name) }]);

/** The UnityPy RGBA hash of a texture or sprite, rows as stored, when it agrees with AssetStudio. */
function goldenRgba(fixture: string, asset: Asset): string | undefined {
  const file = golden(fixture).serialized![asset.file]!;
  const id = String(asset.pathId);
  if (asset.type === "Sprite") return file.sprites![id]!.rgbaSha256;
  const texture = file.textures![id]!;
  // Where UnityPy and AssetStudio differ, decode.test.ts checks AssetStudio's.
  return texture.oracleNote ? undefined : texture.rgbaSha256;
}

/** The WASM is still not loaded: a block format is refused for it. */
async function assertNotLoaded(): Promise<void> {
  const dxt1 = { m_Width: 4, m_Height: 4, m_TextureFormat: TextureFormat.DXT1 };
  await assert.rejects(decodeTexture2D({ ...dxt1, imageData: new Uint8Array(8) }), {
    message: /not initialized/,
  });
}

test("decodeImage of every plain-format texture works with no initTexture() call", async () => {
  const assets = [...loadEnv(PLAIN).assets("Texture2D")];
  let compared = 0;
  for (const asset of assets) {
    const { rgba, width, compression } = await decodeImage(asset);
    assert.equal(compression, "none", asset.name);
    const want = goldenRgba(PLAIN, asset);
    if (want !== undefined) {
      assert.equal(sha256(reverseRows(rgba, width)), want, asset.name);
      compared++;
    }
    const low = await decodeTexture2D(asset.reader.read<Texture2DData>());
    assert.deepStrictEqual(low.data, rgba, asset.name);
  }
  assert.ok(compared >= 4, `${compared} compared`);
  await assertNotLoaded();
});

test("images() and decodeSprite of sprites in RGBA32 atlases need no WASM", async () => {
  const env = loadEnv(SPRITES);
  const assets = new Map([...env.assets("Texture2D", "Sprite")].map((a) => [a.pathId, a]));
  let count = 0;
  for await (const image of images(env)) {
    const asset = assets.get(image.pathId)!;
    assert.equal(sha256(reverseRows(image.rgba, image.width)), goldenRgba(SPRITES, asset));
    if (asset.type === "Sprite") {
      assert.deepStrictEqual((await decodeSprite(asset.reader, env)).data, image.rgba);
    }
    count++;
  }
  assert.equal(count, assets.size);
  await assertNotLoaded();
});

test("a 0x0 plain texture is empty, and a format with no decoder is still refused", async () => {
  const texture = { m_Width: 0, m_Height: 0, imageData: new Uint8Array(0) };
  const empty = await decodeTexture2D({ ...texture, m_TextureFormat: TextureFormat.Alpha8 });
  assert.deepStrictEqual(empty, { data: new Uint8Array(0), width: 0, height: 0 });
  await assert.rejects(
    decodeTexture2D({ ...texture, m_TextureFormat: TextureFormat.ARGBFloat }),
    (e: unknown) => e instanceof UnsupportedError && e.kind === "texture format",
  );
  await assertNotLoaded();
});
