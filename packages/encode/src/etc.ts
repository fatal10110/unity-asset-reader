import { TextureFormat } from "unity-asset-reader";
import type { SourceImage } from "./encode.js";
import type { EncoderName, Etcpak } from "./wasm.js";

/** `TextureFormat` value -> the function of wasm_bindings.cpp and the bytes per 4 x 4 block. */
const ETC: ReadonlyMap<number, readonly [encode: EncoderName, blockBytes: number]> = new Map([
  [TextureFormat.ETC_RGB4, ["_encode_etc1_rgb", 8]],
  [TextureFormat.ETC2_RGB, ["_encode_etc2_rgb", 8]],
  [TextureFormat.ETC2_RGBA8, ["_encode_etc2_rgba8", 16]],
]);

/** Block rows per call into the WASM, so its heap stays small whatever the picture's height. */
const STRIP = 16;

/** Whether {@link encodeEtc} writes `format`. */
export function isEtc(format: number): boolean {
  return ETC.has(format);
}

/** Encode a checked picture to an ETC format, bottom row first, padded with its edge pixels. */
export function encodeEtc(etcpak: Etcpak, image: SourceImage, format: number): Uint8Array {
  const [encode, blockBytes] = ETC.get(format)!;
  const blocksX = Math.ceil(image.width / 4);
  const blocksY = Math.ceil(image.height / 4);
  const rowBytes = blocksX * blockBytes;
  const out = new Uint8Array(blocksY * rowBytes);

  const strip = Math.min(STRIP, blocksY);
  const input = malloc(etcpak, strip * blocksX * 64); // 16 pixels of 4 bytes per block
  const output = malloc(etcpak, strip * rowBytes);
  for (let y = 0; y < blocksY; y += strip) {
    const rows = Math.min(strip, blocksY - y);
    putBgra(etcpak.HEAPU8, input, image, y * 4, rows * 4, blocksX * 4);
    etcpak[encode](input, output, rows * blocksX, blocksX * 4);
    out.set(etcpak.HEAPU8.subarray(output, output + rows * rowBytes), y * rowBytes);
  }
  etcpak._free(output);
  etcpak._free(input);
  return out;
}

/**
 * Write `rows` rows of `stride` pixels at `heap[o]`, B G R A as etcpak takes them, from row
 * `first` counted from the picture's bottom. Pixels past its top or right edge repeat the edge.
 */
function putBgra(
  heap: Uint8Array,
  o: number,
  { data, width, height }: SourceImage,
  first: number,
  rows: number,
  stride: number,
): void {
  for (let y = first; y < first + rows; y++) {
    const row = Math.max(height - 1 - y, 0) * width;
    for (let x = 0; x < stride; x++, o += 4) {
      const i = (row + Math.min(x, width - 1)) * 4;
      heap[o] = data[i + 2]!;
      heap[o + 1] = data[i + 1]!;
      heap[o + 2] = data[i]!;
      heap[o + 3] = data[i + 3]!;
    }
  }
}

function malloc(etcpak: Etcpak, bytes: number): number {
  const pointer = etcpak._malloc(bytes);
  if (pointer === 0) throw new Error(`the ETC encoder has no memory for ${bytes} bytes`);
  return pointer;
}
