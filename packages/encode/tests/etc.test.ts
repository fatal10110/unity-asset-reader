import assert from "node:assert/strict";
import { before, test } from "node:test";
import { TextureFormat } from "unity-asset-reader";
import { initTexture, type RgbaImage } from "unity-asset-reader-texture";
import { encodeTexture } from "../src/index.js";
import { decode, fixturePicture, picture, skip } from "./pictures.js";

const ETC = ["ETC_RGB4", "ETC2_RGB", "ETC2_RGBA8"] as const;

before(async () => {
  if (!skip) await initTexture();
});

/** Encode and decode again. */
async function roundTrip(image: RgbaImage, name: (typeof ETC)[number]): Promise<RgbaImage> {
  const format = TextureFormat[name];
  return decode(await encodeTexture(image, format), image.width, image.height, format);
}

/** Peak signal-to-noise ratio of these channels, in dB: higher is closer to the source. */
function psnr(source: RgbaImage, decoded: RgbaImage, channels: number[]): number {
  let sum = 0;
  for (let i = 0; i < source.data.length; i += 4) {
    for (const c of channels) sum += (source.data[i + c]! - decoded.data[i + c]!) ** 2;
  }
  return 10 * Math.log10((255 ** 2 * (source.data.length / 4) * channels.length) / sum);
}

/** Four corners of different colours, and alpha rising from the top row down. */
const gradient = () => picture(64, 64, (x, y) => [x * 4, y * 4, 255 - x * 4, 255 - y * 2]);

/**
 * Lower limits in dB, a little under what this package measured (#543): the RGB channels of each
 * format, and the alpha of ETC2_RGBA8. All pictures are stored uncompressed in their bundle.
 */
const PICTURES: [string, () => RgbaImage | Promise<RgbaImage>, number, number, number, number][] = [
  ["gradient", gradient, 36.5, 42.1, 42.1, 54.4],
  [
    "sprite atlas",
    () =>
      fixturePicture(
        "editor/6000.3.25f1/sprite/sprites",
        "sactx-0-128x128-Uncompressed-packed-4ecdcd87",
      ),
    27.4,
    29.0,
    29.0,
    49.8,
  ],
  [
    "sprite sheet",
    () => fixturePicture("editor/2019.4.41f2/legacy-probe/sprites", "sheet"),
    27.5,
    28.0,
    28.0,
    50.5,
  ],
];

for (const [name, load, etc1, etc2, etc2a, alpha] of PICTURES) {
  test(`PSNR: ${name}`, { skip }, async () => {
    const source = await load();
    for (const [format, limit] of [
      ["ETC_RGB4", etc1],
      ["ETC2_RGB", etc2],
      ["ETC2_RGBA8", etc2a],
    ] as const) {
      const decoded = await roundTrip(source, format);
      const rgb = psnr(source, decoded, [0, 1, 2]);
      assert.ok(rgb >= limit, `${format}: ${rgb.toFixed(2)} dB, expected ${limit}`);
      if (format === "ETC2_RGBA8") {
        const a = psnr(source, decoded, [3]);
        assert.ok(a >= alpha, `${format} alpha: ${a.toFixed(2)} dB, expected ${alpha}`);
      } else {
        assert.ok(
          decoded.data.every((v, i) => i % 4 !== 3 || v === 255),
          `${format} is not opaque`,
        );
      }
    }
  });
}

/** Every pixel of the block at `x`, `y` is within 8 of `colour`. */
function assertBlock(image: RgbaImage, x: number, y: number, colour: number[], what: string): void {
  for (let dy = 0; dy < 4; dy++) {
    for (let dx = 0; dx < 4; dx++) {
      const o = ((y + dy) * image.width + x + dx) * 4;
      const got = [...image.data.subarray(o, o + 3)];
      assert.ok(
        got.every((v, c) => Math.abs(v - colour[c]!) <= 8),
        `${what}: ${got} at ${x + dx}, ${y + dy}, expected ${colour}`,
      );
    }
  }
}

const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];
const BLUE = [0, 0, 255, 255];
const WHITE = [255, 255, 255, 255];

test("a picture with four different corners comes back the right way up", { skip }, async () => {
  const source = picture(12, 8, (x, y) => (y < 4 ? (x < 6 ? RED : GREEN) : x < 6 ? BLUE : WHITE));
  for (const format of ETC) {
    const decoded = await roundTrip(source, format);
    assertBlock(decoded, 0, 0, RED, `${format} top left`);
    assertBlock(decoded, 8, 0, GREEN, `${format} top right`);
    assertBlock(decoded, 0, 4, BLUE, `${format} bottom left`);
    assertBlock(decoded, 8, 4, WHITE, `${format} bottom right`);
  }
});

test("a size that is not a multiple of 4 is padded with its edge pixels", { skip }, async () => {
  // Only the last column and the top row reach the second block across and up.
  const source = picture(5, 5, (x, y) => (y === 0 ? GREEN : x === 4 ? RED : BLUE));
  for (const name of ETC) {
    const format = TextureFormat[name];
    const bytes = await encodeTexture(source, format);
    assert.equal(bytes.length, name === "ETC2_RGBA8" ? 64 : 32, name);
    // Read at the padded size, which shows the padding: it is above and right of the picture.
    const padded = await decode(bytes, 8, 8, format);
    assertBlock(padded, 0, 4, BLUE, `${name} whole block`);
    assertBlock(padded, 4, 4, RED, `${name} right edge`);
    assertBlock(padded, 0, 0, GREEN, `${name} top edge`);
    assertBlock(padded, 4, 0, GREEN, `${name} corner`);
  }
});

test("a single pixel makes one block", { skip }, async () => {
  const source = picture(1, 1, () => [200, 100, 50, 128]);
  for (const name of ETC) {
    const { data } = await roundTrip(source, name);
    for (const [c, v] of [200, 100, 50, name === "ETC2_RGBA8" ? 128 : 255].entries()) {
      assert.ok(Math.abs(data[c]! - v) <= 8, `${name}: ${data}`);
    }
  }
});
