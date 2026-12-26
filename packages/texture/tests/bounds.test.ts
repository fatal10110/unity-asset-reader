// Hostile dimensions and counts (#376, #409): each input below used to allocate
// without bound (V8 aborts on it, uncatchable) and must throw CorruptError.
// All are built by hand; no golden is involved.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CorruptError,
  type CubemapArrayData,
  type CubemapData,
  type Sprite,
  type Texture2DArrayData,
} from "unity-asset-reader";
import type { RgbaImage } from "../src/convert.js";
import { initTexture } from "../src/decode.js";
import { decodeCubemap, decodeCubemapArray, decodeTexture2DArray } from "../src/layers.js";
import { cutSprite, spriteSize, type SpriteRect } from "../src/sprite.js";

// Without a built WASM the one test that reaches the decoder skips, as in decode.test.ts.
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

const corrupt = (message: RegExp) => (err: unknown) =>
  err instanceof CorruptError && message.test(err.message);

// --- texture arrays --------------------------------------------------------------------

/** A 4x4 RGBA32 (sRGB) array of `depth` slices, one level. */
const array = (depth: number, bytes: number, changes: Partial<Texture2DArrayData> = {}) =>
  ({
    m_Width: 4,
    m_Height: 4,
    m_Depth: depth,
    m_Format: 4,
    m_MipCount: 1,
    imageData: new Uint8Array(bytes),
    ...changes,
  }) as Texture2DArrayData;

test("an array of any depth without image data throws CorruptError", async () => {
  for (const depth of [1, 20_000_000, 2 ** 31 - 1]) {
    await assert.rejects(decodeTexture2DArray(array(depth, 0)), corrupt(/its slices are empty/));
  }
});

test("an array or cubemap of 0 pixels throws CorruptError, whatever its data", async () => {
  for (const changes of [{ m_Width: 0 }, { m_Height: 0 }]) {
    const input = array(20_000_000, 20_000_000, changes);
    await assert.rejects(decodeTexture2DArray(input), corrupt(/its slices are empty/));
  }
  const cube = { m_Width: 0, m_Height: 0, m_TextureFormat: 4, imageData: new Uint8Array(0) };
  await assert.rejects(decodeCubemap(cube as CubemapData), corrupt(/its faces are empty/));
});

test("a CubemapArray of any count without image data, or of 0 pixels, throws CorruptError", async () => {
  const cubes = (m_CubemapCount: number, bytes: number, m_Width = 4) =>
    ({ ...array(1, bytes), m_Width, m_CubemapCount }) as unknown as CubemapArrayData;
  for (const count of [1, 20_000_000, 2 ** 31 - 1]) {
    await assert.rejects(decodeCubemapArray(cubes(count, 0)), corrupt(/its faces are empty/));
  }
  await assert.rejects(decodeCubemapArray(cubes(2, 12, 0)), corrupt(/its faces are empty/));
  for (const count of [0, -1]) {
    await assert.rejects(decodeCubemapArray(cubes(count, 64)), corrupt(/does not split into/));
  }
});

test("a depth of slices shorter than a slice ends at the first", { skip }, async () => {
  // One byte per slice: the depth divides the data, but a 4x4 slice needs 64.
  await assert.rejects(decodeTexture2DArray(array(20_000_000, 20_000_000)), CorruptError);
  // The depth the data does hold decodes.
  assert.equal((await decodeTexture2DArray(array(3, 3 * 64))).length, 3);
});

// --- the sprite mesh -------------------------------------------------------------------

const IMAGE: RgbaImage = { data: new Uint8Array(4 * 4 * 4).fill(255), width: 4, height: 4 };
const RECT: SpriteRect = {
  textureRect: { x: 0, y: 0, width: 4, height: 4 },
  textureRectOffset: { x: 0, y: 0 },
  settingsRaw: 0,
  downscaleMultiplier: 1,
};

/** Cut a sprite with a tight mesh of one vertex's data and no triangles. */
function cutMesh(vertexCount: number, dimension: number, firstVertex = 0): RgbaImage {
  const sprite = {
    m_Rect: { x: 0, y: 0, width: 4, height: 4 },
    m_Pivot: { x: 0, y: 0 },
    m_PixelsToUnits: 1,
    m_RD: {
      m_SubMeshes: [{ firstByte: 0, indexCount: 0, firstVertex, vertexCount }],
      m_IndexBuffer: new Uint8Array(0),
      m_VertexData: {
        m_VertexCount: 1,
        m_Channels: [{ stream: 0, offset: 0, format: 0, dimension }],
        m_DataSize: new Uint8Array(12),
      },
    },
  } as unknown as Sprite;
  return cutSprite(IMAGE, sprite, RECT, [2020, 3, 1, 1], true);
}

test("a sprite position channel of dimension 0 throws CorruptError", () => {
  assert.throws(() => cutMesh(0xffffffff, 0), corrupt(/has dimension 0, .* expected 3/));
  // Unity keeps the dimension in the low 4 bits, so 16 is 0 too.
  assert.throws(() => cutMesh(1, 16), corrupt(/has dimension 16, which is 0 components/));
});

test("a sprite vertexCount past the vertex data throws CorruptError", () => {
  assert.throws(
    () => cutMesh(0xffffffff, 3),
    corrupt(/vertex 4294967294 at byte 51539607528 runs past the 12 bytes/),
  );
  assert.throws(() => cutMesh(1, 3, 1), corrupt(/vertex 1 at byte 12 runs past the 12 bytes/));
  // What the data holds is read: one vertex, or none.
  for (const count of [0, 1]) assert.equal(cutMesh(count, 3).width, 4);
});

/** Cut a sprite with a sub-mesh of `indexCount` indices at each of `starts`, all over `points`. */
function cutSubMeshes(
  starts: number[],
  indexCount: number,
  indices: Uint16Array,
  points: [number, number][],
): RgbaImage {
  const sprite = {
    m_Rect: { x: 0, y: 0, width: 4, height: 4 },
    m_Pivot: { x: 0, y: 0 },
    m_PixelsToUnits: 1,
    m_RD: {
      m_SubMeshes: starts.map((start) => ({
        firstByte: start * 2,
        indexCount,
        firstVertex: 0,
        vertexCount: points.length,
      })),
      m_IndexBuffer: new Uint8Array(indices.buffer),
      m_VertexData: {
        m_VertexCount: points.length,
        m_Channels: [{ stream: 0, offset: 0, format: 0, dimension: 3 }],
        m_DataSize: new Uint8Array(new Float32Array(points.flatMap((p) => [...p, 0])).buffer),
      },
    },
  } as unknown as Sprite;
  return cutSprite(IMAGE, sprite, RECT, [2020, 3, 1, 1], true);
}

/** The lower left half of the image, as a triangle. */
const HALF: [number, number][] = [
  [0, 0],
  [4, 0],
  [0, 4],
];

test("many sub-meshes over one index range throw CorruptError", () => {
  // The issue's input: it ran out of a 2 GB heap.
  const indices = Uint16Array.from({ length: 150_000 }, (_, i) => i % 3);
  assert.throws(
    () => cutSubMeshes(new Array(2000).fill(0), 150_000, indices, HALF),
    corrupt(/sub-meshes have 600000 bytes of indices or more in all, .* the 300000 bytes/),
  );
  // Two over one triangle are one too many; one is what the buffer holds.
  const one = Uint16Array.of(0, 1, 2);
  assert.throws(() => cutSubMeshes([0, 0], 3, one, HALF), corrupt(/have 12 bytes .* the 6 bytes/));
  assert.equal(cutSubMeshes([0], 3, one, HALF).width, 4);
});

test("many sub-meshes over one vertex range read only the vertices they index", (t) => {
  // 100 sub-meshes that share 1000 vertices, one triangle each.
  const points = Array.from({ length: 1000 }, (_, i) => HALF[i % 3]!);
  const indices = Uint16Array.from({ length: 300 }, (_, i) => i % 3);
  const starts = Array.from({ length: 100 }, (_, i) => i * 3);
  const read = t.mock.method(DataView.prototype, "getFloat32");
  const shared = cutSubMeshes(starts, 3, indices, points);
  assert.equal(read.mock.callCount(), 100 * 3 * 2); // x and y of each corner
  // Sharing is not refused, and cuts what one sub-mesh does.
  assert.deepEqual(shared, cutSubMeshes([0], 3, indices, points));
  assert.ok(shared.data.includes(0) && shared.data.includes(255));
});

// --- the variant atlas resize ----------------------------------------------------------

/** A sprite that is all of its texture, resized by `1 / downscaleMultiplier`. */
const whole = (width: number, height: number, downscaleMultiplier: number): SpriteRect => ({
  ...RECT,
  textureRect: { x: 0, y: 0, width, height },
  downscaleMultiplier,
});

test("a downscaleMultiplier that makes a huge sprite of a small texture throws CorruptError", () => {
  const image: RgbaImage = { data: new Uint8Array(2 * 2 * 4), width: 2, height: 2 };
  const rect = whole(8192, 8192, 1 / 4096);
  const message = /makes a 8192 x 8192 sprite of its 2 x 2 texture, .* 128 times/;
  const cut = (r: SpriteRect) => cutSprite(image, {} as Sprite, r, [2020, 3, 1, 1], false);
  assert.throws(() => cut(rect), corrupt(message));
  // imageInfo's size is refused as the pixels are.
  assert.throws(() => spriteSize(rect, 2, 2), corrupt(message));
  // A small cut of the same resized texture is not large.
  const small = { ...rect, textureRect: { x: 0, y: 0, width: 4, height: 4 } };
  assert.equal(cut(small).width, 4);
});

test("the sprite size cap: 128 times the texture's pixels, and sides of 16384", () => {
  // Unity's smallest variant scale, 0.1, over a whole atlas is 100 times its pixels.
  assert.deepEqual(spriteSize(whole(20, 20, Math.fround(0.1)), 2, 2), { width: 20, height: 20 });
  assert.deepEqual(spriteSize(whole(128, 1, 1 / 128), 1, 1), { width: 128, height: 1 });
  assert.throws(() => spriteSize(whole(129, 1, 1 / 129), 1, 1), CorruptError);
  assert.equal(spriteSize(whole(16384, 1, 0.5), 8192, 2).width, 16384);
  assert.throws(() => spriteSize(whole(16386, 1, 0.5), 8193, 2), CorruptError);
  assert.throws(() => spriteSize(whole(1, 16386, 0.5), 2, 8193), CorruptError);
  // A texture past 16384 that is not resized, or resized down, is not refused.
  assert.equal(spriteSize(whole(20000, 1, 1), 20000, 1).width, 20000);
  assert.equal(spriteSize(whole(20000, 1, 2), 40000, 2).width, 20000);
});
