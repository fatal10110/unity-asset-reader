import { TextureFormat } from "unity-asset-reader";
import type { EncodeOptions, SourceImage } from "./encode.js";
import type { EncoderName, Etcpak } from "./wasm.js";

/** How a format is encoded: the function of wasm_bindings.cpp, and what it reads and writes. */
interface BlockCodec {
  encode: EncoderName;
  /** Bytes per 4 x 4 block. */
  blockBytes: number;
  /** The channel order etcpak takes: B G R A for ETC, R G B A for BC. */
  order: "bgra" | "rgba";
}

const BLOCK: ReadonlyMap<number, BlockCodec> = new Map([
  [TextureFormat.ETC_RGB4, { encode: "_encode_etc1_rgb", blockBytes: 8, order: "bgra" }],
  [TextureFormat.ETC2_RGB, { encode: "_encode_etc2_rgb", blockBytes: 8, order: "bgra" }],
  [TextureFormat.ETC2_RGBA8, { encode: "_encode_etc2_rgba8", blockBytes: 16, order: "bgra" }],
  [TextureFormat.DXT1, { encode: "_encode_bc1", blockBytes: 8, order: "rgba" }],
  [TextureFormat.DXT5, { encode: "_encode_bc3", blockBytes: 16, order: "rgba" }],
  [TextureFormat.BC7, { encode: "_encode_bc7", blockBytes: 16, order: "rgba" }],
]);

/**
 * `quality` -> bc7enc's `m_max_partitions` (0 to 64, how many ways to split a block in two it
 * tries; 0 leaves out mode 1, and tries one split in mode 7) and `m_uber_level` (0 to 4).
 * "normal" is bc7enc's default.
 */
const BC7_QUALITY: ReadonlyMap<unknown, readonly [maxPartitions: number, uberLevel: number]> =
  new Map([
    ["fast", [0, 0]],
    ["normal", [64, 0]],
    ["best", [64, 4]],
  ]);

/** Block rows per call into the WASM, so its heap stays small whatever the picture's height. */
const STRIP = 16;

/** Whether {@link encodeEtcpak} writes `format`. */
export function isEtcpak(format: number): boolean {
  return BLOCK.has(format);
}

/** Whether `quality` is one of {@link EncodeOptions}. */
export function isQuality(quality: unknown): boolean {
  return BC7_QUALITY.has(quality);
}

/** Encode a checked picture to a block format, bottom row first, padded with its edge pixels. */
export function encodeEtcpak(
  etcpak: Etcpak,
  image: SourceImage,
  format: number,
  quality: NonNullable<EncodeOptions["quality"]>,
): Uint8Array {
  const { encode, blockBytes, order } = BLOCK.get(format)!;
  const [maxPartitions, uberLevel] = BC7_QUALITY.get(quality)!;
  const blocksX = Math.ceil(image.width / 4);
  const blocksY = Math.ceil(image.height / 4);
  const rowBytes = blocksX * blockBytes;
  const out = new Uint8Array(blocksY * rowBytes);

  const strip = Math.min(STRIP, blocksY);
  const input = malloc(etcpak, strip * blocksX * 64); // 16 pixels of 4 bytes per block
  const output = malloc(etcpak, strip * rowBytes);
  for (let y = 0; y < blocksY; y += strip) {
    const rows = Math.min(strip, blocksY - y);
    putPixels(etcpak.HEAPU8, input, image, order, y * 4, rows * 4, blocksX * 4);
    // Only BC7 has the last two parameters; WASM ignores the extra arguments of the others.
    etcpak[encode](input, output, rows * blocksX, blocksX * 4, maxPartitions, uberLevel);
    out.set(etcpak.HEAPU8.subarray(output, output + rows * rowBytes), y * rowBytes);
  }
  etcpak._free(output);
  etcpak._free(input);
  return out;
}

/**
 * Write `rows` rows of `stride` pixels at `heap[o]`, their channels in `order`, from row `first`
 * counted from the picture's bottom. Pixels past its top or right edge repeat the edge.
 */
function putPixels(
  heap: Uint8Array,
  o: number,
  { data, width, height }: SourceImage,
  order: BlockCodec["order"],
  first: number,
  rows: number,
  stride: number,
): void {
  const red = order === "rgba" ? 0 : 2;
  const blue = 2 - red;
  for (let y = first; y < first + rows; y++) {
    const row = Math.max(height - 1 - y, 0) * width;
    for (let x = 0; x < stride; x++, o += 4) {
      const i = (row + Math.min(x, width - 1)) * 4;
      heap[o + red] = data[i]!;
      heap[o + 1] = data[i + 1]!;
      heap[o + blue] = data[i + 2]!;
      heap[o + 3] = data[i + 3]!;
    }
  }
}

function malloc(etcpak: Etcpak, bytes: number): number {
  const pointer = etcpak._malloc(bytes);
  if (pointer === 0) throw new Error(`the texture encoder has no memory for ${bytes} bytes`);
  return pointer;
}
