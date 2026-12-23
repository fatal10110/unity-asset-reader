import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BuildTarget,
  ClassID,
  CorruptError,
  load,
  UnsupportedError,
  type Texture2DData,
} from "unity-asset-reader";
import { loadFixture, reverseRows } from "../../../fixtures/helpers.js";
import { decodeTexture2D, initTexture } from "../src/decode.js";

// Mip levels past the first of Crunch textures (#347). The block bundles (fixtures/BUILDING.md
// section 8) hold each picture Crunch-compressed and in plain block formats, six levels each, so
// a Crunch level is compared with the same level of an uncrunched copy. That is not the editor's
// own pixels of the level (plan section 5), which are still to be recorded. Without a built WASM
// the decode tests skip, as in decode.test.ts.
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

/** A test that needs the decoder, skipped without it. */
const wasmTest = (name: string, fn: () => Promise<void>) => test(name, { skip }, fn);

const TEXTURES = new Map(
  ["windows", "android"].flatMap((bundle) => {
    const name = `editor/6000.3.25f1/block/${bundle}`;
    return load([{ name, data: loadFixture(name) }])
      .objects.filter((obj) => obj.type === ClassID.Texture2D)
      .map((obj) => obj.read<Texture2DData>())
      .map((texture) => [texture.m_Name, texture] as const);
  }),
);

function texture(name: string): Texture2DData {
  const found = TEXTURES.get(name);
  assert.ok(found, name);
  return found;
}

/**
 * Crunch texture, uncrunched copy, and the largest mean difference per channel byte allowed at
 * levels 0 to 5: the difference measured, rounded up. Both sides are lossy, and each block of a
 * small level covers much of the picture, so those differ more than level 0. DXT colour is one
 * line per block: on the 4 x 2 level, a ramp in x and in y, DXT1 / DXT5 kept the x ramp and
 * Crunch the y one, so those two are compared with BC7, which keeps more of both, as well.
 */
const PAIRS: readonly (readonly [string, string, readonly number[]])[] = [
  ["28_DXT1Crunched", "10_DXT1", [8, 9, 16, 68, 3, 0]],
  ["28_DXT1Crunched", "25_BC7", [9, 6, 13, 40, 3, 0]],
  ["29_DXT5Crunched", "12_DXT5", [7, 8, 14, 52, 3, 0]],
  ["29_DXT5Crunched", "25_BC7", [8, 6, 13, 32, 3, 0]],
  ["64_ETC_RGB4Crunched", "34_ETC_RGB4", [13, 13, 22, 24, 34, 1]],
  ["65_ETC2_RGBA8Crunched", "47_ETC2_RGBA8", [12, 15, 22, 19, 31, 1]],
];

/** Mean absolute difference of two RGBA images; alpha only when `alpha` says both have it. */
function difference(a: Uint8Array, b: Uint8Array, alpha: boolean): number {
  assert.equal(a.length, b.length);
  let sum = 0;
  let compared = 0;
  for (let i = 0; i < a.length; i++) {
    if (!alpha && i % 4 === 3) continue;
    sum += Math.abs(a[i]! - b[i]!);
    compared++;
  }
  return sum / compared;
}

for (const [crunched, copy, bounds] of PAIRS) {
  wasmTest(`${crunched}: every level is the picture of the same level of ${copy}`, async () => {
    const a = texture(crunched);
    const b = texture(copy);
    assert.equal(a.m_MipCount, bounds.length);
    assert.equal(b.m_MipCount, bounds.length);
    const alpha = !/DXT1|ETC_RGB4/.test(crunched);
    for (const [mip, bound] of bounds.entries()) {
      const got = await decodeTexture2D(a, { mip });
      const want = await decodeTexture2D(b, { mip });
      assert.deepEqual([got.width, got.height], [Math.max(1, 32 >> mip), Math.max(1, 16 >> mip)]);
      assert.deepEqual([want.width, want.height], [got.width, got.height]);
      const off = difference(got.data, want.data, alpha);
      assert.ok(off <= bound, `level ${mip}: off by ${off}, at most ${bound} allowed`);
      // The bound tells the picture from the same one upside down.
      if (got.height > 1) {
        const flipped = difference(reverseRows(got.data, got.width), want.data, alpha);
        assert.ok(flipped > bound, `level ${mip}: upside down off by ${flipped}`);
      }
    }
  });
}

wasmTest("a level of DXT Crunch read as the original crunch has its own size", async () => {
  // Size only: no fixture holds levels an editor before 2017.3 wrote.
  for (const name of ["28_DXT1Crunched", "29_DXT5Crunched"]) {
    const out = await decodeTexture2D(texture(name), { crunch: "original", mip: 1 });
    assert.deepEqual([out.width, out.height, out.data.length], [16, 8, 16 * 8 * 4], name);
  }
});

wasmTest("a level the Crunch file does not have is a CorruptError", async () => {
  await assert.rejects(
    decodeTexture2D({ ...texture("28_DXT1Crunched"), m_MipCount: 7 }, { mip: 6 }),
    (e: Error) =>
      e instanceof CorruptError &&
      /^DXT1Crunched \(28\) .* does not unpack as Unity's Crunch, or has no mip level 6$/.test(
        e.message,
      ),
  );
});

wasmTest("a level that unpacks to another size than its own throws", async () => {
  const t = texture("28_DXT1Crunched");
  // Level 1 of the 32 x 16 file is 64 bytes. That is what level 0 of a 16 x 8 texture has, so it
  // looks as it does with a decoder before 1.3.0, which unpacks level 0 for every level.
  await assert.rejects(
    decodeTexture2D({ ...t, m_Width: 16, m_Height: 8 }, { mip: 1 }),
    (e: Error) =>
      !(e instanceof CorruptError) &&
      /mip level 1 \(8 x 4\) unpacked to 64 bytes, expected 16: .* 1\.3\.0 or later$/.test(
        e.message,
      ),
  );
  // And of no level of a 64 x 64 one.
  await assert.rejects(
    decodeTexture2D({ ...t, m_Width: 64, m_Height: 64 }, { mip: 1 }),
    (e: Error) =>
      e instanceof CorruptError &&
      /mip level 1 \(32 x 32\) unpacked to 64 bytes, expected 512$/.test(e.message),
  );
});

wasmTest("a Crunch level of a Switch or Xbox 360 texture is still refused", async () => {
  for (const platform of [BuildTarget.Switch, BuildTarget.XBOX360]) {
    await assert.rejects(
      decodeTexture2D({ ...texture("28_DXT1Crunched"), platform }, { mip: 1 }),
      (e: Error) => e instanceof UnsupportedError && e.kind === "texture platform",
    );
  }
});
