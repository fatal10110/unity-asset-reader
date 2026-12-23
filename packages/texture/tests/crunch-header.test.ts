import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ClassID, CorruptError, load, TextureFormat, type Texture2DData } from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { decodeTexture2D, initTexture } from "../src/decode.js";

// Crunch data whose header is not the texture's (#489), and damaged Crunch data (#480). Without a
// built WASM the decode tests skip, as in decode.test.ts.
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

/** The four Crunch textures of the block bundles, 32 x 16 with six levels, by format. */
const TEXTURES = new Map(
  ["windows", "android"].flatMap((bundle) => {
    const name = `editor/6000.3.25f1/block/${bundle}`;
    return load([{ name, data: loadFixture(name) }])
      .objects.filter((obj) => obj.type === ClassID.Texture2D)
      .map((obj) => obj.read<Texture2DData>())
      .filter((texture) => /Crunched$/.test(texture.m_Name))
      .map((texture) => [texture.m_TextureFormat, texture] as const);
  }),
);
const DXT1 = TEXTURES.get(TextureFormat.DXT1Crunched)!;
const DXT5 = TEXTURES.get(TextureFormat.DXT5Crunched)!;

const MISMATCHED: readonly (readonly [string, Texture2DData, string])[] = [
  [
    "a 16 x 16 texture with a 32 x 16 file",
    { ...DXT1, m_Width: 16 },
    "DXT1Crunched (28) texture of 16 x 16 holds a Crunch file of 32 x 16 in DXT1",
  ],
  [
    "a 16 x 32 texture with a 32 x 16 file",
    { ...DXT1, m_Width: 16, m_Height: 32 },
    "DXT1Crunched (28) texture of 16 x 32 holds a Crunch file of 32 x 16 in DXT1",
  ],
  [
    "a DXT1Crunched texture with a DXT5 file",
    { ...DXT5, m_TextureFormat: TextureFormat.DXT1Crunched },
    "DXT1Crunched (28) texture of 32 x 16 holds a Crunch file of 32 x 16 in DXT5",
  ],
];

for (const [name, texture, message] of MISMATCHED) {
  wasmTest(`${name} is a CorruptError at every level`, async () => {
    for (let mip = 0; mip < texture.m_MipCount; mip++) {
      for (const crunch of ["unity", "original"] as const) {
        await assert.rejects(
          decodeTexture2D(texture, { mip, crunch }),
          (e: Error) => e instanceof CorruptError && e.message.includes(message),
          `level ${mip}, ${crunch}`,
        );
      }
    }
  });
}

/** `texture` with `bytes` written at `offset` of a copy of its image data. */
function patched(texture: Texture2DData, offset: number, ...bytes: number[]): Texture2DData {
  const imageData = texture.imageData.slice();
  imageData.set(bytes, offset);
  return { ...texture, imageData };
}

wasmTest("a format number no crunch has is named by its number", async () => {
  await assert.rejects(
    decodeTexture2D(patched(DXT1, 18, 99)),
    (e: Error) => e instanceof CorruptError && /32 x 16 in format 99$/.test(e.message),
  );
});

wasmTest("damaged Crunch data of each format is a CorruptError or an image", async () => {
  assert.equal(TEXTURES.size, 4);
  for (const texture of TEXTURES.values()) {
    const want = await decodeTexture2D(texture);
    const size = texture.imageData.length;
    let refused = 0;
    let decoded = 0;
    // Every byte after the format in turn: header fields, palettes, code tables and levels.
    for (let offset = 19; offset < size; offset++) {
      const damaged = patched(texture, offset, texture.imageData[offset]! ^ 0xff);
      try {
        const image = await decodeTexture2D(damaged);
        assert.equal(image.data.length, 32 * 16 * 4);
        decoded++;
      } catch (error) {
        assert.ok(error instanceof CorruptError, `${texture.m_Name}, byte ${offset}: ${error}`);
        refused++;
      }
      // The next decode is not affected.
      const after = await decodeTexture2D(texture);
      assert.deepEqual(after.data, want.data, `${texture.m_Name}, after byte ${offset}`);
    }
    assert.ok(refused > 0 && decoded > 0, `${texture.m_Name}: ${refused}, ${decoded}`);
  }
});

wasmTest("a face count other than 1 is a CorruptError in each format", async () => {
  for (const texture of TEXTURES.values()) {
    for (const faces of [0, 2, 6, 255]) {
      await assert.rejects(
        decodeTexture2D(patched(texture, 17, faces)),
        (e: Error) => e instanceof CorruptError && /does not unpack/.test(e.message),
        `${texture.m_Name}, ${faces} faces`,
      );
    }
  }
});
