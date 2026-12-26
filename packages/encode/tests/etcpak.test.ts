import assert from "node:assert/strict";
import { before, test } from "node:test";
import { TextureFormat } from "unity-asset-reader";
import { initTexture, type RgbaImage } from "unity-asset-reader-texture";
import { encodeTexture } from "../src/index.js";
import {
  decode,
  fixturePicture,
  GRADIENT,
  isOpaque,
  picture,
  psnr,
  skip,
  spriteAtlas,
} from "./pictures.js";

const FORMATS = ["ETC_RGB4", "ETC2_RGB", "ETC2_RGBA8", "DXT1", "DXT5", "BC7"] as const;
type Format = (typeof FORMATS)[number];
type Limits = Record<Format, [rgb: number, alpha?: number]>;
/** The formats with alpha, which are also those of 16 bytes per block. */
const WITH_ALPHA = new Set<Format>(["ETC2_RGBA8", "DXT5", "BC7"]);

before(async () => {
  if (!skip) await initTexture();
});

/** Encode and decode again. */
async function roundTrip(image: RgbaImage, name: Format): Promise<RgbaImage> {
  const format = TextureFormat[name];
  return decode(await encodeTexture(image, format), image.width, image.height, format);
}

/**
 * Lower limits in dB, a little under what this package measured (#543, #544): the RGB channels, and
 * the alpha of the formats that keep it. The two fixture pictures are stored uncompressed in their
 * bundle.
 */
const PICTURES: [string, () => RgbaImage | Promise<RgbaImage>, Limits][] = [
  [
    "gradient",
    () => GRADIENT,
    {
      ETC_RGB4: [36.5],
      ETC2_RGB: [42.1],
      ETC2_RGBA8: [42.1, 54.4],
      DXT1: [34.3],
      DXT5: [34.3, 49.3],
      BC7: [40.2, 44.6],
    },
  ],
  [
    "opaque gradient",
    () => picture(64, 64, (x, y) => [x * 4, y * 4, 255 - x * 4, 255]),
    {
      ETC_RGB4: [36.5],
      ETC2_RGB: [42.1],
      ETC2_RGBA8: [42.1, Infinity],
      DXT1: [34.3],
      DXT5: [34.3, Infinity],
      BC7: [40.9, 63.7],
    },
  ],
  [
    "sprite atlas",
    spriteAtlas,
    {
      ETC_RGB4: [27.4],
      ETC2_RGB: [29.0],
      ETC2_RGBA8: [29.0, 49.8],
      DXT1: [27.2],
      DXT5: [27.2, Infinity],
      BC7: [41.0, 47.5],
    },
  ],
  [
    "sprite sheet",
    () => fixturePicture("editor/2019.4.41f2/legacy-probe/sprites", "sheet"),
    {
      ETC_RGB4: [27.5],
      ETC2_RGB: [28.0],
      ETC2_RGBA8: [28.0, 50.5],
      DXT1: [32.1],
      DXT5: [32.1, Infinity],
      BC7: [41.1, 54.4],
    },
  ],
];

for (const [name, load, limits] of PICTURES) {
  test(`PSNR: ${name}`, { skip }, async () => {
    const source = await load();
    for (const format of FORMATS) {
      const [rgbLimit, alphaLimit] = limits[format];
      const decoded = await roundTrip(source, format);
      const rgb = psnr(source, decoded, [0, 1, 2]);
      assert.ok(rgb >= rgbLimit, `${format}: ${rgb.toFixed(2)} dB, expected ${rgbLimit}`);
      if (alphaLimit === undefined) {
        assert.ok(isOpaque(decoded), `${format} is not opaque`);
      } else {
        const alpha = psnr(source, decoded, [3]);
        assert.ok(alpha >= alphaLimit, `${format} alpha: ${alpha.toFixed(2)} dB`);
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
  for (const format of FORMATS) {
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
  for (const name of FORMATS) {
    const format = TextureFormat[name];
    const bytes = await encodeTexture(source, format);
    assert.equal(bytes.length, WITH_ALPHA.has(name) ? 64 : 32, name);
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
  for (const name of FORMATS) {
    const { data } = await roundTrip(source, name);
    for (const [c, v] of [200, 100, 50, WITH_ALPHA.has(name) ? 128 : 255].entries()) {
      assert.ok(Math.abs(data[c]! - v) <= 8, `${name}: ${data}`);
    }
  }
});
