// What is special to the BC formats. Their PSNR limits are in etcpak.test.ts.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { TextureFormat } from "unity-asset-reader";
import { initTexture } from "unity-asset-reader-texture";
import { type EncodeOptions, encodeTexture } from "../src/index.js";
import { decode, GRADIENT, isOpaque, picture, psnr, skip, spriteAtlas } from "./pictures.js";

const { BC7, DXT1, DXT5 } = TextureFormat;

before(async () => {
  if (!skip) await initTexture();
});

test("DXT1 of transparent pixels: opaque, with the colour they had", { skip }, async () => {
  // Whole blocks, and single pixels beside opaque ones, of each alpha.
  const source = picture(16, 16, (x, y) => [
    200,
    100,
    50,
    y < 8 ? (x < 8 ? 0 : 128) : (x % 4) * 85,
  ]);
  const { data } = await decode(await encodeTexture(source, DXT1), 16, 16, DXT1);
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b, a] = data.subarray(i, i + 4);
    const near = [r! - 200, g! - 100, b! - 50].every((d) => Math.abs(d) <= 8);
    assert.ok(near && a === 255, `${[r, g, b, a]} at pixel ${i / 4}`);
  }
});

test("DXT1 blocks of nearly one colour have no transparent pixel", { skip }, async () => {
  // Every start and step: where the two colours of a block could round to one, which selects
  // the mode with a transparent index.
  const source = picture(256 * 4, 40 * 4, (x, y) => {
    const v = Math.min((x >> 2) + ((x & 3) * (y >> 2)) / 3, 255);
    return [v, y & 1 ? v : x >> 2, x >> 2, 255];
  });
  const { width, height } = source;
  assert.ok(isOpaque(await decode(await encodeTexture(source, DXT1), width, height, DXT1)));
});

test("BC7 quality: each step is closer to the picture, and normal is the default", {
  skip,
}, async () => {
  const source = await spriteAtlas();
  const { width, height } = source;
  const encode = (options?: EncodeOptions) => encodeTexture(source, BC7, options);
  const rgb = async (quality: EncodeOptions["quality"]) =>
    psnr(source, await decode(await encode({ quality }), width, height, BC7), [0, 1, 2]);
  const [fast, normal, best] = [await rgb("fast"), await rgb("normal"), await rgb("best")];
  assert.ok(fast >= 36.2, `fast: ${fast.toFixed(2)} dB`);
  assert.ok(normal > fast + 4, `normal: ${normal.toFixed(2)} dB, fast ${fast.toFixed(2)}`);
  assert.ok(best > normal + 0.5, `best: ${best.toFixed(2)} dB, normal ${normal.toFixed(2)}`);
  assert.deepEqual(await encode(), await encode({ quality: "normal" }));
});

test("quality changes nothing for the other formats", { skip }, async () => {
  for (const format of [DXT1, DXT5, TextureFormat.ETC2_RGBA8, TextureFormat.RGB24]) {
    const best = await encodeTexture(GRADIENT, format, { quality: "best" });
    assert.deepEqual(best, await encodeTexture(GRADIENT, format), `format ${format}`);
  }
});

test("BC7 keeps an opaque picture within 1 of opaque", { skip }, async () => {
  const source = picture(64, 64, (x, y) => [x * 4, y * 4, 255 - x * 4, 255]);
  for (const quality of ["fast", "normal", "best"] as const) {
    const { data } = await decode(await encodeTexture(source, BC7, { quality }), 64, 64, BC7);
    assert.ok(
      data.every((v, i) => i % 4 !== 3 || v >= 254),
      quality,
    );
  }
});

test("alpha where opaque and transparent pixels share a block: BC7 loses some, DXT5 none", {
  skip,
}, async () => {
  const source = await spriteAtlas();
  const { width, height } = source;
  const worst = async (format: number) => {
    const { data } = await decode(await encodeTexture(source, format), width, height, format);
    return data.reduce(
      (w, v, i) => (i % 4 === 3 ? Math.max(w, Math.abs(v - source.data[i]!)) : w),
      0,
    );
  };
  assert.equal(await worst(DXT5), 0);
  const bc7 = await worst(BC7);
  assert.ok(bc7 <= 84, `BC7: off by ${bc7}`); // The README's number.
});
