import { readTexture2D } from "unity-asset-reader";
import type {
  Asset,
  BuildTarget,
  Env,
  Failure,
  FailureWhere,
  ObjectReader,
  OnError,
  Rectf,
  Vector2,
  Vector4,
} from "unity-asset-reader";
import { decodeTextureObject, ensureTexture, FORMAT_NAMES, mipCountOf } from "./decode.js";
import type { RgbaImage } from "./convert.js";
import { cutLocated, locateSprite, packedSprites, spriteSize, spriteTexture } from "./sprite.js";
import type { DecodeSpriteOptions, PackedSprite, SpriteLocation } from "./sprite.js";
import { TextureCache } from "./texture-cache.js";

// ES2020 has no timers or clock in its lib, and this package takes no DOM or
// Node types (R4); every browser, Worker and Node.js has these.
declare const setTimeout: (callback: () => void, ms: number) => unknown;
declare const performance: { now(): number };

/**
 * How long {@link images} goes on, in milliseconds, before it gives the event
 * loop a turn: half a frame at 60 Hz. Not a turn per image, as browsers make
 * nested zero timeouts wait 4 ms each.
 */
const TURN_MS = 8;

/** An asset {@link isImage} accepts: a Texture2D or a Sprite. */
export type ImageAsset = Asset<"Texture2D" | "Sprite">;

/**
 * How a texture format stores its pixels, by format family: `"none"` for the
 * uncompressed formats (RGBA32, RGB565, RHalf, ...), `"bc"` for DXT1-DXT5 and
 * BC4-BC7, `"etc"` / `"etc2"` / `"eac"` / `"pvrtc"` / `"atc"` / `"astc"` for
 * the formats of those names, `"crunch"` for the four `*Crunched` formats,
 * and `"unknown"` for a value `TextureFormat` does not name.
 */
export type ImageCompression =
  | "none"
  | "bc"
  | "etc"
  | "etc2"
  | "eac"
  | "pvrtc"
  | "atc"
  | "astc"
  | "crunch"
  | "unknown";

/**
 * The fields every {@link ImageInfo} has. A {@link PackedSprite} has no object
 * of its own: its `name` is its `spriteName`, its `path` is `undefined`, and
 * its `pathId` and `file` are its atlas'.
 */
interface ImageInfoFields {
  /** The asset's `name` (`m_Name`). */
  name: string;
  /** The asset's container path (`m_Container`), or `undefined`. */
  path: string | undefined;
  /** The asset's path id; for a packed sprite, its atlas'. */
  pathId: bigint;
  /** The SerializedFile holding the asset (for a packed sprite, its atlas). */
  file: string;
  /**
   * Pixels across: `m_Width` for a Texture2D; for a Sprite, the width of what
   * `decodeImage` cuts out (its `textureRect` widened to whole pixels, and
   * turned back when it was packed with `Rotate90`).
   */
  width: number;
  /** Pixels down, as {@link width}. */
  height: number;
  /**
   * `m_TextureFormat`, a `TextureFormat` value, as the file holds it (so also
   * a value `TextureFormat` does not name). A Sprite's fields from here on are
   * those of its texture, whose pixels it is cut from.
   */
  format: number;
  /** The `TextureFormat` name of {@link format} (`"DXT5"`), or `"unknown"`. */
  formatName: string;
  /** How {@link format} stores its pixels. */
  compression: ImageCompression;
  /**
   * Mip levels stored: `m_MipCount` (Unity 5.2+); before 5.2 the full chain
   * down to 1x1 when `m_MipMap` is set, and 1 otherwise.
   */
  mipCount: number;
  /** `m_IsReadable` (Unity 2.6+): whether scripts can read the pixels at run time. */
  readable: boolean;
  /**
   * `m_ColorSpace` (Unity 3.5+): 1 is `"srgb"` and 0 `"linear"` (the importer's
   * "sRGB (Color Texture)" box). `"srgb"` before 3.5, which had no linear
   * textures.
   */
  colorSpace: "srgb" | "linear";
  /** `m_TextureSettings.m_FilterMode`, Unity's `FilterMode`: 0 Point, 1 Bilinear, 2 Trilinear. */
  filterMode: number;
  /**
   * Unity's `TextureWrapMode` per axis (0 Repeat, 1 Clamp, 2 Mirror, 3
   * MirrorOnce): `m_TextureSettings.m_WrapU`/`V`/`W` from Unity 2017.1, and its
   * one `m_WrapMode` for all three before.
   */
  wrapMode: { u: number; v: number; w: number };
  /** The platform the file was built for (`m_TargetPlatform`). */
  platform: BuildTarget;
  /**
   * Bytes of encoded image data, every mip level: of `image data`, or, when
   * {@link streamed}, `m_StreamData.size`.
   */
  encodedSize: number;
  /**
   * Whether the image data is in a resource file (a `.resS`) rather than the
   * object: `image data` is empty and `m_StreamData.path` names a file.
   * Decoding then needs that file loaded too.
   */
  streamed: boolean;
}

/** {@link ImageInfo} of a Texture2D. */
export interface TextureImageInfo extends ImageInfoFields {
  kind: "Texture2D";
}

/** {@link ImageInfo} of a Sprite. */
export interface SpriteImageInfo extends ImageInfoFields {
  kind: "Sprite";
  sprite: SpriteInfo;
}

/** What a Sprite adds to its {@link ImageInfo}. */
export interface SpriteInfo {
  /** `m_Rect`: the sprite's area in its source texture, in pixels from the bottom-left corner. */
  rect: Rectf;
  /**
   * `textureRect` of the render data the pixels are cut by: its atlas entry,
   * or its own `m_RD`. The sprite's area in {@link texture}, in pixels from
   * the bottom-left corner; for a variant atlas (a `downscaleMultiplier`
   * other than 1), in that texture resized by 1 / `downscaleMultiplier`.
   */
  textureRect: Rectf;
  /** `m_Pivot` (Unity 5.4.1p3+), as a fraction of `rect`; the centre (0.5, 0.5) before. */
  pivot: Vector2;
  /** `m_Border` (Unity 4.5+): the 9-slice border, left (x), bottom (y), right (z), top (w). */
  border: Vector4 | undefined;
  /** `m_PixelsToUnits`: pixels per world unit. */
  pixelsPerUnit: number;
  /** Bit 0 of `settingsRaw`: whether a packer placed it (an atlas or legacy packing tag). */
  packed: boolean;
  /** Bit 1 of `settingsRaw`: packed on its mesh's outline (`"tight"`) or its rectangle. */
  packingMode: "tight" | "rectangle";
  /**
   * Bits 2-5 of `settingsRaw`: how the packer turned it, a
   * `SpritePackingRotation` value; `decodeImage` turns it back.
   */
  rotation: number;
  /**
   * `m_Name` of the SpriteAtlas it is packed into, when that atlas is loaded;
   * always set for a {@link PackedSprite}.
   */
  atlas: string | undefined;
  /** The texture it is cut from. */
  texture: TextureImageInfo;
}

/**
 * What {@link imageInfo} tells about an image asset, without decoding it;
 * `kind` tells a Texture2D's from a Sprite's.
 */
export type ImageInfo = TextureImageInfo | SpriteImageInfo;

/**
 * An image asset decoded by {@link decodeImage}: its {@link ImageInfo} and
 * its pixels, RGBA8, top row first, `width * height * 4` bytes.
 */
export type DecodedImage<I extends ImageInfo = ImageInfo> = I & { rgba: Uint8Array };

/** Options of {@link decodeImage}. */
export interface DecodeImageOptions extends Pick<DecodeSpriteOptions, "decodedTextures"> {
  /**
   * Where the WASM files are (see `initTexture`), for the first decode that
   * needs the decoder, which is not always the first call: a browser passes it
   * to every call, or calls `initTexture` once before. Node.js finds the files
   * itself.
   */
  wasmPath?: string;
}

/** Options of {@link images}. */
export interface ImagesOptions extends DecodeImageOptions {
  /**
   * What to do with an image that fails to decode: `"throw"` (the default)
   * rejects with its error and ends the iteration; `"skip"` leaves it out and
   * goes on; a function does too, and is called with each image left out. Its
   * `where` is the image's `file` and `pathId`; a {@link PackedSprite}'s are
   * its atlas', with the `part` `{ kind: "sprite", index }`. For a 6000.6
   * atlas that cannot be read, it is called once, without a `part`. What the
   * function throws ends the iteration. Loading the WASM decoder failing
   * throws whatever this is.
   */
  onError?: OnError;
}

/**
 * Whether an asset is an image: a Texture2D or a Sprite. A type guard, so it
 * narrows `asset` for {@link imageInfo} and {@link decodeImage}.
 *
 * @param asset any asset of `env.assets()`
 * @example
 * for (const asset of env.assets()) if (isImage(asset)) console.log(imageInfo(asset).width);
 */
export function isImage(asset: Asset): asset is ImageAsset {
  return asset.type === "Texture2D" || asset.type === "Sprite";
}

/**
 * Describe an image asset without decoding it: its size, format, mips and
 * sampling settings, and, for a Sprite, where it is cut from. Sync, and needs
 * no WASM. It reads the Texture2D and Sprite fields with the low-level
 * readers (`readTexture2D`, the Sprite's and SpriteAtlas' `obj.read()`), and
 * no image data, so a texture in a `.resS` that is not loaded is described
 * too.
 *
 * A Sprite's texture is found as `decodeSprite` finds it: through its
 * SpriteAtlas when that atlas is loaded, its own `m_RD` otherwise. A sprite
 * packed into a Unity 6000.6 atlas, which has no Sprite object, is described
 * from its {@link PackedSprite} (see `packedSprites`), as a Sprite.
 *
 * @param asset a Texture2D or Sprite asset (see {@link isImage}), or a {@link PackedSprite}
 * @returns a new {@link ImageInfo}
 * @throws {TypeError} when `asset` is not a Texture2D or Sprite asset or a PackedSprite
 * @throws {UnsupportedError} / {CorruptError} what the readers throw: an
 *   editor file or unknown Unity version, a layout that does not hold
 *   together; for a Sprite also what `decodeSprite`'s lookup throws (a
 *   pointer that is null or dangles, a texture or alpha texture of the wrong
 *   class, a sprite its atlas has no entry for, a `downscaleMultiplier` that
 *   resizes its texture to less than a pixel or the sprite past
 *   `decodeSprite`'s size cap, a `textureRect` outside its
 *   (resized) texture, a `Sprite` object packed into a 6000.6 atlas)
 * @throws {ResourceNotFoundError} for a Sprite whose texture, alpha texture
 *   or atlas is in a SerializedFile that is not loaded
 */
export function imageInfo(asset: Asset<"Texture2D">): TextureImageInfo;
export function imageInfo(asset: Asset<"Sprite"> | PackedSprite): SpriteImageInfo;
export function imageInfo(asset: ImageAsset | PackedSprite): ImageInfo;
export function imageInfo(asset: ImageAsset | PackedSprite): ImageInfo {
  checkImage(asset, "imageInfo");
  if (asset.type === "Texture2D") return textureInfo(asset);

  const packed = asset.type === "PackedSprite";
  const env = packed ? asset.atlas.env : asset.env;
  const located = locateSprite(packed ? asset : asset.reader, env);
  const { sprite, rect, texture: textureObj, atlas } = located;
  const texture = textureInfo(textureAsset(env, textureObj));
  const size = spriteSize(rect, texture.width, texture.height);
  const { settingsRaw } = rect;
  return {
    ...texture,
    kind: "Sprite",
    name: asset.name,
    path: packed ? undefined : asset.path,
    pathId: packed ? asset.atlas.pathId : asset.pathId,
    file: packed ? asset.atlas.file : asset.file,
    width: size.width,
    height: size.height,
    sprite: {
      rect: sprite.m_Rect,
      textureRect: rect.textureRect,
      // Upstream's default, for files before 5.4.1p3 that have none.
      pivot: sprite.m_Pivot ?? { x: 0.5, y: 0.5 },
      border: sprite.m_Border,
      pixelsPerUnit: sprite.m_PixelsToUnits,
      packed: (settingsRaw & 1) === 1,
      packingMode: ((settingsRaw >> 1) & 1) === 0 ? "tight" : "rectangle",
      rotation: (settingsRaw >> 2) & 0xf,
      atlas: atlas?.m_Name,
      texture,
    },
  };
}

/**
 * Decode an image asset to RGBA8, top row first, with its {@link imageInfo}:
 * a Texture2D's first mip level through `decodeTexture2D`, a Sprite (or a
 * {@link PackedSprite} of a Unity 6000.6 atlas) cut out of its texture through
 * `decodeSprite` (without `tightMesh`). `width` and `height` are the decoded
 * image's, for a Sprite its own cut-out size.
 *
 * The WASM decoder is loaded by the first texture in a block or Crunch format
 * (`initTexture(options)`), so calling `initTexture` first is optional; the
 * plain formats never load it. Node.js needs no options; a browser passes
 * `options.wasmPath` or calls `initTexture({ wasmPath })` before.
 *
 * @param asset a Texture2D or Sprite asset (see {@link isImage}), or a {@link PackedSprite}
 * @param options WASM location and an optional caller-owned decoded texture map
 * @returns a new {@link DecodedImage}; a cached Texture2D shares its RGBA array
 *   with the map, so keep it unmodified and do not transfer its buffer while
 *   retaining that entry. Sprite pixels are always a new array.
 * @throws {TypeError} when `asset` is not a Texture2D or Sprite asset or a PackedSprite
 * @throws {Error} when the WASM decoder is needed and cannot be loaded
 * @throws {UnsupportedError} for a format with no decoder here, and what
 *   `decodeTexture2D` and `decodeSprite` refuse (R9)
 * @throws {ResourceNotFoundError} when the image data is in a `.resS` that
 *   is not loaded, or a Sprite's texture or atlas in a file that is not
 * @throws {CorruptError} what {@link imageInfo}, `decodeTexture2D` and
 *   `decodeSprite` throw for data that does not hold together
 * @example
 * const { rgba, width, height, formatName } = await decodeImage(asset);
 */
export async function decodeImage(
  asset: Asset<"Texture2D">,
  options?: DecodeImageOptions,
): Promise<DecodedImage<TextureImageInfo>>;
export async function decodeImage(
  asset: Asset<"Sprite"> | PackedSprite,
  options?: DecodeImageOptions,
): Promise<DecodedImage<SpriteImageInfo>>;
export async function decodeImage(
  asset: ImageAsset | PackedSprite,
  options?: DecodeImageOptions,
): Promise<DecodedImage>;
export async function decodeImage(
  asset: ImageAsset | PackedSprite,
  options: DecodeImageOptions = {},
): Promise<DecodedImage> {
  return decodeWith(
    asset,
    uncached(options, () => ensureTexture({ wasmPath: options.wasmPath })),
  );
}

/** Where {@link decodeWith} gets whole textures, top row first. */
interface TextureSource {
  /** The pixels of a Texture2D asset, which become its image's `rgba`. */
  texture(reader: ObjectReader): Promise<RgbaImage>;
  /** The texture a sprite is cut from, its alpha texture merged in; it is only read. */
  sprite(source: SpriteLocation): Promise<RgbaImage>;
}

/** {@link decodeImage}, with the textures from `textures`. */
async function decodeWith(
  asset: ImageAsset | PackedSprite,
  textures: TextureSource,
): Promise<DecodedImage> {
  const info = imageInfo(asset);
  let image: RgbaImage;
  if (asset.type === "Texture2D") {
    // The reader, not `asset.data`: `decodeTexture2D` takes `obj.read()`'s shape.
    image = await textures.texture(asset.reader);
  } else {
    const source =
      asset.type === "PackedSprite"
        ? locateSprite(asset, asset.atlas.env)
        : locateSprite(asset.reader, asset.env);
    image = cutLocated(await textures.sprite(source), source);
  }
  return { ...info, width: image.width, height: image.height, rgba: image.data };
}

/** Textures decoded on each use, but for those in the caller's `decodedTextures`. */
function uncached(options: DecodeImageOptions, loadDecoder: () => Promise<void>): TextureSource {
  const texture = (reader: ObjectReader) =>
    decodeTextureObject(reader, options.decodedTextures, loadDecoder);
  return { texture, sprite: (source) => spriteTexture(source, texture) };
}

/** Textures kept in a {@link TextureCache} of their own, for {@link images}. */
function cached(loadDecoder: () => Promise<void>): TextureSource {
  const cache = new TextureCache();
  const texture = (reader: ObjectReader) =>
    cache.get(reader, undefined, () => decodeTextureObject(reader, undefined, loadDecoder));
  return {
    // A copy: the caller may change or transfer the pixels it gets.
    texture: async (reader) => {
      const image = await texture(reader);
      return { ...image, data: new Uint8Array(image.data) };
    },
    sprite: (source) =>
      source.alphaTexture
        ? cache.get(source.texture, source.alphaTexture, () => spriteTexture(source, texture))
        : texture(source.texture),
  };
}

/**
 * Every Texture2D and Sprite of an env, decoded by {@link decodeImage}, in
 * `env.assets()` order; at each Unity 6000.6 SpriteAtlas' place, the sprites
 * it holds itself (`packedSprites`, which have no Sprite objects), in its
 * `renderDataMap` order. Between two images it hands the event loop a turn (a
 * zero timeout) when the last one was 8 ms ago or more, so a loop over it on a
 * page's main thread keeps the page responsive.
 *
 * Sprites that share an atlas share its decoded pixels, and those merged with
 * its alpha texture: the call keeps the textures it used last, up to 128 MiB
 * of pixels (or one larger texture), until the iteration ends. So do not edit
 * a texture's bytes during it. With `decodedTextures` it keeps none itself:
 * the caller's map does, for as long as the caller wants.
 *
 * With `onError: "skip"` or a function, an image that fails to decode is left
 * out (and a 6000.6 atlas that cannot be read, with its sprites), and the
 * function is called with it; by default it ends the iteration with its error
 * (R9). Either way, a WASM decoder that a texture needs and that cannot be
 * loaded throws, and so does parsing the env.
 *
 * @param env the env to decode the images of
 * @param options `onError`, `wasmPath` for auto-init, and `decodedTextures` to
 *   keep the decoded textures in a map of the caller's
 * @throws {TypeError} for an `onError` that is not `"throw"`, `"skip"` or a function
 * @throws what {@link decodeImage} and `packedSprites` throw, with `onError: "throw"`
 * @example
 * for await (const { name, rgba, width, height } of images(env)) show(name, rgba, width, height);
 * @example
 * // The images that decode, and which ones do not:
 * const decoded = images(env, {
 *   onError: ({ where, error }) => console.warn(where.file, where.pathId, error.message),
 * });
 * for await (const image of decoded) show(image);
 */
export async function* images(
  env: Env,
  options: ImagesOptions = {},
): AsyncGenerator<DecodedImage, void, undefined> {
  const report = reporter(options.onError);
  // Told apart from an image's own error: a decoder that does not load is no image's fault.
  let loadFailed = false;
  const loadDecoder = async (): Promise<void> => {
    try {
      await ensureTexture({ wasmPath: options.wasmPath });
    } catch (error) {
      loadFailed = true;
      throw error;
    }
  };
  // Without sprites no texture is used twice, so keeping them would only cost memory.
  const share =
    !options.decodedTextures && env.assets("Sprite", "SpriteAtlas").next().done !== true;
  const textures = share ? cached(loadDecoder) : uncached(options, loadDecoder);
  let lastTurn = performance.now();
  for (const asset of env.assets("Texture2D", "Sprite", "SpriteAtlas")) {
    let items: (ImageAsset | PackedSprite)[];
    try {
      // Before 6000.6 an atlas holds no sprites itself: `[]`, without reading it.
      items = asset.type === "SpriteAtlas" ? packedSprites(asset) : [asset];
    } catch (error) {
      if (!report) throw error;
      report({ where: { file: asset.file, pathId: asset.pathId }, error: error as Error });
      continue;
    }
    for (const item of items) {
      if (performance.now() - lastTurn >= TURN_MS) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        lastTurn = performance.now();
      }
      let image: DecodedImage;
      try {
        image = await decodeWith(item, textures);
      } catch (error) {
        if (loadFailed || !report) throw error;
        report({ where: whereOf(item), error: error as Error });
        continue;
      }
      yield image;
    }
  }
}

/** What {@link images} calls with each image left out; `undefined` when a failure throws. */
function reporter(onError: OnError | undefined): ((failure: Failure) => void) | undefined {
  if (onError === undefined || onError === "throw") return undefined;
  if (onError === "skip") return () => {};
  if (typeof onError === "function") return onError;
  throw new TypeError(
    `images: onError must be "throw", "skip" or a function, got ${String(onError)}`,
  );
}

/** Which image a failure is of; a packed sprite is a part of its atlas. */
function whereOf(item: ImageAsset | PackedSprite): FailureWhere {
  if (item.type !== "PackedSprite") return { file: item.file, pathId: item.pathId };
  const { file, pathId } = item.atlas;
  return { file, pathId, part: { kind: "sprite", index: item.index } };
}

/** A Texture2D asset's {@link TextureImageInfo}, from `readTexture2D`. */
function textureInfo(asset: Asset<"Texture2D">): TextureImageInfo {
  const texture = readTexture2D(asset.reader);
  const { m_Width: width, m_Height: height, m_TextureFormat: format } = texture;
  const settings = texture.m_TextureSettings;
  const wrap = (axis: number | undefined): number => axis ?? settings.m_WrapMode ?? 0;
  // As `obj.read()` picks the data: inline when there is any, else the .resS.
  const inline = texture["image data"].length;
  const stream = texture.m_StreamData;
  const streamed = inline === 0 && stream !== undefined && stream.path !== "";
  return {
    kind: "Texture2D",
    name: asset.name,
    path: asset.path,
    pathId: asset.pathId,
    file: asset.file,
    width,
    height,
    format,
    formatName: FORMAT_NAMES.get(format) ?? "unknown",
    compression: compressionOf(format),
    mipCount: mipCountOf(texture),
    readable: texture.m_IsReadable === true,
    colorSpace: texture.m_ColorSpace === 0 ? "linear" : "srgb",
    filterMode: settings.m_FilterMode,
    // 2017.1: one wrap mode per axis.
    wrapMode: { u: wrap(settings.m_WrapU), v: wrap(settings.m_WrapV), w: wrap(settings.m_WrapW) },
    platform: asset.reader.platform,
    encodedSize: streamed ? stream.size : inline,
    streamed,
  };
}

/** `TextureFormat` name prefix -> family, for the formats that are not Crunch. */
const FAMILIES: readonly [string, ImageCompression][] = [
  ["DXT", "bc"],
  ["BC", "bc"],
  ["ETC2_", "etc2"],
  ["ETC_", "etc"],
  ["EAC_", "eac"],
  ["PVRTC_", "pvrtc"],
  ["ATC_", "atc"],
  ["ASTC_", "astc"],
];

/** {@link ImageCompression} of a format, by its `TextureFormat` name. */
function compressionOf(format: number): ImageCompression {
  const name = FORMAT_NAMES.get(format);
  if (name === undefined) return "unknown";
  if (name.endsWith("Crunched")) return "crunch";
  return FAMILIES.find(([prefix]) => name.startsWith(prefix))?.[1] ?? "none";
}

/** Each env's assets by object, for a Sprite's texture; built on first use. */
const assetsByObject = new WeakMap<Env, Map<ObjectReader, Asset<"Texture2D">>>();

/** The asset of a Texture2D object of `env`. */
function textureAsset(env: Env, obj: ObjectReader): Asset<"Texture2D"> {
  let byObject = assetsByObject.get(env);
  if (!byObject) {
    byObject = new Map([...env.assets("Texture2D")].map((a) => [a.reader, a]));
    assetsByObject.set(env, byObject);
  }
  // `locateSprite` resolved `obj` in `env` and checked its class.
  return byObject.get(obj)!;
}

/** `asset` is checked at run time: a JavaScript caller's type is only a claim. */
function checkImage(asset: unknown, fn: string): void {
  const { type, typeName } = (asset ?? {}) as { type?: unknown; typeName?: unknown };
  if (type === "Texture2D" || type === "Sprite" || type === "PackedSprite") return;
  const got = typeName === undefined ? String(asset) : `an asset of class ${String(typeName)}`;
  throw new TypeError(`${fn}: expected a Texture2D or Sprite asset or a PackedSprite, got ${got}`);
}
