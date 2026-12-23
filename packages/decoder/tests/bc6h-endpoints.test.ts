import { describe, it, before } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { initialize, decode_bc6 } from "../src/index.js";

// BC6H endpoints (#490). The format widens only the largest endpoint value,
// (1 << bits) - 1, to 65535; the submodule, as AssetStudio, does that to 1 << (bits - 1),
// half the range. Expected pixels are Pillow's, recorded by scripts/make-bc6h-goldens.py
// (plan section 5, revision 2026-12-23e; fixtures/BUILDING.md section 34).

interface Mode {
  mode: number;
  endpointBits: number;
  /** 16 blocks; 0 to 3 have the first red endpoint at half - 1, half, half + 1 and the maximum. */
  data: string;
  /** RGB8, the blocks as an image 4 pixels wide. */
  pixels: string;
}

const golden = JSON.parse(
  readFileSync(new URL("../../../fixtures/bc6h-block-goldens.json", import.meta.url), "utf8"),
) as { _oracle: string; modes: Mode[] };

const BLOCKS = 16;
const bytes = (base64: string) => new Uint8Array(Buffer.from(base64, "base64"));

describe("BC6H: every mode matches Pillow within 1 (#490)", () => {
  before(async () => {
    await initialize();
  });

  it("the golden is Pillow's and has the format's 14 modes", () => {
    assert.match(golden._oracle, /^Pillow /);
    assert.deepStrictEqual(
      golden.modes.map((m) => m.mode),
      [0, 1, 2, 3, 6, 7, 10, 11, 14, 15, 18, 22, 26, 30],
    );
  });

  for (const m of golden.modes) {
    it(`mode ${m.mode}, ${m.endpointBits}-bit endpoints`, async () => {
      const data = bytes(m.data);
      const expected = bytes(m.pixels);
      assert.strictEqual(data.length, BLOCKS * 16);
      assert.strictEqual(expected.length, BLOCKS * 16 * 3);
      const bgra = await decode_bc6(data, 4, 4 * BLOCKS);
      assert.ok(bgra, "decoder returned null");
      for (let i = 0; i < BLOCKS * 16; i++) {
        const at = `block ${i >> 4}, pixel ${i & 15}`;
        assert.strictEqual(bgra[i * 4 + 3], 255, `${at}: alpha`);
        for (let c = 0; c < 3; c++) {
          const actual = bgra[i * 4 + 2 - c]!;
          const wanted = expected[i * 3 + c]!;
          assert.ok(
            Math.abs(actual - wanted) <= 1,
            `${at}, ${"RGB"[c]}: ${actual}, Pillow ${wanted}`,
          );
        }
      }
    });
  }

  it("an endpoint at half the range does not turn dark pixels white", async () => {
    // Mode 3: one subset, plain 10-bit endpoints. Red runs from 0 to 511, 512, 513 or 1023,
    // and every pixel after the first has index 7 of 15, weight 30 / 64. By the format's rule
    // 512 widens to (512 << 15 | 0x4000) >> 9 = 32800; 32800 * 30 / 64 is 15375, times
    // 31 / 64 is 7447 = 0x1d17, the half float 0.00497, so 0.00497 * 255 rounds to 1.
    // 1023 is 65535, 30719, 14879 = 0x3a1f, 0.765, 195.
    const reds: number[] = [];
    for (const red of [511, 512, 513, 1023]) {
      let bits = 3n | (BigInt(red) << 35n);
      // Pixel 0 has a 3-bit index at bit 65, the others 4-bit ones from bit 68.
      for (let i = 0; i < 15; i++) bits |= 7n << BigInt(68 + 4 * i);
      const block = Uint8Array.from({ length: 16 }, (_, i) =>
        Number((bits >> BigInt(8 * i)) & 0xffn),
      );
      const bgra = await decode_bc6(block, 4, 4);
      assert.ok(bgra, "decoder returned null");
      assert.deepStrictEqual(Array.from(bgra.subarray(0, 4)), [0, 0, 0, 255]);
      for (let i = 1; i < 16; i++) assert.strictEqual(bgra[i * 4 + 2], bgra[6], `pixel ${i}`);
      reds.push(bgra[6]!);
    }
    assert.deepStrictEqual(reds, [1, 1, 1, 195]);
  });
});
