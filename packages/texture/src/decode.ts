// Ported from AssetStudio.Utility/Texture2DConverter.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio.Utility/Texture2DExtensions.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from UnityPy/export/Texture2DConverter.py (MIT, © K0lb3)

import {
  decode_astc,
  decode_atc_rgb4,
  decode_atc_rgba8,
  decode_bc1,
  decode_bc3,
  decode_bc4,
  decode_bc5,
  decode_bc6,
  decode_bc7,
  decode_eacr,
  decode_eacr_signed,
  decode_eacrg,
  decode_eacrg_signed,
  decode_etc1,
  decode_etc2,
  decode_etc2a1,
  decode_etc2a8,
  decode_pvrtc,
  dispose,
  initialize,
  unpack_crunch,
  unpack_unity_crunch,
} from "texture2ddecoder-wasm";
import { BuildTarget, CorruptError, TextureFormat, UnsupportedError } from "unity-asset-reader";
import type { ObjectReader, Texture2DData } from "unity-asset-reader";
import { BYTES_PER_PIXEL, convertPlain, type RgbaImage } from "./convert.js";
import { deswizzle, refuseTiledPlatform, switchLayout, xbox360Swap } from "./platform.js";

/** Which Crunch variant a DXT1 or DXT5 Crunch texture holds; see {@link DecodeTexture2DOptions}. */
type Crunch = "unity" | "original";

/** The Texture2D fields {@link decodeTexture2D} reads, of which only four are required. */
type Texture2DInput = Pick<
  Texture2DData,
  "m_Width" | "m_Height" | "m_TextureFormat" | "imageData"
> &
  Partial<Texture2DData>;

/** Options of {@link decodeTexture2D}, for input that is not read from a bundle. */
export interface DecodeTexture2DOptions {
  /**
   * The Crunch variant of a `DXT1Crunched` or `DXT5Crunched` texture:
   * `"unity"`, Unity's own crunch (Unity 2017.3 and later), or `"original"`,
   * the original crunch (before 2017.3). Without it the variant follows from
   * the 2017.3 fields, as {@link decodeTexture2D} says; with it, those fields
   * are ignored. Other formats ignore it, except the ETC Crunch formats, which
   * only Unity's crunch has: `"original"` is an `UnsupportedError` for them.
   */
  crunch?: "unity" | "original";
  /**
   * The mip level to decode: 0, the default, is the full image; level `n` is
   * `max(1, floor(m_Width / 2^n))` by `max(1, floor(m_Height / 2^n))` pixels.
   * It must be below the texture's mip count: `m_MipCount`, or before Unity
   * 5.2 the full chain down to 1x1 when `m_MipMap` is set, and 1 without
   * either (so input built by hand sets `m_MipCount` to decode past level 0).
   * The levels are stored largest first, each at its own size: whole blocks
   * for a block format, and for PVRTC at least 2 x 2 blocks. Level 0 of a
   * PVRTC texture below that is decoded at its own size when `imageData` is
   * too short for 2 x 2 blocks.
   */
  mip?: number;
}

/** Where `initTexture` finds the WASM files; passed to `texture2ddecoder-wasm` as it is. */
export interface InitTextureOptions {
  /**
   * URL of the directory holding `texture2ddecoder.js` and `.wasm` (or of the
   * `.js` file). Browsers need it; Node finds the files itself and ignores it.
   */
  wasmPath?: string;
  /** Emscripten's `locateFile`, for the `.wasm` binary; overrides the default lookup. */
  locateFile?: (path: string, prefix: string) => string;
}

/**
 * Decode a Texture2D object, reusing the caller's pixels when supplied.
 * Internal: shared by `decodeSprite` and `decodeImage`, not a package export.
 *
 * @param reader the Texture2D object; its identity is the map key
 * @param decodedTextures caller-owned, top-row-first RGBA textures
 * @param loadDecoder loads the WASM decoder; called on a cache miss whose
 *   format needs it. Without it, such a texture needs {@link initTexture} first
 * @throws what `reader.read()`, `loadDecoder` and {@link decodeTexture2D} throw
 *   on a cache miss
 */
export async function decodeTextureObject(
  reader: ObjectReader,
  decodedTextures?: Map<ObjectReader, RgbaImage>,
  loadDecoder?: () => Promise<void>,
): Promise<RgbaImage> {
  const cached = decodedTextures?.get(reader);
  if (cached) return cached;
  const texture = reader.read<Texture2DData>();
  if (needsDecoder(texture.m_TextureFormat)) await loadDecoder?.();
  const image = await decodeTexture2D(texture);
  decodedTextures?.set(reader, image);
  return image;
}

type Decode = (data: Uint8Array, width: number, height: number) => Promise<Uint8Array | null>;

/** A block decoder and its block: width and height in pixels, and bytes per block. */
interface BlockCodec {
  decode: Decode;
  blockWidth: number;
  blockHeight: number;
  blockBytes: number;
}

const block4x4 = (decode: Decode, blockBytes: number): BlockCodec => ({
  decode,
  blockWidth: 4,
  blockHeight: 4,
  blockBytes,
});

const astc = (size: number): BlockCodec => ({
  decode: (data, width, height) => decode_astc(data, width, height, size, size),
  blockWidth: size,
  blockHeight: size,
  blockBytes: 16,
});

// PVRTC 2bpp packs 8x4 pixels into a 64-bit word, 4bpp 4x4.
const PVRTC_2BPP: BlockCodec = {
  decode: (data, width, height) => decode_pvrtc(data, width, height, true),
  blockWidth: 8,
  blockHeight: 4,
  blockBytes: 8,
};
const PVRTC_4BPP: BlockCodec = {
  decode: (data, width, height) => decode_pvrtc(data, width, height, false),
  blockWidth: 4,
  blockHeight: 4,
  blockBytes: 8,
};

/**
 * DXT3 (BC2): DXT5's colour block after 64 bits of explicit alpha, 4 bits a
 * pixel, first pixel lowest. `decode_bc3` gives the colour (both formats
 * decode it in 4-colour mode always); the alpha it derives is replaced.
 */
const decodeBc2: Decode = async (data, width, height) => {
  const out = await decode_bc3(data, width, height);
  if (out === null || out.length !== width * height * 4) return out; // the caller refuses it
  const blocksAcross = Math.ceil(width / 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const block = ((y >> 2) * blocksAcross + (x >> 2)) * 16;
      const pair = data[block + (y & 3) * 2 + ((x & 3) >> 1)]!;
      out[(y * width + x) * 4 + 3] = ((pair >> ((x & 1) * 4)) & 0xf) * 0x11;
    }
  }
  return out;
};

/**
 * Upstream's block branch of `DecodeTexture2D`: format -> decoder, and DXT3,
 * which AssetStudio skips and UnityPy decodes. Unity numbers from
 * `TextureFormat`, so 66-71 are the ASTC HDR formats (upstream's `R16_Alt` is
 * not ported, see #28).
 */
const BLOCK: ReadonlyMap<number, BlockCodec> = new Map([
  [TextureFormat.DXT1, block4x4(decode_bc1, 8)],
  [TextureFormat.DXT3, block4x4(decodeBc2, 16)],
  [TextureFormat.DXT5, block4x4(decode_bc3, 16)],
  [TextureFormat.BC4, block4x4(decode_bc4, 8)],
  [TextureFormat.BC5, block4x4(decode_bc5, 16)],
  [TextureFormat.BC6H, block4x4(decode_bc6, 16)],
  [TextureFormat.BC7, block4x4(decode_bc7, 16)],
  [TextureFormat.PVRTC_RGB2, PVRTC_2BPP],
  [TextureFormat.PVRTC_RGBA2, PVRTC_2BPP],
  [TextureFormat.PVRTC_RGB4, PVRTC_4BPP],
  [TextureFormat.PVRTC_RGBA4, PVRTC_4BPP],
  [TextureFormat.ETC_RGB4, block4x4(decode_etc1, 8)],
  [TextureFormat.ETC_RGB4_3DS, block4x4(decode_etc1, 8)],
  [TextureFormat.ATC_RGB4, block4x4(decode_atc_rgb4, 8)],
  [TextureFormat.ATC_RGBA8, block4x4(decode_atc_rgba8, 16)],
  [TextureFormat.EAC_R, block4x4(decode_eacr, 8)],
  [TextureFormat.EAC_R_SIGNED, block4x4(decode_eacr_signed, 8)],
  [TextureFormat.EAC_RG, block4x4(decode_eacrg, 16)],
  [TextureFormat.EAC_RG_SIGNED, block4x4(decode_eacrg_signed, 16)],
  [TextureFormat.ETC2_RGB, block4x4(decode_etc2, 8)],
  [TextureFormat.ETC2_RGBA1, block4x4(decode_etc2a1, 8)],
  [TextureFormat.ETC2_RGBA8, block4x4(decode_etc2a8, 16)],
  [TextureFormat.ETC_RGBA8_3DS, block4x4(decode_etc2a8, 16)],
  [TextureFormat.ASTC_RGB_4x4, astc(4)],
  [TextureFormat.ASTC_RGB_5x5, astc(5)],
  [TextureFormat.ASTC_RGB_6x6, astc(6)],
  [TextureFormat.ASTC_RGB_8x8, astc(8)],
  [TextureFormat.ASTC_RGB_10x10, astc(10)],
  [TextureFormat.ASTC_RGB_12x12, astc(12)],
  [TextureFormat.ASTC_RGBA_4x4, astc(4)],
  [TextureFormat.ASTC_RGBA_5x5, astc(5)],
  [TextureFormat.ASTC_RGBA_6x6, astc(6)],
  [TextureFormat.ASTC_RGBA_8x8, astc(8)],
  [TextureFormat.ASTC_RGBA_10x10, astc(10)],
  [TextureFormat.ASTC_RGBA_12x12, astc(12)],
  [TextureFormat.ASTC_HDR_4x4, astc(4)],
  [TextureFormat.ASTC_HDR_5x5, astc(5)],
  [TextureFormat.ASTC_HDR_6x6, astc(6)],
  [TextureFormat.ASTC_HDR_8x8, astc(8)],
  [TextureFormat.ASTC_HDR_10x10, astc(10)],
  [TextureFormat.ASTC_HDR_12x12, astc(12)],
]);

/** Crunch format -> the block format its unpacked data is in. */
const CRUNCHED: ReadonlyMap<number, number> = new Map<number, number>([
  [TextureFormat.DXT1Crunched, TextureFormat.DXT1],
  [TextureFormat.DXT5Crunched, TextureFormat.DXT5],
  [TextureFormat.ETC_RGB4Crunched, TextureFormat.ETC_RGB4],
  [TextureFormat.ETC2_RGBA8Crunched, TextureFormat.ETC2_RGBA8],
]);

/** Whether the WASM decoder decodes `format`: the block and Crunch formats. */
function needsDecoder(format: number): boolean {
  return BLOCK.has(format) || CRUNCHED.has(format);
}

/** `TextureFormat` value -> its name. Internal: for `imageInfo` too. */
export const FORMAT_NAMES: ReadonlyMap<number, string> = new Map(
  Object.entries(TextureFormat).map(([name, value]) => [value, name]),
);

const NOT_INITIALIZED =
  "decodeTexture2D: the texture decoder is not initialized - call `await initTexture()` " +
  "once before decoding a block-compressed or Crunch format";

/** Whether the decoder is loaded. {@link disposeTexture} replaces it, for a load it overtakes. */
let decoder = { initialized: false };

/**
 * Load the WASM block decoder. Call it once, and wait for it, before
 * {@link decodeTexture2D} of a block-compressed or Crunch format; later calls
 * return at once. The plain formats (RGBA32, RGB565, RHalf, ...) do not need
 * it. A passthrough to `texture2ddecoder-wasm`'s `initialize`.
 *
 * @param options where the WASM files are; browsers need `wasmPath`
 *   (`npx texture2ddecoder-copy-wasm public/wasm`, or a CDN URL), Node needs
 *   nothing
 * @throws {Error} from `texture2ddecoder-wasm` when the WASM files cannot be
 *   loaded; `initTexture` can then be called again
 * @example
 * await initTexture({ wasmPath: "/wasm" });
 */
export async function initTexture(options?: InitTextureOptions): Promise<void> {
  // Kept across the await: the decoder does not keep a module that disposeTexture() overtakes.
  const loading = decoder;
  await initialize(options);
  loading.initialized = true;
}

/**
 * Release the WASM block decoder and the memory it grew to, which otherwise stays for the page's
 * lifetime. Use this, not `dispose()` of `texture2ddecoder-wasm`, which it calls: that one alone
 * leaves this package taking the decoder for loaded. Without a loaded decoder it does nothing.
 *
 * Afterwards `decodeImage` and `images` load the decoder again when a texture needs it, in a
 * browser with their `wasmPath`; {@link decodeTexture2D} and the other low-level functions need
 * {@link initTexture} again.
 *
 * Wait for the decodes in progress first: one that still needs the decoder may reject.
 *
 * @example
 * const image = await decodeImage(asset, { wasmPath: "/wasm" });
 * disposeTexture();
 */
export function disposeTexture(): void {
  dispose();
  decoder = { initialized: false };
}

/**
 * {@link initTexture} with `options`, unless it has already finished: the
 * auto-init of the first decode that needs the decoder. Concurrent calls share
 * one load; when it fails, those waiting for it try with their own options, as
 * `initialize` does. Internal: for `decodeImage`.
 *
 * @throws what {@link initTexture} throws
 */
export async function ensureTexture(options?: InitTextureOptions): Promise<void> {
  // Again when disposeTexture() overtook the load: the caller is about to decode.
  while (!decoder.initialized) await initTexture(options);
}

/**
 * Decode one mip level of a Texture2D, the first unless `options.mip` names
 * another, to RGBA8, top row first, whatever its format: the plain formats in TS (`convertPlain`), the block and Crunch
 * formats - BC1-BC7, ETC1/ETC2/EAC, PVRTC, ASTC, ATC and Crunch - through
 * `texture2ddecoder-wasm`, which only they need {@link initTexture} for. Its
 * BGRA output is swapped to RGBA once (D5).
 *
 * Unity stores the rows bottom row first; they are flipped, so row 0 of the
 * result is the top of the image, as `ImageData` and image files expect
 * (upstream's `ConvertToImage(flip: true)`). `convertPlain`, the other public
 * producer of an `RgbaImage`, keeps the stored order instead.
 *
 * Console layouts are undone first, by `platform` (which `obj.read()` sets):
 * - **Xbox 360:** ARGB4444, RGB565, DXT1 and DXT5 store their 16-bit words
 *   big-endian, and are swapped back (upstream's `SwapBytesForXbox`). DXT3 is
 *   refused: no upstream has a byte order for it.
 * - **Switch:** a texture whose `m_PlatformBlob` gives more than one GOB per
 *   block is in the Tegra block-linear layout. It is deswizzled over its size
 *   padded to whole blocks of GOBs, decoded at that size and cropped back
 *   (UnityPy's `TextureSwizzler`; AssetStudio has no Switch path). RGB24 and
 *   BGR24 are stored as RGBA32 and BGRA32 there, and decoded as those.
 * - **PS4 and PS5:** refused with `UnsupportedError`. Their textures can be
 *   tiled, and no upstream detiles them yet (#130); decoding tiled data as
 *   linear would give a wrong image without an error.
 *
 * Without `platform` (an input not from `obj.read()`), the data is taken as
 * linear, as every other platform stores it.
 *
 * DXT1 and DXT5 Crunch come in two variants: upstream unpacks Unity's own
 * from Unity 2017.3 on, and the original crunch before. The Unity version is
 * not a Texture2D field, so the fields 2017.3 added stand in for it: a
 * texture with `m_DownscaleFallback` or `m_IsAlphaChannelOptional` is 2017.3
 * or later. Input built by hand, not read from a bundle, says which variant
 * it holds with `options.crunch` instead, which wins over the fields. The ETC
 * Crunch formats only exist in Unity's variant.
 *
 * Mip levels past the first (`options.mip`) are decoded for every format and
 * platform above except two, which give level 0 only: Switch and Xbox 360
 * textures, whose later levels' console layout no upstream reads. Those of a
 * Crunch texture need `texture2ddecoder-wasm` 1.3.0 or later.
 *
 * @param texture a Texture2D as `obj.read()` returns it, or one built by
 *   hand. Only `m_Width`, `m_Height`, `m_TextureFormat` and `imageData` are
 *   required (and `m_DownscaleFallback` / `m_IsAlphaChannelOptional` or
 *   `options.crunch` for DXT Crunch, `platform` and `m_PlatformBlob` for
 *   consoles, see above); they are checked at run time too, since
 *   `obj.read()`'s type is the caller's claim
 * @param options the mip level, and how to read input that is not from a
 *   bundle; see {@link DecodeTexture2DOptions}
 * @returns a new RGBA image of the level, `width * height * 4` bytes, top row
 *   first; `imageData` is not modified. A texture 0 pixels wide or high (such as a
 *   dynamic font's 0x0 "Font Texture", whose `imageData` is empty, #139) gives
 *   an empty image of its size, whatever its platform and `imageData`, if its
 *   format has a decoder: nothing is decoded, but a block or Crunch format
 *   still needs {@link initTexture}
 * @throws {TypeError} when `texture` is not a Texture2D with image data
 *   (`obj.read()`'s type is not checked): `m_Width`, `m_Height` or
 *   `m_TextureFormat` is not a number, `imageData` is not a `Uint8Array`, or
 *   `platform` / `m_PlatformBlob`, when present, is not a number /
 *   `Uint8Array`; the message names each. Also when `options` is not an
 *   object, `options.crunch` is neither `"unity"` nor `"original"`, or
 *   `options.mip` is not a number
 * @throws {RangeError} when `options.mip` is not a whole number from 0 to the
 *   mip count less 1
 * @throws {Error} for a block or Crunch format before {@link initTexture} has finished,
 *   and for a mip level past the first of a Crunch texture when the installed
 *   `texture2ddecoder-wasm` is older than 1.3.0 and unpacks level 0 instead
 * @throws {UnsupportedError} for a format with no decoder here (ARGBFloat,
 *   RGBFloat, the signed plain formats, and values `TextureFormat` does not
 *   name); for a Switch-swizzled texture, also a format with no known Switch
 *   layout (Crunch, DXT3, ETC, PVRTC, ASTC HDR, ...) or more than 32 GOBs per
 *   block; for an Xbox 360 DXT3 texture (kind `"Xbox 360 texture format"`);
 *   and for any PS4 or PS5 texture (kind `"texture platform"`). For a texture
 *   0 pixels wide or high only the format refusals apply (a format with no
 *   decoder, YUY2 of odd width), not the console ones: it has no pixels to
 *   lay out (#139). Also for an ETC Crunch format with `options.crunch` set to
 *   `"original"` (kind `"texture format"`): the original crunch has no ETC
 *   formats. And for a mip level past the first of a Switch or Xbox 360
 *   texture (kind `"texture platform"`)
 * @throws {CorruptError} when the image data is shorter than the first level
 *   needs (for Switch, the padded level), or than the levels up to and
 *   including `options.mip`; when the Crunch data does not unpack, has no
 *   level `options.mip`, or is of another size or format than the texture;
 *   when the block decoder refuses the data (such as PVRTC whose block counts
 *   are not powers of two), or the size is not a non-negative integer
 * @example
 * await initTexture();
 * const { data, width, height } = await decodeTexture2D(obj.read());
 */
export async function decodeTexture2D(
  texture: Texture2DData,
  options?: DecodeTexture2DOptions,
): Promise<RgbaImage>;
/**
 * Decode a Texture2D built by hand, such as raw texture data from outside a
 * bundle, to RGBA8. The same as the signature above, which `obj.read()` needs
 * to infer its type: only `m_Width`, `m_Height`, `m_TextureFormat` and
 * `imageData` are required, every other Texture2D field may be left out, and
 * the same errors are thrown.
 *
 * @param texture the four required fields, and any other Texture2D field
 * @param options the mip level, and the Crunch variant of DXT Crunch data;
 *   see {@link DecodeTexture2DOptions}
 * @returns a new RGBA image, `width * height * 4` bytes, top row first
 * @example
 * await initTexture();
 * // Raw DXT1 data, 4 x 4 pixels:
 * const { data } = await decodeTexture2D({
 *   m_Width: 4,
 *   m_Height: 4,
 *   m_TextureFormat: TextureFormat.DXT1,
 *   imageData: new Uint8Array(8),
 * });
 * // Crunch data from a Unity 2017.1 project, which has none of the 2017.3 fields:
 * await decodeTexture2D(crunched, { crunch: "original" });
 * // Level 2 of raw RGBA32 data with three levels, 8 x 8, 4 x 4 and 2 x 2:
 * await decodeTexture2D({ ...rgba, m_MipCount: 3 }, { mip: 2 });
 */
export async function decodeTexture2D(
  texture: Pick<Texture2DData, "m_Width" | "m_Height" | "m_TextureFormat" | "imageData"> &
    Partial<Texture2DData>,
  options?: DecodeTexture2DOptions,
): Promise<RgbaImage>;
export async function decodeTexture2D(
  texture: Texture2DInput,
  options: DecodeTexture2DOptions = {},
): Promise<RgbaImage> {
  checkInput(texture);
  const { crunch, mip } = checkOptions(texture.m_TextureFormat, options);
  const { m_Width: width, m_Height: height, m_TextureFormat: format } = texture;
  if (!decoder.initialized && needsDecoder(format)) throw new Error(NOT_INITIALIZED);
  if (!Number.isInteger(width) || width < 0 || !Number.isInteger(height) || height < 0) {
    throw new CorruptError(`texture size ${width} x ${height} is not a non-negative integer size`);
  }
  const mipCount = mipCountOf(texture);
  if (mip > 0 && mip >= mipCount) {
    throw new RangeError(
      `decodeTexture2D: options.mip is ${mip}, but the texture has ${mipCount} mip ` +
        `level${mipCount === 1 ? "" : "s"}`,
    );
  }
  // No pixels: no layout to undo or refuse, nothing to decode (#139). A format
  // with no decoder is still refused (R9): `plain` checks it, at no cost here.
  if (width === 0 || height === 0) {
    if (!needsDecoder(format)) plain(texture.imageData, width, height, format);
    return { data: new Uint8Array(0), width: side(width, mip), height: side(height, mip) };
  }
  const platform = texture.platform ?? BuildTarget.UnknownPlatform;
  refuseTiledPlatform(platform);
  if (mip > 0) refuseLevel(platform);
  // Upstream's order: the Xbox swap, then (UnityPy) the Switch deswizzle, then decode.
  const data = xbox360Swap(texture.imageData, platform, format);
  const layout =
    mip > 0 ? undefined : switchLayout(platform, texture.m_PlatformBlob, format, width, height);
  let image: RgbaImage;
  if (mip > 0 && CRUNCHED.has(format)) {
    image = await decodeCrunchLevel(texture, crunch, width, height, mip);
  } else if (mip > 0 || storedPadded(format, data, width, height)) {
    image = await decodeLevel(texture, format, data, width, height, mip);
  } else if (layout === undefined) {
    image = await decodeLinear(texture, crunch, format, data, width, height);
  } else {
    const { paddedWidth, paddedHeight } = layout;
    const linear = deswizzle(data, layout);
    const padded = await decodeLinear(
      texture,
      crunch,
      layout.format,
      linear,
      paddedWidth,
      paddedHeight,
    );
    image = crop(padded, width, height);
  }
  flipRows(image);
  return image;
}

/**
 * The first level of `data`, stored linear, to RGBA8 with the rows as
 * stored: `convertPlain`, or the WASM decoder and the BGRA -> RGBA swap.
 * `decodeLevel` passes one level as `data`, never Crunch.
 */
async function decodeLinear(
  texture: Texture2DInput,
  crunch: Crunch | undefined,
  format: number,
  data: Uint8Array,
  width: number,
  height: number,
): Promise<RgbaImage> {
  const unpackedFormat = CRUNCHED.get(format);
  const codec = BLOCK.get(unpackedFormat ?? format);
  if (codec === undefined) return plain(data, width, height, format);

  // Crunch is neither byte-swapped nor swizzled, so its data is `imageData`.
  const blocks = unpackedFormat === undefined ? data : await unpack(texture, crunch, 0);
  const need =
    Math.ceil(width / codec.blockWidth) * Math.ceil(height / codec.blockHeight) * codec.blockBytes;
  if (blocks.length < need) {
    throw new CorruptError(
      `${describe(format)} image data${unpackedFormat === undefined ? "" : " (unpacked)"} is ` +
        `${blocks.length} bytes, ${width} x ${height} needs ${need}`,
    );
  }

  // Only the first level: the binding copies its input byte by byte.
  const out = await codec.decode(blocks.subarray(0, need), width, height);
  if (out === null || out.length !== width * height * 4) {
    throw new CorruptError(
      `texture2ddecoder-wasm could not decode ${describe(format)} at ${width} x ${height} ` +
        `(${out === null ? "no output" : `${out.length} bytes out`})`,
    );
  }
  // BGRA -> RGBA, in place: the decoder's output is a fresh array.
  for (let i = 0; i < out.length; i += 4) {
    const b = out[i]!;
    out[i] = out[i + 2]!;
    out[i + 2] = b;
  }
  return { data: out, width, height };
}

/**
 * Whether level 0 is PVRTC below 2 x 2 blocks and `data` holds the 2 x 2 blocks
 * it is stored as, so `decodeLevel` reads it as it reads a later level (#441).
 * Data too short for that is decoded at the texture's own size, as upstream does.
 */
function storedPadded(format: number, data: Uint8Array, width: number, height: number): boolean {
  if (!isPvrtc(BLOCK.get(format))) return false;
  const level = levelLayout(format, width, height, 0);
  return (level.storedWidth > width || level.storedHeight > height) && data.length >= level.bytes;
}

function isPvrtc(codec: BlockCodec | undefined): boolean {
  return codec === PVRTC_2BPP || codec === PVRTC_4BPP;
}

/**
 * Level `mip` of linear `data`, never Crunch, with the rows as stored: the levels
 * before it are skipped, each at its own stored size, and a level stored
 * larger than it is (PVRTC) is decoded at that size and cropped.
 */
async function decodeLevel(
  texture: Texture2DInput,
  format: number,
  data: Uint8Array,
  width: number,
  height: number,
  mip: number,
): Promise<RgbaImage> {
  let offset = 0;
  for (let n = 0; n < mip; n++) offset += levelLayout(format, width, height, n).bytes;
  const level = levelLayout(format, width, height, mip);
  const end = offset + level.bytes;
  if (data.length < end) {
    throw new CorruptError(
      `${describe(format)} image data is ${data.length} bytes, mip level ${mip} ` +
        `(${level.width} x ${level.height}) of ${width} x ${height} ends at byte ${end}`,
    );
  }
  const stored = await decodeLinear(
    texture,
    undefined,
    format,
    data.subarray(offset, end),
    level.storedWidth,
    level.storedHeight,
  );
  // In stored order the level's pixels are the first rows and columns.
  return crop(stored, level.width, level.height);
}

/**
 * Level `mip`, past the first, of a Crunch texture, with the rows as stored:
 * the unpacker picks the level, so no offset is worked out here.
 */
async function decodeCrunchLevel(
  texture: Texture2DInput,
  crunch: Crunch | undefined,
  width: number,
  height: number,
  mip: number,
): Promise<RgbaImage> {
  const format = CRUNCHED.get(texture.m_TextureFormat)!;
  const level = levelLayout(format, width, height, mip);
  const blocks = await unpack(texture, crunch, mip);
  if (blocks.length !== level.bytes) {
    // ponytail: a decoder before 1.3.0 ignores the level and unpacks level 0. Its size gives
    // that away, except where both levels are one block (a texture up to 4 x 4); a dependency
    // range from 1.3.0 on rules the old decoder out. The file has the texture's size (unpack),
    // so a decoder that takes a level gives the level's bytes.
    throw new Error(
      `${describe(texture.m_TextureFormat)} mip level ${mip} (${level.width} x ${level.height}) ` +
        `unpacked to ${blocks.length} bytes, expected ${level.bytes}: texture2ddecoder-wasm ` +
        "before 1.3.0 unpacks level 0 for every level; install 1.3.0 or later",
    );
  }
  return decodeLinear(texture, undefined, format, blocks, level.width, level.height);
}

/** One mip level: its size in pixels, the size it is stored at, and its bytes. */
export interface LevelLayout {
  width: number;
  height: number;
  storedWidth: number;
  storedHeight: number;
  bytes: number;
}

/**
 * Level `n` of a `width x height` texture in `format` (not Crunch): each side
 * halved `n` times, down to 1. A block format stores whole blocks; PVRTC at
 * least 2 x 2 of them, so 8 x 8 pixels at 4 bpp and 16 x 8 at 2 bpp (the
 * PVRTC1 size rule, which the PVRTC fixtures' `m_CompleteImageSize` follows).
 * Internal: for `layers.ts` too.
 *
 * @throws {UnsupportedError} for a format with no decoder here
 */
export function levelLayout(format: number, width: number, height: number, n: number): LevelLayout {
  const w = side(width, n);
  const h = side(height, n);
  const codec = BLOCK.get(format);
  if (codec === undefined) {
    const bpp = BYTES_PER_PIXEL.get(format);
    if (bpp === undefined) throw noDecoder(format);
    return { width: w, height: h, storedWidth: w, storedHeight: h, bytes: w * h * bpp };
  }
  const pvrtc = isPvrtc(codec);
  const storedWidth = pvrtc ? Math.max(w, 2 * codec.blockWidth) : w;
  const storedHeight = pvrtc ? Math.max(h, 2 * codec.blockHeight) : h;
  const bytes =
    Math.ceil(storedWidth / codec.blockWidth) *
    Math.ceil(storedHeight / codec.blockHeight) *
    codec.blockBytes;
  return { width: w, height: h, storedWidth, storedHeight, bytes };
}

/** A side of level `n`: halved `n` times, rounding down, but not below 1 (0 stays 0). */
function side(size: number, n: number): number {
  return size === 0 ? 0 : Math.max(1, Math.floor(size / 2 ** n));
}

/**
 * The mip levels a Texture2D stores: `m_MipCount` (Unity 5.2+); before 5.2
 * the full chain down to 1x1 when `m_MipMap` is set, and 1 otherwise.
 * Internal: for `imageInfo` and `layers.ts` too.
 */
export function mipCountOf(
  texture: Pick<Texture2DData, "m_Width" | "m_Height"> & Partial<Texture2DData>,
): number {
  if (typeof texture.m_MipCount === "number") return texture.m_MipCount;
  // 5.2: the m_MipMap flag became a count; a mipmapped texture before has
  // every level down to 1x1.
  return texture.m_MipMap === true
    ? Math.floor(Math.log2(Math.max(texture.m_Width, texture.m_Height, 1))) + 1
    : 1;
}

/** Refuse a mip level past the first where only the first can be read. */
function refuseLevel(platform: number): void {
  if (platform === BuildTarget.Switch || platform === BuildTarget.XBOX360) {
    throw new UnsupportedError(
      "texture platform",
      platform,
      `mip levels past the first of a ${
        platform === BuildTarget.Switch ? "Switch" : "Xbox 360"
      } texture: no upstream reads their console layout`,
    );
  }
}

/** The top-left `width x height` of a padded image, as UnityPy crops a Switch texture. */
function crop(image: RgbaImage, width: number, height: number): RgbaImage {
  if (image.width === width && image.height === height) return image;
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const from = y * image.width * 4;
    out.set(image.data.subarray(from, from + width * 4), y * width * 4);
  }
  return { data: out, width, height };
}

/** Reverse the order of the rows, in place: Unity's bottom-up rows to top-down. */
function flipRows({ data, width, height }: RgbaImage): void {
  const stride = width * 4;
  const row = new Uint8Array(stride);
  for (let top = 0, bottom = height - 1; top < bottom; top++, bottom--) {
    const a = top * stride;
    const b = bottom * stride;
    row.set(data.subarray(a, a + stride));
    data.copyWithin(a, b, b + stride);
    data.set(row, b);
  }
}

/**
 * `obj.read()` is typed by its caller, not checked, so a non-Texture2D can
 * get here; name what is missing rather than decode `undefined`.
 */
function checkInput(texture: unknown): asserts texture is Texture2DInput {
  if (typeof texture !== "object" || texture === null) {
    throw new TypeError(`decodeTexture2D: expected a Texture2D object, got ${texture}`);
  }
  const input = texture as Record<string, unknown>;
  const problems = (["m_Width", "m_Height", "m_TextureFormat"] as const)
    .filter((key) => typeof input[key] !== "number")
    .map((key) => `${key} must be a number (${got(input[key])})`);
  if (!(input.imageData instanceof Uint8Array)) {
    problems.push(`imageData must be a Uint8Array (${got(input.imageData)})`);
  }
  // Optional: a hand-built input may leave them out, but not get them wrong.
  if (input.platform !== undefined && typeof input.platform !== "number") {
    problems.push(`platform must be a number (${got(input.platform)})`);
  }
  if (input.m_PlatformBlob !== undefined && !(input.m_PlatformBlob instanceof Uint8Array)) {
    problems.push(`m_PlatformBlob must be a Uint8Array (${got(input.m_PlatformBlob)})`);
  }
  if (problems.length > 0) {
    throw new TypeError(`decodeTexture2D: not a Texture2D with image data: ${problems.join(", ")}`);
  }
}

/**
 * `options` is the caller's claim too; return its `crunch` and `mip` (0 when
 * left out), refusing an ETC Crunch format read as the original crunch, which
 * never had ETC. The mip count is checked later, once the size is known.
 */
function checkOptions(
  format: number,
  options: unknown,
): { crunch: Crunch | undefined; mip: number } {
  if (typeof options !== "object" || options === null) {
    throw new TypeError(`decodeTexture2D: options must be an object (${got(options)})`);
  }
  const { crunch, mip = 0 } = options as { crunch?: unknown; mip?: unknown };
  if (typeof mip !== "number") {
    throw new TypeError(`decodeTexture2D: options.mip must be a number (${got(mip)})`);
  }
  if (!Number.isInteger(mip) || mip < 0) {
    throw new RangeError(`decodeTexture2D: options.mip must be a whole number from 0 (${mip})`);
  }
  if (crunch === undefined) return { crunch: undefined, mip };
  if (crunch !== "unity" && crunch !== "original") {
    throw new TypeError(
      `decodeTexture2D: options.crunch must be "unity" or "original" (${
        typeof crunch === "string" ? JSON.stringify(crunch) : got(crunch)
      })`,
    );
  }
  if (crunch === "original" && UNITY_ONLY_CRUNCH.has(format)) {
    throw new UnsupportedError(
      "texture format",
      format,
      `${describe(format)} exists only in Unity's Crunch, not the original one options.crunch names`,
    );
  }
  return { crunch, mip };
}

/** `"missing"`, a class name such as `"Array"`, or a `typeof` such as `"string"`. */
function got(value: unknown): string {
  if (value === undefined || value === null) return "missing";
  if (typeof value !== "object") return typeof value;
  return (value as { constructor?: { name?: string } }).constructor?.name ?? "object";
}

/** `convertPlain`, with its "not a plain format" turned into "no decoder at all". */
function plain(data: Uint8Array, width: number, height: number, format: number): RgbaImage {
  try {
    return convertPlain(data, width, height, format);
  } catch (error) {
    if (error instanceof UnsupportedError && error.kind === "texture format")
      throw noDecoder(format);
    throw error;
  }
}

/** The refusal of a format neither the block decoder nor `convertPlain` knows. */
function noDecoder(format: number): UnsupportedError {
  const name = FORMAT_NAMES.get(format) ?? "unknown";
  return new UnsupportedError("texture format", format, `${name}: no decoder for it`);
}

/** Upstream `UnpackCrunch`, which unpacks level 0 only: level `mip` of a Crunch texture, as blocks. */
async function unpack(
  texture: Texture2DInput,
  crunch: Crunch | undefined,
  mip: number,
): Promise<Uint8Array> {
  const format = texture.m_TextureFormat;
  checkCrunchHeader(texture);
  const unity =
    crunch === undefined
      ? UNITY_ONLY_CRUNCH.has(format) ||
        // Unity 2017.3+, see decodeTexture2D.
        texture.m_DownscaleFallback !== undefined ||
        texture.m_IsAlphaChannelOptional !== undefined
      : crunch === "unity";
  const out = await (unity ? unpack_unity_crunch : unpack_crunch)(texture.imageData, mip);
  if (out === null) {
    throw new CorruptError(
      `${describe(format)} image data (${texture.imageData.length} bytes) does not unpack as ` +
        `${unity ? "Unity's" : "the original (pre-2017.3)"} Crunch` +
        (mip > 0 ? `, or has no mip level ${mip}` : ""),
    );
  }
  return out;
}

/** The names of `crn_format`, a Crunch file's own format number, in both crunch versions. */
const CRN_FORMATS: readonly string[] = [
  "DXT1",
  "DXT3",
  "DXT5",
  "DXT5_CCxY",
  "DXT5_xGxR",
  "DXT5_xGBR",
  "DXT5_AGBR",
  "DXN_XY",
  "DXN_YX",
  "DXT5A",
  "ETC1",
  "ETC2",
  "ETC2A",
  "ETC1S",
  "ETC2AS",
];

/**
 * Crunch format -> the `crn_format`s that unpack to its block format. The
 * fixtures have the first of each; the others hold the same blocks (DXT5 with
 * its channels swapped, ETC1 without subblocks).
 */
const CRN_FORMATS_OF: ReadonlyMap<number, readonly string[]> = new Map([
  [TextureFormat.DXT1Crunched, ["DXT1"]],
  [TextureFormat.DXT5Crunched, ["DXT5", "DXT5_CCxY", "DXT5_xGxR", "DXT5_xGBR", "DXT5_AGBR"]],
  [TextureFormat.ETC_RGB4Crunched, ["ETC1", "ETC2", "ETC1S"]],
  [TextureFormat.ETC2_RGBA8Crunched, ["ETC2A", "ETC2AS"]],
]);

/**
 * Refuse a Crunch file of another size or format than its texture, which
 * unpacks to a scrambled image (#489). AssetStudio does not check this. Data
 * that does not start as a Crunch file is left to the unpacker, which refuses it.
 */
function checkCrunchHeader(texture: Texture2DInput): void {
  const { m_TextureFormat: format, m_Width, m_Height, imageData } = texture;
  // crn_header: "Hx", then big-endian the width at 12 and the height at 14; the format at 18.
  if (imageData.length < 19 || imageData[0] !== 0x48 || imageData[1] !== 0x78) return;
  const width = (imageData[12]! << 8) | imageData[13]!;
  const height = (imageData[14]! << 8) | imageData[15]!;
  const found = CRN_FORMATS[imageData[18]!] ?? `format ${imageData[18]!}`;
  if (
    width !== m_Width ||
    height !== m_Height ||
    CRN_FORMATS_OF.get(format)?.includes(found) !== true
  ) {
    throw new CorruptError(
      `${describe(format)} texture of ${m_Width} x ${m_Height} holds a Crunch file of ` +
        `${width} x ${height} in ${found}`,
    );
  }
}

/** The Crunch formats only Unity's crunch (2017.3+) has. */
const UNITY_ONLY_CRUNCH: ReadonlySet<number> = new Set([
  TextureFormat.ETC_RGB4Crunched,
  TextureFormat.ETC2_RGBA8Crunched,
]);

/** `"DXT1 (10)"`, or the bare number for a value `TextureFormat` does not name. */
function describe(format: number): string {
  const name = FORMAT_NAMES.get(format);
  return name === undefined ? String(format) : `${name} (${format})`;
}
