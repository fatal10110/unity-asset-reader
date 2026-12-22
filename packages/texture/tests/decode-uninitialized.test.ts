import assert from "node:assert/strict";
import { test } from "node:test";
import { ClassID, load, TextureFormat } from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { decodeTexture2D } from "../src/decode.js";
import { decodeSprite } from "../src/sprite.js";

// The formats the WASM decodes. Its own file, so its own process: nothing here
// has called initTexture(). The plain formats: plain-no-wasm.test.ts.

const TEXTURES = [
  ["DXT1", TextureFormat.DXT1, 4, new Uint8Array(8)],
  ["DXT1Crunched", TextureFormat.DXT1Crunched, 4, new Uint8Array(8)],
  // A 0x0 texture (#139) decodes nothing, but the rule goes by the format only.
  ["DXT1 0x0", TextureFormat.DXT1, 0, new Uint8Array(0)],
] as const;

for (const [name, format, size, imageData] of TEXTURES) {
  test(`decodeTexture2D before initTexture() says to call initTexture (${name})`, async () => {
    await assert.rejects(
      decodeTexture2D({ m_Width: size, m_Height: size, m_TextureFormat: format, imageData }),
      (error: Error) => {
        assert.match(error.message, /not initialized/);
        assert.match(error.message, /call `await initTexture\(\)`/);
        return true;
      },
    );
  });
}

test("decodeSprite before initTexture() says to call initTexture", async () => {
  const name = "editor/2019.4.41f2/split-alpha/sprites"; // ETC1 atlases
  const env = load([{ name, data: loadFixture(name) }]);
  const sprite = env.objects.find((o) => o.type === ClassID.Sprite)!;
  await assert.rejects(decodeSprite(sprite, env), /not initialized/);
});
