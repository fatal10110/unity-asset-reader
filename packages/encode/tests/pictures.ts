import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ClassID, load, type Texture2DData } from "unity-asset-reader";
import { decodeTexture2D, type RgbaImage } from "unity-asset-reader-texture";
import { loadFixture } from "../../../fixtures/helpers.js";

/** The WASM the block format tests need, built with Docker: this package's two and the decoder's. */
const missing = [
  "encode/wasm/etcpak.wasm",
  "encode/wasm/astcenc.wasm",
  "decoder/wasm/texture2ddecoder.wasm",
].filter((wasm) => !existsSync(fileURLToPath(new URL(`../../${wasm}`, import.meta.url))));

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

/** Four corners of different colours, and alpha rising from the top row down. */
export const GRADIENT = picture(64, 64, (x, y) => [x * 4, y * 4, 255 - x * 4, 255 - y * 2]);

/** A 128 x 128 atlas with transparent pixels, stored uncompressed in its bundle. */
export function spriteAtlas(): Promise<RgbaImage> {
  return fixturePicture(
    "editor/6000.3.25f1/sprite/sprites",
    "sactx-0-128x128-Uncompressed-packed-4ecdcd87",
  );
}

/** Peak signal-to-noise ratio of these channels, in dB: higher is closer to the source. */
export function psnr(source: RgbaImage, decoded: RgbaImage, channels: number[]): number {
  let sum = 0;
  for (let i = 0; i < source.data.length; i += 4) {
    for (const c of channels) sum += (source.data[i + c]! - decoded.data[i + c]!) ** 2;
  }
  return 10 * Math.log10((255 ** 2 * (source.data.length / 4) * channels.length) / sum);
}

/** Whether every pixel's alpha is 255. */
export function isOpaque({ data }: RgbaImage): boolean {
  return data.every((v, i) => i % 4 !== 3 || v === 255);
}
