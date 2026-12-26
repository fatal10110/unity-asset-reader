import { TextureFormat } from "unity-asset-reader";
import type { SourceImage } from "./encode.js";

/** Writes one row of RGBA pixels at `out[o]`. */
type PutRow = (out: Uint8Array, o: number, rgba: SourceImage["data"]) => void;

const R = 0;
const G = 1;
const B = 2;
const A = 3;

/** `TextureFormat` value -> bytes per pixel and the row writer: `convertPlain`, inverted. */
const PLAIN: ReadonlyMap<number, readonly [bytes: number, putRow: PutRow]> = new Map([
  [TextureFormat.Alpha8, channelBytes(A)],
  [TextureFormat.R8, channelBytes(R)],
  [TextureFormat.RG16, channelBytes(R, G)],
  [TextureFormat.RGB24, channelBytes(R, G, B)],
  [TextureFormat.BGR24, channelBytes(B, G, R)],
  [TextureFormat.RGBA32, channelBytes(R, G, B, A)],
  [TextureFormat.ARGB32, channelBytes(A, R, G, B)],
  [TextureFormat.BGRA32, channelBytes(B, G, R, A)],
  [TextureFormat.ARGB4444, channelNibbles(A, R, G, B)],
  [TextureFormat.RGBA4444, channelNibbles(R, G, B, A)],
  [TextureFormat.RGB565, [2, putRgb565]],
  [TextureFormat.YUY2, [2, putYuy2]],
]);

/** Whether {@link encodePlain} writes `format`. */
export function isPlain(format: number): boolean {
  return PLAIN.has(format);
}

/** Encode a checked picture to a plain format, bottom row first. */
export function encodePlain({ data, width, height }: SourceImage, format: number): Uint8Array {
  const [bytes, putRow] = PLAIN.get(format)!;
  const out = new Uint8Array(width * height * bytes);
  for (let y = 0; y < height; y++) {
    const from = (height - 1 - y) * width * 4;
    putRow(out, y * width * bytes, data.subarray(from, from + width * 4));
  }
  return out;
}

/** A format of one byte per channel, in this order. */
function channelBytes(...order: number[]): readonly [number, PutRow] {
  return [
    order.length,
    (out, o, rgba) => {
      for (let i = 0; i < rgba.length; i += 4) {
        for (const channel of order) out[o++] = rgba[i + channel]!;
      }
    },
  ];
}

/** A format of 4 bits per channel: a little-endian 16-bit word, the first channel on top. */
function channelNibbles(c0: number, c1: number, c2: number, c3: number): readonly [number, PutRow] {
  return [
    2,
    (out, o, rgba) => {
      for (let i = 0; i < rgba.length; i += 4) {
        out[o++] = (scale(rgba[i + c2]!, 15) << 4) | scale(rgba[i + c3]!, 15);
        out[o++] = (scale(rgba[i + c0]!, 15) << 4) | scale(rgba[i + c1]!, 15);
      }
    },
  ];
}

/** A little-endian 16-bit word, R in the top 5 bits. */
function putRgb565(out: Uint8Array, o: number, rgba: SourceImage["data"]): void {
  for (let i = 0; i < rgba.length; i += 4) {
    const word =
      (scale(rgba[i]!, 31) << 11) | (scale(rgba[i + 1]!, 63) << 5) | scale(rgba[i + 2]!, 31);
    out[o++] = word;
    out[o++] = word >> 8;
  }
}

/** Y0 U Y1 V per pixel pair, BT.601 video range, U and V of the pair's average colour. */
function putYuy2(out: Uint8Array, o: number, rgba: SourceImage["data"]): void {
  for (let i = 0; i < rgba.length; i += 8) {
    const r = (rgba[i]! + rgba[i + 4]!) / 2;
    const g = (rgba[i + 1]! + rgba[i + 5]!) / 2;
    const b = (rgba[i + 2]! + rgba[i + 6]!) / 2;
    out[o++] = luma(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!);
    out[o++] = Math.round(128 + (-37.797 * r - 74.203 * g + 112 * b) / 255);
    out[o++] = luma(rgba[i + 4]!, rgba[i + 5]!, rgba[i + 6]!);
    out[o++] = Math.round(128 + (112 * r - 93.786 * g - 18.214 * b) / 255);
  }
}

function luma(r: number, g: number, b: number): number {
  return Math.round(16 + (65.481 * r + 128.553 * g + 24.966 * b) / 255);
}

/** A byte as the nearest of `max + 1` even steps. */
function scale(byte: number, max: number): number {
  return Math.round((byte * max) / 255);
}
