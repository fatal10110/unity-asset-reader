// Which WASM file each format loads. In a file of its own: an encoder stays loaded for the rest of
// the process.
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { TextureFormat } from "unity-asset-reader";
import { encodeTexture, initEncoder } from "../src/index.js";
import { skip } from "./pictures.js";

test("ETC and BC formats do not load the ASTC file, and ASTC loads only its own", {
  skip,
}, async (t) => {
  const size = (file: string) =>
    statSync(fileURLToPath(new URL(`../wasm/${file}`, import.meta.url))).size;
  // The glue hands the bytes of its .wasm file to this function, whatever way it read them.
  const instantiate = t.mock.method(WebAssembly, "instantiate");
  const loaded = () => instantiate.mock.calls.map(({ arguments: [wasm] }) => wasm.byteLength);

  const image = { data: new Uint8Array(64), width: 4, height: 4 };
  await initEncoder();
  const { ETC_RGB4, ETC2_RGB, ETC2_RGBA8, DXT1, DXT5, BC7, RGBA32 } = TextureFormat;
  for (const format of [RGBA32, ETC_RGB4, ETC2_RGB, ETC2_RGBA8, DXT1, DXT5, BC7]) {
    await encodeTexture(image, format);
  }
  assert.deepEqual(loaded(), [size("etcpak.wasm")]);

  await encodeTexture(image, TextureFormat.ASTC_RGB_4x4);
  await encodeTexture(image, TextureFormat.ASTC_RGBA_12x12);
  assert.deepEqual(loaded(), [size("etcpak.wasm"), size("astcenc.wasm")]);
});
