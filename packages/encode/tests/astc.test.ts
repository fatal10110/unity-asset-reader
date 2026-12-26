import assert from "node:assert/strict";
import { before, test } from "node:test";
import { TextureFormat } from "unity-asset-reader";
import { initTexture, type RgbaImage } from "unity-asset-reader-texture";
import { type EncodeOptions, encodeTexture } from "../src/index.js";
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

const SIZES = [4, 5, 6, 8, 10, 12] as const;
type Size = (typeof SIZES)[number];
type Name = `${Size}x${Size}`;
const rgbName = (size: Size) => TextureFormat[`ASTC_RGB_${size}x${size}` as `ASTC_RGB_${Name}`];
const rgbaName = (size: Size) => TextureFormat[`ASTC_RGBA_${size}x${size}` as `ASTC_RGBA_${Name}`];

before(async () => {
  if (!skip) await initTexture();
});

/** Encode and decode again. */
async function roundTrip(
  image: RgbaImage,
  size: Size,
  options?: EncodeOptions,
): Promise<RgbaImage> {
  const format = rgbaName(size);
  return decode(await encodeTexture(image, format, options), image.width, image.height, format);
}

/**
 * Lower limits in dB at the default quality, a little under what this package measured (#545): the
 * RGB channels, and alpha. The two fixture pictures are stored uncompressed in their bundle.
 */
const PICTURES: [
  string,
  () => RgbaImage | Promise<RgbaImage>,
  Record<Size, [rgb: number, alpha: number]>,
][] = [
  [
    "gradient",
    () => GRADIENT,
    {
      4: [50.4, 40.7],
      5: [50.5, 38.8],
      6: [45.6, 37.0],
      8: [42.0, 34.6],
      10: [31.6, 43.4],
      12: [30.3, 31.7],
    },
  ],
  [
    "opaque gradient",
    () => picture(64, 64, (x, y) => [x * 4, y * 4, 255 - x * 4, 255]),
    {
      4: [58.9, Infinity],
      5: [60.3, Infinity],
      6: [47.1, Infinity],
      8: [46.6, Infinity],
      10: [31.9, Infinity],
      12: [30.4, Infinity],
    },
  ],
  [
    // Neither side is a multiple of any block size.
    "gradient of 61 x 47 pixels",
    () => picture(61, 47, (x, y) => [x * 4, y * 5, 255 - x * 4, 255 - y * 2]),
    {
      4: [50.5, 40.9],
      5: [49.9, 39.0],
      6: [46.4, 36.8],
      8: [39.3, 35.1],
      10: [31.6, 40.3],
      12: [28.6, 36.6],
    },
  ],
  [
    "sprite atlas",
    spriteAtlas,
    {
      4: [45.7, Infinity],
      5: [41.5, Infinity],
      6: [37.6, 40.5],
      8: [29.1, 30.8],
      10: [26.0, 23.4],
      12: [23.9, 20.9],
    },
  ],
  [
    "sprite sheet",
    () => fixturePicture("editor/2019.4.41f2/legacy-probe/sprites", "sheet"),
    {
      4: [45.0, Infinity],
      5: [41.4, Infinity],
      6: [39.1, Infinity],
      8: [33.5, 33.9],
      10: [30.3, 24.7],
      12: [26.4, 21.4],
    },
  ],
];

for (const [name, load, limits] of PICTURES) {
  test(`ASTC PSNR: ${name}`, { skip }, async () => {
    const source = await load();
    for (const size of SIZES) {
      const [rgbLimit, alphaLimit] = limits[size];
      const decoded = await roundTrip(source, size);
      const rgb = psnr(source, decoded, [0, 1, 2]);
      const alpha = psnr(source, decoded, [3]);
      assert.ok(rgb >= rgbLimit, `${size}: ${rgb.toFixed(2)} dB, expected ${rgbLimit}`);
      assert.ok(alpha >= alphaLimit, `${size} alpha: ${alpha.toFixed(2)} dB`);
    }
  });
}

test("the ASTC_RGB_* names write the same bytes as ASTC_RGBA_*, with alpha", {
  skip,
}, async () => {
  for (const size of SIZES) {
    const bytes = await encodeTexture(GRADIENT, rgbName(size));
    assert.deepEqual(bytes, await encodeTexture(GRADIENT, rgbaName(size)), `${size}`);
    assert.equal(bytes.length, Math.ceil(64 / size) ** 2 * 16);
    assert.ok(!isOpaque(await decode(bytes, 64, 64, rgbName(size))), `${size} is opaque`);
  }
});

/** Every channel of every pixel is within 8 of `expected`. */
function assertNear(decoded: RgbaImage, expected: RgbaImage, what: string): void {
  const at = expected.data.findIndex((v, i) => Math.abs(v - decoded.data[i]!) > 8);
  assert.equal(
    at,
    -1,
    `${what}: pixel ${at >> 2} is ${decoded.data.subarray(at & ~3, (at | 3) + 1)}`,
  );
}

const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];
const BLUE = [0, 0, 255, 255];
const WHITE = [255, 255, 255, 255];

test("an ASTC picture with four different corners comes back the right way up", {
  skip,
}, async () => {
  for (const size of SIZES) {
    const source = picture(size * 2, size * 2, (x, y) =>
      y < size ? (x < size ? RED : GREEN) : x < size ? BLUE : WHITE,
    );
    assertNear(await roundTrip(source, size), source, `${size}`);
  }
});

test("a size that is not a multiple of the ASTC block is padded with its edge pixels", {
  skip,
}, async () => {
  for (const size of SIZES) {
    // Only the last column and the top row reach the second block across and up.
    const pixel = (x: number, y: number) => (y === 0 ? GREEN : x === size ? RED : BLUE);
    const bytes = await encodeTexture(picture(size + 1, size + 1, pixel), rgbaName(size));
    assert.equal(bytes.length, 64, `${size}`);
    // Read at the padded size, which shows the padding: it is above and right of the picture.
    const padded = await decode(bytes, size * 2, size * 2, rgbaName(size));
    const expected = picture(size * 2, size * 2, (x, y) =>
      pixel(Math.min(x, size), Math.max(y - (size - 1), 0)),
    );
    assertNear(padded, expected, `${size}`);
  }
});

test("a single pixel makes one ASTC block", { skip }, async () => {
  const source = picture(1, 1, () => [200, 100, 50, 128]);
  for (const size of SIZES) assertNear(await roundTrip(source, size), source, `${size}`);
});

test("ASTC quality: each step is closer to the picture, and normal is the default", {
  skip,
}, async () => {
  const source = await spriteAtlas();
  for (const [size, step] of [
    [4, 0.4],
    [6, 1.5],
    [8, 0.4],
    [12, 0.7],
  ] as const) {
    const all = async (quality: EncodeOptions["quality"]) =>
      psnr(source, await roundTrip(source, size, { quality }), [0, 1, 2, 3]);
    const [fast, normal, best] = [await all("fast"), await all("normal"), await all("best")];
    assert.ok(
      normal > fast + step,
      `${size}: normal ${normal.toFixed(2)}, fast ${fast.toFixed(2)}`,
    );
    assert.ok(
      best > normal + step,
      `${size}: best ${best.toFixed(2)}, normal ${normal.toFixed(2)}`,
    );
  }
  const format = TextureFormat.ASTC_RGBA_6x6;
  assert.deepEqual(
    await encodeTexture(source, format),
    await encodeTexture(source, format, { quality: "normal" }),
  );
});
