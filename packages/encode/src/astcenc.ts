import { TextureFormat } from "unity-asset-reader";
import type { EncodeOptions, SourceImage } from "./encode.js";
import { type Astcenc, malloc } from "./wasm.js";

/**
 * The width and height of a format's blocks, 16 bytes each. Unity's `ASTC_4x4` is 48 and holds
 * alpha too: the RGB and RGBA names are the same blocks, so both keep it.
 */
const BLOCK_SIZE: ReadonlyMap<number, number> = new Map([
  [TextureFormat.ASTC_RGB_4x4, 4],
  [TextureFormat.ASTC_RGB_5x5, 5],
  [TextureFormat.ASTC_RGB_6x6, 6],
  [TextureFormat.ASTC_RGB_8x8, 8],
  [TextureFormat.ASTC_RGB_10x10, 10],
  [TextureFormat.ASTC_RGB_12x12, 12],
  [TextureFormat.ASTC_RGBA_4x4, 4],
  [TextureFormat.ASTC_RGBA_5x5, 5],
  [TextureFormat.ASTC_RGBA_6x6, 6],
  [TextureFormat.ASTC_RGBA_8x8, 8],
  [TextureFormat.ASTC_RGBA_10x10, 10],
  [TextureFormat.ASTC_RGBA_12x12, 12],
]);

/** `quality` -> astc-encoder's ASTCENC_PRE_FAST, ASTCENC_PRE_MEDIUM and ASTCENC_PRE_THOROUGH. */
const PRESET = { fast: 10, normal: 60, best: 98 } as const;

/** Block rows per call into the WASM, so its heap stays small whatever the picture's height. */
const STRIP = 16;

/** Whether {@link encodeAstcenc} writes `format`. */
export function isAstcenc(format: number): boolean {
  return BLOCK_SIZE.has(format);
}

/** Encode a checked picture to an ASTC format, bottom row first. */
export function encodeAstcenc(
  astcenc: Astcenc,
  { data, width, height }: SourceImage,
  format: number,
  quality: NonNullable<EncodeOptions["quality"]>,
): Uint8Array {
  const size = BLOCK_SIZE.get(format)!;
  const rowBytes = Math.ceil(width / size) * 16;
  const out = new Uint8Array(Math.ceil(height / size) * rowBytes);

  const stride = width * 4;
  const strip = Math.min(STRIP * size, height);
  const outputBytes = Math.ceil(strip / size) * rowBytes;
  const input = malloc(astcenc, strip * stride);
  const output = malloc(astcenc, outputBytes);
  const context = astcenc._astc_open(size, size, PRESET[quality]);
  if (context === 0) throw new Error(`astc-encoder refused ${size} x ${size} blocks`);
  // `y` counts from the picture's bottom. astc-encoder pads the last blocks with the edge pixels.
  for (let y = 0; y < height; y += strip) {
    const rows = Math.min(strip, height - y);
    const heap = astcenc.HEAPU8;
    for (let row = 0; row < rows; row++) {
      const from = (height - 1 - y - row) * stride;
      heap.set(data.subarray(from, from + stride), input + row * stride);
    }
    const error = astcenc._astc_encode(context, input, width, rows, output, outputBytes);
    if (error !== 0) throw new Error(`astc-encoder failed with error ${error}`);
    const bytes = Math.ceil(rows / size) * rowBytes;
    // Read the heap again: encoding may have replaced it.
    out.set(astcenc.HEAPU8.subarray(output, output + bytes), (y / size) * rowBytes);
  }
  astcenc._astc_close(context);
  astcenc._free(output);
  astcenc._free(input);
  return out;
}
