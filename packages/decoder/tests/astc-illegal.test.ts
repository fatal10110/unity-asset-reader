import { describe, it } from "node:test";
import assert from "node:assert";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import { decode_astc } from "../src/index.js";

/** Fields of an ASTC block: [first bit, bit count, value]. */
type Field = readonly [number, number, number];

function block(...fields: Field[]): Uint8Array {
  const bytes = new Uint8Array(16).fill(0x5a, 4);
  for (const [first, count, value] of fields) {
    for (let i = 0; i < count; i++) {
      const bit = first + i;
      const mask = 1 << (bit & 7);
      bytes[bit >> 3] = (bytes[bit >> 3]! & ~mask) | ((value >> i) & 1 ? mask : 0);
    }
  }
  return bytes;
}

// Weight ranges: the 3-bit range number R (2-7) and the precision bit H of the block mode.
const LEVELS_2 = { r: 2, h: 0 }; // 1 bit per weight
const LEVELS_3 = { r: 3, h: 0 }; // 1 trit: 8 bits per 5 weights
const LEVELS_4 = { r: 4, h: 0 }; // 2 bits
const LEVELS_8 = { r: 7, h: 0 }; // 3 bits
const LEVELS_10 = { r: 2, h: 1 }; // 1 bit + 1 quint: 7 bits per 3 weights

type Range = { readonly r: number; readonly h: number };

/** Block mode for a 4-7 x 2-5 weight grid. */
function smallGrid(width: number, height: number, { r, h }: Range, planes = 1): Field {
  const mode = (r >> 1) | ((r & 1) << 4) | ((height - 2) << 5) | ((width - 4) << 7) | (h << 9);
  return [0, 11, mode | ((planes - 1) << 10)];
}

/** Block mode for an 8-11 x 2-5 weight grid. */
function wideGrid(width: number, height: number, range: Range, planes = 1): Field {
  const [first, count, mode] = smallGrid(width - 4, height, range, planes);
  return [first, count, mode | 4];
}

const partitions = (count: number): Field => [11, 2, count - 1];
/** Endpoint mode of a one-partition block; mode m takes 2 * (m >> 2) + 2 values. */
const endpointMode = (mode: number): Field => [13, 4, mode];
/** One endpoint mode for all partitions. */
const sharedEndpointMode = (mode: number): Field => [23, 6, mode << 2];
/** Endpoint class base + bit i of `bits` for partition i. */
const endpointClasses = (base: number, bits: number): Field => [23, 6, (base + 1) | (bits << 2)];

/** One-colour block with the area it covers: low and high coordinate in S and in T. */
const voidExtent = (lowS: number, highS: number, lowT: number, highT: number): Uint8Array =>
  block([0, 12, 0xdfc], [12, 13, lowS], [25, 13, highS], [38, 13, lowT], [51, 13, highT]);

const RGB = 8;
const LUMINANCE = 0;

const hex = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "hex"));

// kind, block width, block height, illegal block, a legal one on the other side of the limit
const KINDS: readonly (readonly [string, number, number, Uint8Array, Uint8Array])[] = [
  [
    "more than 64 weights (80, 64)",
    8,
    8,
    block(wideGrid(8, 5, LEVELS_2, 2), partitions(1), endpointMode(LUMINANCE)),
    block(wideGrid(8, 4, LEVELS_2, 2), partitions(1), endpointMode(LUMINANCE)),
  ],
  [
    "fewer than 24 weight bits (20, 24)",
    4,
    4,
    block(smallGrid(4, 3, LEVELS_3), partitions(1), endpointMode(RGB)),
    block(smallGrid(4, 3, LEVELS_4), partitions(1), endpointMode(RGB)),
  ],
  [
    "more than 96 weight bits (107, 96)",
    4,
    4,
    block(smallGrid(4, 4, LEVELS_10, 2), partitions(1), endpointMode(LUMINANCE)),
    block(smallGrid(4, 4, LEVELS_8, 2), partitions(1), endpointMode(LUMINANCE)),
  ],
  [
    "weight grid wider than the block (5, 4)",
    4,
    4,
    block(smallGrid(5, 4, LEVELS_4), partitions(1), endpointMode(RGB)),
    block(smallGrid(4, 4, LEVELS_4), partitions(1), endpointMode(RGB)),
  ],
  [
    "weight grid higher than the block (5, 4)",
    5,
    4,
    block(smallGrid(5, 5, LEVELS_4), partitions(1), endpointMode(RGB)),
    block(smallGrid(5, 4, LEVELS_4), partitions(1), endpointMode(RGB)),
  ],
  [
    "two weight planes with four partitions (4, 3)",
    4,
    4,
    block(smallGrid(4, 4, LEVELS_2, 2), partitions(4), sharedEndpointMode(LUMINANCE)),
    block(smallGrid(4, 4, LEVELS_2, 2), partitions(3), sharedEndpointMode(LUMINANCE)),
  ],
  [
    "more than 18 endpoint values, one mode for all partitions (24, 18)",
    4,
    4,
    block(smallGrid(4, 3, LEVELS_4), partitions(4), sharedEndpointMode(RGB)),
    block(smallGrid(4, 3, LEVELS_4), partitions(3), sharedEndpointMode(RGB)),
  ],
  [
    "more than 18 endpoint values, a mode per partition (20, 18)",
    4,
    4,
    block(smallGrid(4, 3, LEVELS_4), partitions(4), endpointClasses(1, 0b0110)),
    block(smallGrid(4, 3, LEVELS_4), partitions(4), endpointClasses(1, 0b0100)),
  ],
  [
    "no endpoint range fits (1 bit left for 4 values, 13)",
    4,
    4,
    block(smallGrid(4, 4, LEVELS_8, 2), partitions(2), sharedEndpointMode(LUMINANCE)),
    block(smallGrid(4, 4, LEVELS_8, 2), partitions(1), endpointMode(4)),
  ],
  [
    // The smallest range is 0..5, ceil(13 * 6 / 5) = 16 bits; 13 would hold a range of 0..3.
    "no endpoint range of the format fits (13 bits left for 6 values, 4)",
    4,
    4,
    block(smallGrid(4, 4, LEVELS_8, 2), partitions(1), endpointMode(RGB)),
    block(smallGrid(4, 4, LEVELS_8, 2), partitions(1), endpointMode(4)),
  ],
  ["void extent with a reserved bit clear", 4, 4, block([0, 12, 0x5fc]), block([0, 12, 0xdfc])],
  [
    "void extent with equal S coordinates (7 and 7, 7 and 8)",
    4,
    4,
    voidExtent(7, 7, 1, 2),
    voidExtent(7, 8, 1, 2),
  ],
  [
    "void extent with T coordinates in reverse (8 and 7, 7 and 8)",
    4,
    4,
    voidExtent(1, 2, 8, 7),
    voidExtent(1, 2, 7, 8),
  ],
  [
    "void extent with all ones in S only (all four mean no extent)",
    4,
    4,
    voidExtent(0x1fff, 0x1fff, 1, 2),
    voidExtent(0x1fff, 0x1fff, 0x1fff, 0x1fff),
  ],
  ["reserved block mode", 4, 4, block([0, 11, 0x1c4]), block([0, 12, 0xdfc])],
  ["the example of #426", 4, 4, hex("e5bc6e389fb005f2749ad2ee61946aae"), block([0, 12, 0xdfc])],
];

// Blocks decoded just before: each leaves something else in the decoder's memory.
const NEIGHBOURS: readonly Uint8Array[] = [
  block([0, 12, 0xdfc]),
  block(smallGrid(4, 4, LEVELS_4), partitions(1), endpointMode(RGB)),
  block(smallGrid(4, 4, LEVELS_8, 2), partitions(1), endpointMode(LUMINANCE)),
  block(smallGrid(4, 3, LEVELS_4), partitions(3), sharedEndpointMode(RGB)),
  ...KINDS.map(([, , , illegal]) => illegal),
];

/** Pixels (BGRA) of `last` decoded right after `neighbour`, one above the other. */
async function decodeAfter(
  neighbour: Uint8Array,
  last: Uint8Array,
  width: number,
  height: number,
): Promise<Uint8Array> {
  const data = new Uint8Array(32);
  data.set(neighbour, 0);
  data.set(last, 16);
  const pixels = await decode_astc(data, width, height * 2, width, height);
  assert.ok(pixels);
  return pixels.subarray(width * height * 4);
}

function magenta(pixels: number): Uint8Array {
  return Uint8Array.from({ length: pixels * 4 }, (_, i) => (i % 4 === 1 ? 0 : 255));
}

describe("illegal ASTC blocks (#426)", () => {
  for (const [kind, width, height, illegal, legal] of KINDS) {
    it(`decodes to magenta after any neighbour: ${kind}`, async () => {
      for (const neighbour of NEIGHBOURS) {
        const pixels = await decodeAfter(neighbour, illegal, width, height);
        assert.deepStrictEqual(pixels, magenta(width * height));
      }
      const pixels = await decodeAfter(NEIGHBOURS[0]!, legal, width, height);
      assert.notDeepStrictEqual(pixels, magenta(width * height));
    });
  }

  it("decodes to magenta when the block is one pixel wide or high, too small for any grid", async () => {
    const grid = block(smallGrid(4, 4, LEVELS_4), partitions(1), endpointMode(RGB));
    for (const [width, height] of [
      [1, 1],
      [1, 4],
      [4, 1],
    ] as const) {
      const pixels = await decodeAfter(NEIGHBOURS[0]!, grid, width, height);
      assert.deepStrictEqual(pixels, magenta(width * height));
    }
  });

  it("decodes random blocks the same after different neighbours", async () => {
    let state = 426;
    const random = (length: number): Uint8Array =>
      Uint8Array.from({ length }, () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state >>> 24;
      });
    const count = 4000;
    for (const [width, height] of [
      [4, 4],
      [6, 6],
      [8, 5],
      [12, 12],
    ] as const) {
      // Column 1 holds the blocks under test, each decoded right after its column 0 neighbour.
      const blocks = random(count * 16);
      const decodeColumn = async (): Promise<Uint8Array> => {
        const data = random(count * 32);
        for (let i = 0; i < count; i++) {
          data.set(blocks.subarray(i * 16, i * 16 + 16), i * 32 + 16);
        }
        const pixels = await decode_astc(data, width * 2, height * count, width, height);
        assert.ok(pixels);
        const row = width * 4;
        const column = new Uint8Array(row * height * count);
        for (let y = 0; y < height * count; y++) {
          column.set(pixels.subarray(y * 2 * row + row, y * 2 * row + 2 * row), y * row);
        }
        return column;
      };
      const first = await decodeColumn();
      assert.ok(Buffer.from(first).equals(await decodeColumn()), `${width}x${height}`);
    }
  });

  it("finds no illegal block in the ASTC samples", async () => {
    const zip = new AdmZip(join(dirname(fileURLToPath(import.meta.url)), "samples.zip"));
    const names = zip
      .getEntries()
      .map((entry) => entry.entryName)
      .filter((name) => /^ASTC_.*\.data$/.test(name));
    assert.strictEqual(names.length, 11);
    for (const name of names) {
      const { m_Width: width, m_Height: height } = JSON.parse(
        zip.readAsText(name.replace(".data", ".json")),
      ) as { m_Width: number; m_Height: number };
      const [, blockWidth, blockHeight] = /(\d+)x(\d+)/.exec(name)!.map(Number);
      const pixels = await decode_astc(
        zip.readFile(name)!,
        width,
        height,
        blockWidth!,
        blockHeight!,
      );
      assert.ok(pixels);
      let magentaPixels = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] === 255 && pixels[i + 1] === 0 && pixels[i + 2] === 255) magentaPixels++;
      }
      assert.strictEqual(magentaPixels, 0, name);
    }
  });
});
