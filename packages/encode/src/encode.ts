import { TextureFormat, UnsupportedError } from "unity-asset-reader";
import { encodeEtc, isEtc } from "./etc.js";
import { encodePlain, isPlain } from "./plain.js";
import { loadEtcpak } from "./wasm.js";

/** A picture to encode. The browser's `ImageData` and what `decodeTexture2D()` returns both fit. */
export interface SourceImage {
  /** 4 bytes per pixel, R G B A, `width * height * 4` bytes, top row first. */
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Encode a picture as the image data of a Texture2D: one mip level, in the byte layout Unity
 * stores, bottom row first. `decodeTexture2D()` of `unity-asset-reader-texture` reads it back.
 *
 * - Plain formats: Alpha8, R8, RG16, RGB24, BGR24, RGBA32, ARGB32, BGRA32, RGB565, ARGB4444,
 *   RGBA4444 and YUY2. Each channel is rounded to the format's nearest value; channels the format
 *   lacks are dropped. YUY2 also shares the colour of each two pixels side by side.
 * - ETC formats: ETC_RGB4, ETC2_RGB and ETC2_RGBA8, lossy, through etcpak. The two RGB formats
 *   ignore alpha. A size that is not a multiple of 4 is padded by repeating the edge pixels. These
 *   need the WASM: Node.js loads it at the first call, a browser needs {@link initEncoder} first.
 *
 * The encoding itself blocks the thread. Run big pictures in a Worker.
 *
 * @param image the picture, which is not changed
 * @param format Unity's `TextureFormat` value
 * @returns the bytes, a new array
 * @throws {UnsupportedError} for any other format, and for YUY2 of odd width
 * @throws {RangeError} when `width` or `height` is not a positive integer, or `data` is not
 *   `width * height * 4` bytes
 * @throws {Error} when an ETC format needs the WASM and it cannot be loaded
 * @example
 * const bytes = await encodeTexture({ data: rgba, width, height }, TextureFormat.ETC2_RGBA8);
 */
export async function encodeTexture(image: SourceImage, format: number): Promise<Uint8Array> {
  if (!isPlain(format) && !isEtc(format)) {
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
  if (format === TextureFormat.YUY2 && width % 2 !== 0) {
    throw new UnsupportedError("YUY2 texture width", width, "YUY2 packs pixels in pairs");
  }
  if (isPlain(format)) return encodePlain(image, format);
  return encodeEtc(await loadEtcpak(), image, format);
}
