import assert from "node:assert/strict";
import { test } from "node:test";
import { TextureFormat } from "unity-asset-reader";
import { decodeTexture2D } from "unity-asset-reader-texture";
import { syntheticBytes } from "../../../fixtures/helpers.js";
import { encodeTexture } from "../src/index.js";
import { decode, fixtureTextures, picture } from "./pictures.js";

/** What a channel of a format decodes to: its byte rounded to these bits, or a constant. */
type Channel = 8 | 6 | 5 | 4 | "0" | "255";

const FORMATS: Record<string, readonly [Channel, Channel, Channel, Channel]> = {
  Alpha8: ["255", "255", "255", 8],
  R8: [8, "0", "0", "255"],
  RG16: [8, 8, "0", "255"],
  RGB24: [8, 8, 8, "255"],
  BGR24: [8, 8, 8, "255"],
  RGBA32: [8, 8, 8, 8],
  ARGB32: [8, 8, 8, 8],
  BGRA32: [8, 8, 8, 8],
  RGB565: [5, 6, 5, "255"],
  ARGB4444: [4, 4, 4, 4],
  RGBA4444: [4, 4, 4, 4],
};

/** The bytes nearest to `byte` that `bits` bits can hold, widened by repeating them: two on a tie. */
function nearest(byte: number, channel: Channel): number[] {
  if (typeof channel === "string") return [Number(channel)];
  const levels = Array.from({ length: 2 ** channel }, (_, n) =>
    channel === 8 ? n : (n << (8 - channel)) | (n >> (2 * channel - 8)),
  );
  const distance = Math.min(...levels.map((level) => Math.abs(level - byte)));
  return levels.filter((level) => Math.abs(level - byte) === distance);
}

for (const [name, channels] of Object.entries(FORMATS)) {
  const format = TextureFormat[name as keyof typeof TextureFormat];

  test(`${name}: every byte value comes back rounded to the format's bits, right way up`, async () => {
    // 5 x 77 pixels: odd sizes, and more than 256 pixels so each channel takes every value.
    const source = picture(5, 77, (x, y) => {
      const i = y * 5 + x;
      return [i & 255, (i * 3 + 1) & 255, (i * 5 + 2) & 255, (i * 7 + 3) & 255];
    });
    const before = source.data.slice();
    const bytes = await encodeTexture(source, format);
    assert.deepEqual(source.data, before, "the source changed");

    const decoded = await decode(bytes, 5, 77, format);
    for (const [i, byte] of source.data.entries()) {
      const expected = nearest(byte, channels[i % 4]!);
      const got = decoded.data[i]!;
      assert.ok(expected.includes(got), `byte ${i}: ${byte} -> ${got}, expected ${expected}`);
    }
  });
}

test("the image data of Unity's own plain textures comes back byte for byte", async () => {
  const names: string[] = [];
  for (const texture of fixtureTextures("editor/6000.3.25f1/plain/textures")) {
    if (!(texture.m_Name in FORMATS)) continue;
    const bytes = await encodeTexture(await decodeTexture2D(texture), texture.m_TextureFormat);
    assert.deepEqual(bytes, texture.imageData.slice(0, bytes.length), texture.m_Name);
    names.push(texture.m_Name);
  }
  assert.deepEqual(names.sort(), [
    "ARGB32",
    "ARGB4444",
    "Alpha8",
    "BGRA32",
    "RGB24",
    "RGB565",
    "RGBA32",
    "RGBA4444",
  ]);
});

test("YUY2: pixel pairs of one colour come back within 2 of the source, and opaque", async () => {
  const colours = syntheticBytes("encode YUY2", 3 * 16 * 32);
  const source = picture(32, 32, (x, y) => {
    const i = (y * 16 + (x >> 1)) * 3;
    return [colours[i]!, colours[i + 1]!, colours[i + 2]!, 255];
  });
  const { YUY2 } = TextureFormat;
  const decoded = await decode(await encodeTexture(source, YUY2), 32, 32, YUY2);
  const worst = decoded.data.reduce((w, v, i) => Math.max(w, Math.abs(v - source.data[i]!)), 0);
  assert.ok(worst <= 2, `a channel is off by ${worst}`);
});

test("YUY2: a pair of two colours keeps each pixel's brightness and shares the colour", async () => {
  const { YUY2 } = TextureFormat;
  const source = picture(2, 1, (x) => (x === 0 ? [200, 40, 40, 255] : [40, 40, 200, 255]));
  const { data } = await decode(await encodeTexture(source, YUY2), 2, 1, YUY2);
  const luma = (o: number) => 0.299 * data[o]! + 0.587 * data[o + 1]! + 0.114 * data[o + 2]!;
  assert.ok(Math.abs(luma(0) - 87.8) < 2, `left ${luma(0)}`);
  assert.ok(Math.abs(luma(4) - 58.2) < 2, `right ${luma(4)}`);
  assert.ok(Math.abs(data[0]! - data[2]! - (data[4]! - data[6]!)) <= 1, "R - B differs");
});

test("ImageData's Uint8ClampedArray works", async () => {
  const data = new Uint8ClampedArray([1, 2, 3, 4, 5, 6, 7, 8]);
  const bytes = await encodeTexture({ data, width: 1, height: 2 }, TextureFormat.ARGB32);
  assert.deepEqual(bytes, new Uint8Array([8, 5, 6, 7, 4, 1, 2, 3]));
});
