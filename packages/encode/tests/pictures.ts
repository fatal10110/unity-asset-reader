import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ClassID, load, type Texture2DData } from "unity-asset-reader";
import { decodeTexture2D, type RgbaImage } from "unity-asset-reader-texture";
import { loadFixture } from "../../../fixtures/helpers.js";

/** The WASM the ETC tests need, both built with Docker: this package's and the decoder's. */
const missing = ["encode/wasm/etcpak.wasm", "decoder/wasm/texture2ddecoder.wasm"].filter(
  (wasm) => !existsSync(fileURLToPath(new URL(`../../${wasm}`, import.meta.url))),
);

/** The `skip` option of a test that needs the WASM. With REQUIRE_WASM=1 (CI) nothing skips. */
export const skip =
  missing.length > 0 && `packages/${missing.join(" and ")} not built (npm run build:wasm)`;
if (skip && process.env.REQUIRE_WASM === "1") throw new Error(`REQUIRE_WASM=1 but ${skip}`);

/** Decode what `encodeTexture` wrote, as `width` x `height` pixels, with the texture package. */
export function decode(
  imageData: Uint8Array,
  width: number,
  height: number,
  format: number,
): Promise<RgbaImage> {
  // Only the fields decoding reads; the cast stands for the rest.
  const texture = { m_Width: width, m_Height: height, m_TextureFormat: format, imageData };
  return decodeTexture2D(texture as Texture2DData);
}

/** Every Texture2D of a fixture bundle. */
export function fixtureTextures(fixture: string): Texture2DData[] {
  const env = load([{ name: fixture, data: loadFixture(fixture) }]);
  return env.objects
    .filter((obj) => obj.type === ClassID.Texture2D)
    .map((obj) => obj.read<Texture2DData>());
}

/** The pixels of one Texture2D of a fixture bundle, by its name. */
export function fixturePicture(fixture: string, name: string): Promise<RgbaImage> {
  const texture = fixtureTextures(fixture).find((t) => t.m_Name === name);
  assert.ok(texture, `${fixture} has no texture ${name}`);
  return decodeTexture2D(texture);
}

/** A picture from a function of its pixels, `y` counted from the top. */
export function picture(
  width: number,
  height: number,
  pixel: (x: number, y: number) => readonly number[],
): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
  }
  return { data, width, height };
}
