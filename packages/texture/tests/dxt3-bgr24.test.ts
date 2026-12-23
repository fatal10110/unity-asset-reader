// DXT3 and BGR24 (#333). No fixture bundle holds either, so the pixels are
// UnityPy's on generated data (the `synthetic` goldens); decode.test.ts checks
// each of those as a texture of its own, and platform.test.ts the Switch form.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BuildTarget, CorruptError, TextureFormat, UnsupportedError } from "unity-asset-reader";
import {
  reverseRows,
  sha256,
  syntheticBytes,
  syntheticGoldens,
} from "../../../fixtures/helpers.js";
import { convertPlain } from "../src/convert.js";
import { decodeTexture2D, initTexture } from "../src/decode.js";

// Same rule as decode.test.ts: decode tests skip without the WASM, except where
// the CI job that builds it sets REQUIRE_WASM=1 (#119).
const WASM = "decoder/wasm/texture2ddecoder.wasm";
const skip = existsSync(fileURLToPath(new URL(`../../${WASM}`, import.meta.url)))
  ? false
  : `packages/${WASM} not built (npm run build:wasm)`;
if (skip && process.env.REQUIRE_WASM === "1") {
  throw new Error(`REQUIRE_WASM=1 but ${skip}; the decode tests must not skip here`);
}

before(async () => {
  if (!skip) await initTexture();
});

const wasmTest = (name: string, fn: () => Promise<void>) => test(name, { skip }, fn);

/** The golden texture `name` with its mip level 1 stored behind level 0, as Unity stores them. */
function mipped(name: "DXT3" | "BGR24") {
  const goldens = syntheticGoldens();
  const levels = [goldens[name]!, goldens[`${name} mip 1`]!];
  const data = [name, `${name} mip 1`].map((n, i) => syntheticBytes(n, levels[i]!.inputSize));
  const input = {
    m_Width: levels[0]!.width,
    m_Height: levels[0]!.height,
    m_TextureFormat: levels[0]!.format,
    m_MipCount: 2,
    imageData: new Uint8Array(Buffer.concat(data)),
  };
  return { input, levels };
}

async function assertLevels(name: "DXT3" | "BGR24"): Promise<void> {
  const { input, levels } = mipped(name);
  for (const [mip, g] of levels.entries()) {
    const out = await decodeTexture2D(input, { mip });
    assert.deepEqual([out.width, out.height], [g.width, g.height], `mip ${mip}`);
    assert.equal(sha256(reverseRows(out.data, out.width)), g.rgbaSha256, `mip ${mip}`);
  }
  // A byte short of the last level.
  const short = input.imageData.subarray(0, -1);
  await assert.rejects(decodeTexture2D({ ...input, imageData: short }, { mip: 1 }), CorruptError);
  const level0 = input.imageData.subarray(0, levels[0]!.inputSize - 1);
  await assert.rejects(decodeTexture2D({ ...input, imageData: level0 }), CorruptError);
}

wasmTest("DXT3: level 0 and mip level 1 = UnityPy, short data is a CorruptError", () =>
  assertLevels("DXT3"),
);

test("BGR24: level 0 and mip level 1 = UnityPy, short data is a CorruptError", () =>
  assertLevels("BGR24"));

test("convertPlain takes BGR24, blue first", () => {
  const out = convertPlain(new Uint8Array([1, 2, 3, 4, 5, 6]), 2, 1, TextureFormat.BGR24);
  assert.deepEqual([...out.data], [3, 2, 1, 255, 6, 5, 4, 255]);
});

wasmTest("DXT3 alpha is 4 bits a pixel, row by row, low nibble first", async () => {
  // Alpha 0 to 15 over the block's 16 pixels; both colours and every index 0: black.
  const alpha = [0x10, 0x32, 0x54, 0x76, 0x98, 0xba, 0xdc, 0xfe];
  const imageData = new Uint8Array(16);
  imageData.set(alpha);
  const block = { m_Width: 4, m_Height: 4, m_TextureFormat: TextureFormat.DXT3, imageData };
  const stored = reverseRows((await decodeTexture2D(block)).data, 4);
  const want = Array.from({ length: 16 }, (_, i) => [0, 0, 0, i * 17]).flat();
  assert.deepEqual([...stored], want);
  assert.deepEqual([...imageData.subarray(0, 8)], alpha, "imageData is not modified");
});

wasmTest("Switch: DXT3 with no block-linear blob decodes as linear", async () => {
  const { input, levels } = mipped("DXT3");
  const out = await decodeTexture2D({ ...input, platform: BuildTarget.Switch });
  assert.equal(sha256(reverseRows(out.data, out.width)), levels[0]!.rgbaSha256);
});

wasmTest("Xbox 360: DXT3 is refused, as no upstream has its byte order", async () => {
  await assert.rejects(
    decodeTexture2D({ ...mipped("DXT3").input, platform: BuildTarget.XBOX360 }),
    (e: Error) =>
      e instanceof UnsupportedError &&
      e.kind === "Xbox 360 texture format" &&
      e.found === TextureFormat.DXT3,
  );
});

test("Xbox 360: BGR24 decodes as stored", async () => {
  const { input, levels } = mipped("BGR24");
  const out = await decodeTexture2D({ ...input, platform: BuildTarget.XBOX360 });
  assert.equal(sha256(reverseRows(out.data, out.width)), levels[0]!.rgbaSha256);
});

test("the rest of #333 is still refused: ARGBFloat, RGBFloat, the signed plain formats", async () => {
  const formats = [TextureFormat.ARGBFloat, TextureFormat.RGBFloat, 75, 76, 77, 78, 79, 80, 81, 82];
  for (const m_TextureFormat of formats) {
    const input = { m_Width: 4, m_Height: 4, m_TextureFormat, imageData: new Uint8Array(256) };
    await assert.rejects(
      decodeTexture2D(input),
      (e: Error) =>
        e instanceof UnsupportedError && e.kind === "texture format" && e.found === m_TextureFormat,
    );
  }
});
