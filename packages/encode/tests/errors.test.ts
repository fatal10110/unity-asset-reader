import assert from "node:assert/strict";
import { test } from "node:test";
import { TextureFormat, UnsupportedError } from "unity-asset-reader";
import { encodeTexture } from "../src/index.js";

const SUPPORTED = new Set([
  "Alpha8",
  "R8",
  "RG16",
  "RGB24",
  "BGR24",
  "RGBA32",
  "ARGB32",
  "BGRA32",
  "RGB565",
  "ARGB4444",
  "RGBA4444",
  "YUY2",
  "ETC_RGB4",
  "ETC2_RGB",
  "ETC2_RGBA8",
  "DXT1",
  "DXT5",
  "BC7",
  ...["4x4", "5x5", "6x6", "8x8", "10x10", "12x12"].flatMap((size) => [
    `ASTC_RGB_${size}`,
    `ASTC_RGBA_${size}`,
  ]),
]);
const pixel = { data: new Uint8Array(4), width: 1, height: 1 };

test("every other TextureFormat, and an unknown value, throws UnsupportedError", async () => {
  const others = Object.entries(TextureFormat).filter(([name]) => !SUPPORTED.has(name));
  assert.ok(others.length > 0);
  for (const [name, format] of [...others, ["unknown", 9999] as const]) {
    await assert.rejects(encodeTexture(pixel, format), UnsupportedError, name);
  }
});

test("the ASTC formats with HDR colour throw UnsupportedError", async () => {
  const hdr = Object.entries(TextureFormat).filter(([name]) => name.startsWith("ASTC_HDR_"));
  assert.equal(hdr.length, 6);
  for (const [name, format] of hdr) {
    await assert.rejects(encodeTexture(pixel, format), UnsupportedError, name);
  }
});

test("YUY2 of odd width throws UnsupportedError: decodeTexture2D cannot read it", async () => {
  await assert.rejects(encodeTexture(pixel, TextureFormat.YUY2), UnsupportedError);
});

test("a wrong size or data length throws RangeError, before any WASM is needed", async () => {
  for (const [length, width, height] of [
    [0, 0, 0],
    [4, 1, 0],
    [4, -1, -1],
    [6, 1.5, 1],
    [3, 1, 1],
    [8, 1, 1],
    [0, 1, 1],
  ] as const) {
    for (const format of [
      TextureFormat.RGBA32,
      TextureFormat.ETC2_RGB,
      TextureFormat.ASTC_RGB_4x4,
    ]) {
      const image = { data: new Uint8Array(length), width, height };
      await assert.rejects(encodeTexture(image, format), RangeError, `${width} x ${height}`);
    }
  }
});

test("a quality that does not exist throws RangeError, before any WASM is needed", async () => {
  for (const format of [TextureFormat.RGBA32, TextureFormat.BC7, TextureFormat.ASTC_RGB_4x4]) {
    const options = { quality: "slow" as "best" };
    await assert.rejects(encodeTexture(pixel, format, options), /RangeError: quality slow/);
  }
});
