import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ClassID, CorruptError, load, TextureFormat, type CubemapData } from "unity-asset-reader";
import { loadFixture, reverseRows } from "../../../fixtures/helpers.js";
import { decodeTexture2D, initTexture } from "../src/decode.js";
import { decodeCubemap } from "../src/layers.js";

// PVRTC textures below 2 x 2 blocks (#441). Their pixels are Imagination's own
// decoder's, recorded by scripts/make-pvrtc-goldens.py (plan section 5, revision
// 2026-12-23b; fixtures/BUILDING.md section 33). Without a built WASM the decode
// tests skip, as in decode.test.ts.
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

interface Case {
  bpp: 2 | 4;
  width: number;
  height: number;
  /** The bytes Imagination's decoder consumed. */
  bytes: number;
  data: string;
  /** RGBA8, rows as stored. */
  pixels: string;
}

const golden = JSON.parse(
  readFileSync(new URL("../../../fixtures/pvrtc-small-goldens.json", import.meta.url), "utf8"),
) as { _generator: string; _oracle: string; cases: Case[] };

const FORMATS = {
  2: [TextureFormat.PVRTC_RGB2, TextureFormat.PVRTC_RGBA2],
  4: [TextureFormat.PVRTC_RGB4, TextureFormat.PVRTC_RGBA4],
};

const bytes = (base64: string) => new Uint8Array(Buffer.from(base64, "base64"));

function input(c: Case, format: number = FORMATS[c.bpp][1]!) {
  return {
    m_Width: c.width,
    m_Height: c.height,
    m_TextureFormat: format,
    imageData: bytes(c.data),
  };
}

/** The oracle's pixels, top row first as `decodeTexture2D` returns them. */
const expected = (c: Case) => reverseRows(bytes(c.pixels), c.width);

const casesOf = (bpp: number, width: number, height: number) =>
  golden.cases.filter((c) => c.bpp === bpp && c.width === width && c.height === height);

test("the golden is the oracle's, and every size in it is stored as 2 x 2 blocks or more", () => {
  assert.equal(golden._generator, "scripts/make-pvrtc-goldens.py");
  assert.match(golden._oracle, /PVRTDecompressPVRTC.*eadb2b7a7a5fc2432ead5ee64c6155e11764370c/);
  for (const c of golden.cases) {
    const at = `${c.bpp} bpp ${c.width}x${c.height}`;
    const [minWidth, minHeight] = c.bpp === 2 ? [16, 8] : [8, 8];
    assert.ok(c.width < minWidth! || c.height < minHeight!, at);
    const stored = Math.max(c.width, minWidth!) * Math.max(c.height, minHeight!);
    assert.equal(c.bytes, (stored * c.bpp) / 8, at);
    assert.equal(bytes(c.data).length, c.bytes, at);
    assert.equal(bytes(c.pixels).length, c.width * c.height * 4, at);
  }
  // The sizes #441 names, and the other side short.
  for (const [bpp, w, h] of [
    [2, 8, 8],
    [2, 16, 4],
    [4, 4, 4],
    [4, 8, 4],
  ] as const) {
    assert.ok(casesOf(bpp, w, h).length > 1, `${bpp} bpp ${w}x${h}`);
  }
});

for (const bpp of [2, 4] as const) {
  wasmTest(`PVRTC below 2 x 2 blocks at ${bpp} bpp decodes to the oracle's pixels`, async () => {
    const cases = golden.cases.filter((c) => c.bpp === bpp);
    assert.ok(cases.length > 0);
    for (const c of cases) {
      for (const format of FORMATS[bpp]) {
        const out = await decodeTexture2D(input(c, format));
        assert.deepEqual([out.width, out.height], [c.width, c.height]);
        assert.deepEqual(out.data, expected(c), `format ${format} ${c.width}x${c.height}`);
      }
    }
  });
}

wasmTest("a small PVRTC level decodes the same as level 0 and as a later level", async () => {
  // 8x8 at 2 bpp, then its 4x4 level: 32 bytes each.
  const [first] = casesOf(2, 8, 8);
  const [second] = casesOf(2, 4, 4);
  const chain = {
    ...input(first!),
    m_MipCount: 2,
    imageData: new Uint8Array([...bytes(first!.data), ...bytes(second!.data)]),
  };
  assert.deepEqual((await decodeTexture2D(chain)).data, expected(first!));
  assert.deepEqual((await decodeTexture2D(chain, { mip: 1 })).data, expected(second!));
});

wasmTest("the faces of a small PVRTC cubemap decode to the oracle's pixels", async () => {
  // A real Cubemap's fields around the golden's data, one input per face.
  const fixture = "editor/2019.4.41f2/cube-array-3d/windows";
  const cube = load([{ name: fixture, data: loadFixture(fixture) }])
    .objects.find((obj) => obj.type === ClassID.Cubemap)!
    .read<CubemapData>();
  for (const [bpp, w, h] of [
    [2, 8, 8],
    [4, 4, 4],
  ] as const) {
    const cases = casesOf(bpp, w, h);
    const faces = [...cases, ...cases].slice(0, 6);
    assert.equal(faces.length, 6);
    const out = await decodeCubemap({
      ...cube,
      ...input(faces[0]!),
      m_MipCount: 1,
      imageData: new Uint8Array(faces.flatMap((c) => [...bytes(c.data)])),
    });
    out.forEach((face, i) => assert.deepEqual(face.data, expected(faces[i]!), `face ${i}`));
  }
});

wasmTest("data shorter than 2 x 2 blocks is still decoded at the texture's own size", async () => {
  // A block of white: both colours opaque white, so whatever its modulation
  // bits select is white. Bytes invented to fill 2 x 2 blocks would show.
  const white = [0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff];
  for (const [format, width, height, own, stored] of [
    [TextureFormat.PVRTC_RGBA2, 8, 8, 16, 32],
    [TextureFormat.PVRTC_RGBA4, 4, 4, 8, 32],
  ] as const) {
    const texture = { m_Width: width, m_Height: height, m_TextureFormat: format };
    for (const length of [own, stored - 1]) {
      const imageData = Uint8Array.from({ length }, (_, i) => (i < own ? white[i % 8]! : 0));
      const out = await decodeTexture2D({ ...texture, imageData });
      assert.deepEqual([out.width, out.height], [width, height]);
      assert.ok(
        out.data.every((b) => b === 255),
        `${width}x${height}, ${length} bytes`,
      );
    }
    // Below its own size too: the same error as before, with the same sizes.
    await assert.rejects(
      decodeTexture2D({ ...texture, imageData: new Uint8Array(own - 1) }),
      (e: Error) =>
        e instanceof CorruptError &&
        e.message.endsWith(`image data is ${own - 1} bytes, ${width} x ${height} needs ${own}`),
    );
  }
});
