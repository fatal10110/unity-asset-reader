import { TextureFormat, UnsupportedError } from "unity-asset-reader";
import { encodeEtcpak, isEtcpak, isQuality } from "./etcpak.js";
import { encodePlain, isPlain } from "./plain.js";
import { loadEtcpak } from "./wasm.js";

/** A picture to encode. The browser's `ImageData` and what `decodeTexture2D()` returns both fit. */
export interface SourceImage {
  /** 4 bytes per pixel, R G B A, `width * height * 4` bytes, top row first. */
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
}

/** Options of {@link encodeTexture}. */
export interface EncodeOptions {
  /**
   * BC7 only, the other formats have one speed. "fast" takes about half the time of "normal", the
   * default, and loses detail where a 4 x 4 block has several colours. "best" takes about five
   * times as long as "normal" and is a little closer to the picture.
   */
  quality?: "fast" | "normal" | "best";
}

/**
 * Encode a picture as the image data of a Texture2D: one mip level, in the byte layout Unity
 * stores, bottom row first. `decodeTexture2D()` of `unity-asset-reader-texture` reads it back.
 *
 * - Plain formats: Alpha8, R8, RG16, RGB24, BGR24, RGBA32, ARGB32, BGRA32, RGB565, ARGB4444,
 *   RGBA4444 and YUY2. Each channel is rounded to the format's nearest value; channels the format
 *   lacks are dropped. YUY2 also shares the colour of each two pixels side by side.
 * - ETC and BC formats, lossy, through etcpak: ETC_RGB4, ETC2_RGB, ETC2_RGBA8, DXT1, DXT5 and BC7.
 *   ETC_RGB4, ETC2_RGB and DXT1 ignore alpha: every pixel becomes opaque. A size that is not a
 *   multiple of 4 is padded by repeating the edge pixels. These need the WASM: Node.js loads it at
 *   the first call, a browser needs {@link initEncoder} first.
 *
 * The encoding itself blocks the thread. Run big pictures in a Worker.
 *
 * @param image the picture, which is not changed
 * @param format Unity's `TextureFormat` value
 * @param options the quality of BC7
 * @returns the bytes, a new array
 * @throws {UnsupportedError} for any other format, and for YUY2 of odd width
 * @throws {RangeError} when `width` or `height` is not a positive integer, or `data` is not
 *   `width * height * 4` bytes, or `quality` is not one of the three
 * @throws {Error} when an ETC or BC format needs the WASM and it cannot be loaded
 * @example
 * const bytes = await encodeTexture({ data: rgba, width, height }, TextureFormat.ETC2_RGBA8);
 */
export async function encodeTexture(
  image: SourceImage,
  format: number,
  options?: EncodeOptions,
): Promise<Uint8Array> {
  if (!isPlain(format) && !isEtcpak(format)) {
    throw new UnsupportedError("texture format", format, "encodeTexture cannot write it");
  }
  const { data, width, height } = image;
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
    throw new RangeError(`image size ${width} x ${height}: both must be positive integers`);
  }
  if (data.length !== width * height * 4) {
    throw new RangeError(
      `image data is ${data.length} bytes, ${width} x ${height} RGBA needs ${width * height * 4}`,
    );
  }
  const quality = options?.quality ?? "normal";
  if (!isQuality(quality)) {
    throw new RangeError(`quality ${quality}: must be "fast", "normal" or "best"`);
  }
  if (format === TextureFormat.YUY2 && width % 2 !== 0) {
    throw new UnsupportedError("YUY2 texture width", width, "YUY2 packs pixels in pairs");
  }
  if (isPlain(format)) return encodePlain(image, format);
  return encodeEtcpak(await loadEtcpak(), image, format, quality);
}
