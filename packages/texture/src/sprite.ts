// Ported from AssetStudio.Utility/SpriteHelper.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/Classes/Mesh.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/AssetsManager.cs (MIT, © Perfare / RazTools / Razviar): the post-load SpriteAtlas walk, see masterAtlases
// Ported from UnityPy/export/SpriteHelper.py (MIT, © K0lb3): the alpha texture merge, see mergeAlpha
// Derived from SixLabors/ImageSharp.Drawing src/ImageSharp.Drawing/Shapes/Rasterization/*.cs @ v1.0.0-beta15 (Apache-2.0, © Six Labors): the triangle fill at the end of this file, see there

import {
  ClassID,
  CorruptError,
  resolveOrThrow,
  SpritePackingRotation,
  UnsupportedError,
} from "unity-asset-reader";
import type {
  Asset,
  Env,
  ObjectReader,
  PPtr,
  Rectf,
  Sprite,
  SpriteAtlas,
  SpriteRenderData,
  Texture2DData,
  UnityVersion,
} from "unity-asset-reader";
import type { RgbaImage } from "./convert.js";
import { decodeTextureObject } from "./decode.js";
import { resizeCrop } from "./resize.js";

/** Options of {@link decodeSprite}. */
export interface DecodeSpriteOptions {
  /**
   * Reuse textures across sequential decodes. Keys are the Texture2D objects
   * from `env.objects`; values are `decodeTexture2D` images (RGBA, top row first).
   * Missing textures are decoded and added only on success. This map belongs
   * to the caller: clear or delete entries to free pixels or after editing
   * the input. Without this option `decodeSprite` and `decodeImage` retain no
   * textures, and `images` a bounded amount until its iteration ends.
   * A sprite's alpha texture (ETC1 split alpha) is kept under its own key
   * like any texture; the image merged from the two is made anew by each call
   * and never stored, so every entry stays its Texture2D's own image.
   */
  decodedTextures?: Map<ObjectReader, RgbaImage>;
  /**
   * Clear the pixels outside the sprite's mesh, as upstream does for a sprite
   * whose packing mode is Tight: they become transparent black. Without it
   * (the default) the result is the sprite's rectangle as packed. A sprite
   * packed as a rectangle is never masked.
   */
  tightMesh?: boolean;
  /**
   * Cut a sprite of a variant atlas (`m_IsVariant`) from the loaded atlas that
   * AssetStudio's loader moves it to, its master atlas, rather than from the
   * variant it points at. Without it (the default) the sprite is cut from its
   * own atlas, as UnityPy does. The atlas is chosen as `AssetsManager` does
   * after loading: walking the env's SpriteAtlas objects in load order (files,
   * then objects), each one with render data takes every Sprite its
   * `m_PackedSprites` lists whose current atlas is a variant; so the first
   * such atlas that is not a variant keeps it. A variant loaded without its
   * master keeps the variant. A sprite whose own atlas is not a variant, is
   * not loaded, or is null is cut as without the option. Only
   * {@link decodeSprite} takes it: `decodeImage` and `imageInfo` always use
   * the sprite's own atlas.
   */
  preferMasterAtlas?: boolean;
}

/**
 * The fields of a sprite's render data that say where its pixels are: its own
 * `m_RD`, or its entry in its atlas' `m_RenderDataMap`.
 */
export type SpriteRect = Pick<
  SpriteRenderData,
  "textureRect" | "textureRectOffset" | "settingsRaw" | "downscaleMultiplier"
>;

/** A sprite's key into its atlas' `m_RenderDataMap`. */
type RenderDataKey = NonNullable<Sprite["m_RenderDataKey"]>;

/**
 * A sprite that a Unity 6000.6 (or later) `SpriteAtlas` holds itself, as the
 * `spriteInstanceData` of one of its `renderDataMap` entries, with no `Sprite`
 * object of its own: what {@link packedSprites} lists. {@link decodeSprite},
 * `imageInfo` and `decodeImage` take it where they take a Sprite, and `images`
 * lists it.
 */
export interface PackedSprite {
  /** Discriminant: tells it from an `Asset` (`imageInfo`, `decodeImage`). */
  readonly type: "PackedSprite";
  /** The sprite's name: `spriteName` of its `spriteInstanceData`. */
  readonly name: string;
  /** The SpriteAtlas asset holding it. */
  readonly atlas: Asset<"SpriteAtlas">;
  /** Its entry's index in the atlas' `renderDataMap` (`m_RenderDataMap`). */
  readonly index: number;
}

/**
 * The fields of a sprite that cutting it reads: a Sprite's own, or what a
 * 6000.6 atlas holds of a packed sprite under the same names. Internal.
 */
export interface SpriteShape
  extends Pick<Sprite, "m_Name" | "m_Rect" | "m_Pivot" | "m_Border" | "m_PixelsToUnits"> {
  /** The mesh, for `tightMesh`. */
  m_RD: Pick<
    SpriteRenderData,
    "vertices" | "indices" | "m_VertexData" | "m_SubMeshes" | "m_IndexBuffer"
  > & {
    /** 6000.6's `m_IndexFormat` of `m_IndexBuffer`: 0 is `UInt16`, 1 `UInt32`. */
    m_IndexFormat?: number;
  };
}

/**
 * The sprites a Unity 6000.6 (or later) SpriteAtlas holds itself, one per
 * `renderDataMap` entry, in that order. A 6000.6 bundle has no `Sprite`
 * objects for them, so this is how to reach them; each is a sprite for
 * {@link decodeSprite}, `imageInfo` and `decodeImage`. Before 6000.6 an
 * atlas' packed sprites are `Sprite` objects, and this returns `[]`, without
 * reading the atlas.
 *
 * @param atlas a SpriteAtlas asset of `env.assets()`
 * @returns a new array of {@link PackedSprite}
 * @throws {TypeError} when `atlas` is not a SpriteAtlas asset
 * @throws {UnsupportedError} / {CorruptError} what reading the atlas (`obj.read()`) throws
 * @example
 * for (const atlas of env.assets("SpriteAtlas")) {
 *   for (const sprite of packedSprites(atlas)) {
 *     const { rgba, width, height } = await decodeImage(sprite);
 *   }
 * }
 */
export function packedSprites(atlas: Asset<"SpriteAtlas">): PackedSprite[] {
  if (atlas?.type !== "SpriteAtlas") {
    const { typeName } = (atlas ?? {}) as { typeName?: unknown };
    const got = typeName === undefined ? String(atlas) : `an asset of class ${String(typeName)}`;
    throw new TypeError(`packedSprites: expected a SpriteAtlas asset, got ${got}`);
  }
  const [major, minor] = atlas.reader.version;
  // 6000.6+: the atlas holds its sprites (spriteInstanceData) instead of pointing at them.
  if (major < 6000 || (major === 6000 && minor < 6)) return [];
  const data = atlas.reader.read<SpriteAtlas>();
  return data.m_RenderDataMap.flatMap(([, entry], index) => {
    const instance = entry["*spriteInstanceData"];
    if (!instance) return [];
    return [{ type: "PackedSprite" as const, name: instance.spriteName, atlas, index }];
  });
}

/** Whether a sprite argument is a {@link PackedSprite} rather than an `ObjectReader`. */
function isPacked(sprite: ObjectReader | PackedSprite): sprite is PackedSprite {
  return (sprite as { type?: unknown } | undefined)?.type === "PackedSprite";
}

/** A sprite, the texture it is drawn from and where in it. Internal: for the tests. */
export interface SpriteSource {
  sprite: SpriteShape;
  rect: SpriteRect;
  texture: Texture2DData;
  /** The texture holding its alpha (ETC1 split alpha), when `rect` names one. */
  alphaTexture: Texture2DData | undefined;
}

/**
 * Decode a Sprite to RGBA8, top row first, like {@link decodeTexture2D}:
 * upstream's `SpriteHelper.GetImage`.
 *
 * A sprite's pixels live in another object, so this takes the Sprite's reader
 * and the env that loaded it rather than `obj.read()`'s data: the texture is
 * found through pointers, with `env.resolve`. When the sprite points at a
 * `SpriteAtlas` that is loaded, its texture and rectangle are the atlas'
 * entry for the sprite's `m_RenderDataKey`; otherwise (no atlas, or the atlas'
 * file is not loaded) they are the sprite's own `m_RD`, as upstream does.
 *
 * The rectangle is cut out of the texture (`textureRect`, from its bottom-left
 * corner, widened to whole pixels), and a packer's flip or rotation
 * (`SpritePackingRotation`) is undone. With `tightMesh`, pixels outside the
 * sprite's mesh are cleared, as upstream fills its triangles into a mask with
 * ImageSharp.Drawing 1.0.0-beta15 without antialiasing: a pixel is inside a
 * triangle when at least half of it is, measured along eight rows per pixel,
 * with the vertices' y snapped to eighths. That fill is derived from
 * ImageSharp.Drawing's code and is under the Apache License 2.0 (this
 * package's `NOTICE` and `LICENSE-APACHE`).
 *
 * A sprite whose render data names an alpha texture (`alphaTexture`, the
 * Android "split alpha" of a format without alpha, such as ETC1) gets that
 * texture's red channel as its alpha, as UnityPy's `get_image` does: both
 * textures are decoded and merged whole, before the cut. AssetStudio ignores
 * the alpha texture and returns such a sprite opaque.
 *
 * A sprite of a variant atlas (`downscaleMultiplier` above 0 and not 1) is
 * cut from its texture resized first, as upstream does: to its size divided
 * by the multiplier, truncated, with ImageSharp 2.1.3's default bicubic
 * resampling, which this reproduces (only the sprite's pixels are
 * resampled; see `resize.ts` for how ImageSharp's own output varies by CPU).
 * That resize is derived from ImageSharp's code and is under the Apache
 * License 2.0 (this package's `NOTICE` and `LICENSE-APACHE`).
 * With an alpha texture, the merged texture is what is resized. With
 * `tightMesh`, a Tight-packed one is masked after that, as upstream masks it.
 *
 * `Rotate90` is turned back the way upstream turns it (ImageSharp
 * `Rotate(270)`). That direction is not verified against Unity's packer: no
 * fixture editor's packer writes `Rotate90`, and UnityPy, which turns the
 * other way, mistranslates the same upstream call rather than checking it
 * independently (#34; verification tracked in #160).
 *
 * With `options.preferMasterAtlas`, a sprite of a variant atlas is cut from
 * the atlas AssetStudio's loader moves it to, its master atlas, as
 * AssetStudio's `ExportSprite` does: see {@link DecodeSpriteOptions}.
 *
 * With `options.decodedTextures`, sequential calls reuse their shared atlas
 * (and its alpha texture). The caller owns the map and decides how long to
 * retain its decoded pixels.
 * Without it, every call decodes the texture again. The map holds textures
 * as decoded, never resized: a variant sprite is resampled from them on
 * each call.
 *
 * A sprite packed into a Unity 6000.6 (or later) atlas has no `Sprite` object:
 * the atlas holds it, and {@link packedSprites} lists it as a
 * {@link PackedSprite}, which this takes in place of the Sprite's reader. It
 * is cut as an atlas entry is (texture, alpha texture, rectangle, packing and
 * multiplier from the entry), with the name, rectangle, pivot, pixels per unit
 * and mesh that the entry's `spriteInstanceData` holds.
 *
 * Unlike upstream, which hands back no image or an unmasked one, this throws
 * where the result would be wrong: see below. A `Sprite` object whose atlas is
 * loaded and has Unity 6000.6's layout is refused, as no fixture has one to
 * show which of the two (its own fields or the atlas') holds its mesh:
 * `UnsupportedError` of kind `"Unity version"`.
 *
 * @param sprite a Sprite (`ClassID.Sprite`) from `env.objects`, or a
 *   {@link PackedSprite} of an atlas the env loaded
 * @param env the env that loaded it, and the files its texture and atlas are in
 * @param options see {@link DecodeSpriteOptions}
 * @returns a new RGBA image, top row first
 * @throws {TypeError} when `sprite` is neither a Sprite nor a {@link PackedSprite}
 * @throws {Error} for a texture (or alpha texture) in a block or Crunch format
 *   before `initTexture` has finished, or when `sprite` (or its atlas) is not
 *   one of `env.objects`
 * @throws {ResourceNotFoundError} when the texture, its alpha texture, or the
 *   atlas it is in, is in a SerializedFile that is not loaded (its
 *   `fileName`), or a texture's data is in a `.resS` that is not
 * @throws {UnsupportedError} what `obj.read()` and `decodeTexture2D` throw,
 *   and: a `Sprite` object packed into a 6000.6 atlas (kind `"Unity
 *   version"`), an alpha texture of another size than the texture (kind
 *   `"sprite alpha texture size"`), a packing rotation Unity does not define
 *   (kind `"sprite packing rotation"`) and, with `tightMesh`, a mesh whose
 *   positions are not 32-bit floats (kind `"sprite vertex format"`) or, for a
 *   packed sprite, whose indices are not 16-bit (kind `"sprite index format"`)
 * @throws {CorruptError} when the sprite's atlas does not hold its render
 *   data (or, for a {@link PackedSprite}, has no packed sprite at its index), a
 *   pointer is null or points at nothing or at the wrong class, the
 *   `downscaleMultiplier` resizes the texture to less than a pixel, the
 *   rectangle does not lie in the (resized) texture, the resized sprite is
 *   too large (a side over 16384 pixels and over the texture's, or more than
 *   128 times the texture's pixels: Unity's variant atlases scale by 0.1 at
 *   least), or, with `tightMesh`, the mesh does not hold together
 * @example
 * await initTexture();
 * for (const obj of env.objects) {
 *   if (obj.type === ClassID.Sprite) {
 *     const { data, width, height } = await decodeSprite(obj, env);
 *   }
 * }
 */
export async function decodeSprite(
  sprite: ObjectReader | PackedSprite,
  env: Env,
  options: DecodeSpriteOptions = {},
): Promise<RgbaImage> {
  const source = locateSprite(sprite, env, options.preferMasterAtlas === true);
  const image = await spriteTexture(source, (texture) =>
    decodeTextureObject(texture, options.decodedTextures),
  );
  return cutLocated(image, source, options.tightMesh === true);
}

/**
 * The whole texture a sprite is cut from, top row first: `decode` of its
 * texture, with its alpha texture, if it has one, merged in. Internal: for
 * `decodeImage` and `images` too.
 *
 * @throws what `decode` throws, and {@link mergeAlpha}
 */
export async function spriteTexture(
  source: SpriteLocation,
  decode: (texture: ObjectReader) => Promise<RgbaImage>,
): Promise<RgbaImage> {
  const image = await decode(source.texture);
  if (!source.alphaTexture) return image;
  return mergeAlpha(image, await decode(source.alphaTexture), source.what);
}

/** {@link cutSprite} of a located sprite. Internal: for `decodeImage` and `images` too. */
export function cutLocated(
  image: RgbaImage,
  { sprite, rect, version }: SpriteLocation,
  tightMesh = false,
): RgbaImage {
  return cutSprite(image, sprite, rect, version, tightMesh);
}

/**
 * Upstream `GetImage`'s lookup, with the texture read: see
 * {@link locateSprite}. Internal: exported for the tests, not from the package.
 *
 * @throws what {@link decodeSprite} throws, but for decoding
 */
export function findSpriteSource(obj: ObjectReader | PackedSprite, env: Env): SpriteSource {
  const { sprite, rect, texture, alphaTexture } = locateSprite(obj, env);
  return {
    sprite,
    rect,
    texture: texture.read<Texture2DData>(),
    alphaTexture: alphaTexture?.read<Texture2DData>(),
  };
}

/** A sprite, where its pixels are, and the objects holding them. */
export interface SpriteLocation {
  sprite: SpriteShape;
  rect: SpriteRect;
  /** The Texture2D its pixels are in, not read. */
  texture: ObjectReader;
  /** The Texture2D holding its alpha (ETC1 split alpha), when `rect` names one; not read. */
  alphaTexture: ObjectReader | undefined;
  /** The atlas it was found through; `undefined` when `rect` is its own `m_RD`. */
  atlas: SpriteAtlas | undefined;
  /** The Unity version of the file its mesh is in: the Sprite's, or the atlas' when packed. */
  version: UnityVersion;
  /** The sprite, named for error messages. */
  what: string;
}

/**
 * Upstream `GetImage`'s lookup: the sprite's atlas entry when its atlas is
 * loaded, its own `m_RD` otherwise; then the texture and alpha texture it
 * names, found but not read, so their image data (maybe in a `.resS`) is not
 * needed. A {@link PackedSprite} is its atlas entry and the sprite that entry
 * holds. Internal: exported for `imageInfo`, not from the package.
 *
 * @param preferMasterAtlas {@link DecodeSpriteOptions.preferMasterAtlas}
 * @throws what {@link decodeSprite} throws, but for decoding and for reading
 *   the textures
 */
export function locateSprite(
  obj: ObjectReader | PackedSprite,
  env: Env,
  preferMasterAtlas = false,
): SpriteLocation {
  if (isPacked(obj)) return locatePacked(obj, env);
  if (obj?.type !== ClassID.Sprite) {
    throw new TypeError(
      `decodeSprite: expected the ObjectReader of a Sprite (class ${ClassID.Sprite}) or a ` +
        `PackedSprite, got ${obj?.type === undefined ? String(obj) : `class ${obj.type}`}`,
    );
  }
  const sprite = obj.read<Sprite>();
  const what = `sprite "${sprite.m_Name}" (path id ${obj.pathId})`;
  const { version } = obj;

  const atlasPointer = sprite.m_SpriteAtlas;
  const atlas = atlasPointer ? env.resolve(atlasPointer, obj) : undefined;
  if (atlasPointer && atlas?.status === "found") {
    const ownAtlas = resolveOrThrow(env, atlasPointer, obj, `${what}'s atlas`, ClassID.SpriteAtlas);
    const atlasObj =
      (preferMasterAtlas &&
        ownAtlas.read<SpriteAtlas>().m_IsVariant &&
        masterAtlases(env).get(obj)) ||
      ownAtlas;
    const data = atlasObj.read<SpriteAtlas>();
    if (!data.m_PackedSprites) {
      // 6000.6+: the atlas holds its sprites (spriteInstanceData), which packedSprites()
      // lists. No fixture has a Sprite object packed into one, to show whether its own
      // m_RD or the atlas' instance data holds its mesh.
      throw new UnsupportedError(
        "Unity version",
        atlasObj.unityVersion,
        `${what}: a Sprite object packed into a 6000.6 SpriteAtlas is not supported; the ` +
          "atlas' own packed sprites are (packedSprites)",
      );
    }
    const key = sprite.m_RenderDataKey;
    const entry = key && data.m_RenderDataMap.find(([k]) => sameKey(k, key))?.[1];
    if (!entry) {
      throw new CorruptError(
        `${what}: its atlas "${data.m_Name}" (path id ${atlasObj.pathId}) has no render data ` +
          "for its m_RenderDataKey",
      );
    }
    const texture = findTexture(env, entry.texture, atlasObj, `${what}'s atlas texture`);
    const alphaTexture = findAlphaTexture(
      env,
      entry.alphaTexture,
      atlasObj,
      `${what}'s atlas alpha texture`,
    );
    return { sprite, rect: entry, texture, alphaTexture, atlas: data, version, what };
  }

  // Upstream falls back to m_RD for any atlas it cannot get. When that has
  // no texture either, the atlas pointer that led nowhere is what to report:
  // its file not loaded, or the pointer dangling.
  const rd = sprite.m_RD;
  if (rd.texture.m_PathID === 0n && atlasPointer && atlas && atlas.status !== "null") {
    resolveOrThrow(env, atlasPointer, obj, `${what}'s atlas, which holds its texture,`);
  }
  const texture = findTexture(env, rd.texture, obj, `${what}'s texture`);
  const alphaTexture = findAlphaTexture(env, rd.alphaTexture, obj, `${what}'s alpha texture`);
  return { sprite, rect: rd, texture, alphaTexture, atlas: undefined, version, what };
}

/**
 * A 6000.6 atlas' packed sprite: its `renderDataMap` entry says where its
 * pixels are, as an atlas entry does for a Sprite, and the entry's
 * `spriteInstanceData` is the sprite, under a `Sprite`'s field names.
 */
function locatePacked(packed: PackedSprite, env: Env): SpriteLocation {
  const atlasObj = packed.atlas.reader;
  if (atlasObj.type !== ClassID.SpriteAtlas) {
    throw new CorruptError(
      `a PackedSprite's atlas (path id ${atlasObj.pathId}) is class ${atlasObj.type}, ` +
        `not ${ClassID.SpriteAtlas}`,
    );
  }
  const data = atlasObj.read<SpriteAtlas>();
  const what = `packed sprite "${packed.name}" of atlas "${data.m_Name}" (path id ${atlasObj.pathId})`;
  const entry = data.m_RenderDataMap[packed.index]?.[1];
  const instance = entry?.["*spriteInstanceData"];
  if (!entry || !instance) {
    throw new CorruptError(
      `${what}: the atlas has no packed sprite at renderDataMap index ${packed.index} ` +
        `(${data.m_RenderDataMap.length} entries)`,
    );
  }
  const sprite: SpriteShape = {
    m_Name: instance.spriteName,
    m_Rect: instance.rect,
    m_Pivot: instance.pivot,
    m_Border: instance.border,
    m_PixelsToUnits: instance.pixelsToUnits,
    m_RD: {
      m_SubMeshes: instance.m_SubMeshes,
      m_IndexBuffer: instance.m_IndexBuffer,
      m_VertexData: instance.m_VertexData,
      m_IndexFormat: instance.m_IndexFormat,
    },
  };
  const texture = findTexture(env, entry.texture, atlasObj, `${what}'s texture`);
  const alphaWhat = `${what}'s alpha texture`;
  const alphaTexture = findAlphaTexture(env, entry.alphaTexture, atlasObj, alphaWhat);
  const { version } = atlasObj;
  return { sprite, rect: entry, texture, alphaTexture, atlas: data, version, what };
}

/**
 * Each env's sprites that AssetStudio's loader moves off their variant atlas,
 * by Sprite object, to the atlas it moves them to; built on first use.
 */
const masterAtlasesByEnv = new WeakMap<Env, Map<ObjectReader, ObjectReader>>();

/**
 * The atlas each Sprite of `env` whose own atlas is a variant ends up in, by
 * upstream `AssetsManager`'s post-load walk: every SpriteAtlas, in load order,
 * with a non-empty `m_RenderDataMap`, takes each Sprite of its
 * `m_PackedSprites` whose current atlas is a variant. Upstream does not check
 * that the atlas taking it is not a variant itself, and neither does this.
 * Upstream also gives an atlas each listed sprite whose atlas pointer is null;
 * that is left out (#294 is about variants). A 6000.6 atlas lists no Sprite
 * objects (`m_PackedSprites` is absent) and is passed over.
 */
function masterAtlases(env: Env): Map<ObjectReader, ObjectReader> {
  let moved = masterAtlasesByEnv.get(env);
  if (moved) return moved;
  moved = new Map();
  const isVariant = new Map<ObjectReader, boolean>();
  const variant = (atlas: ObjectReader): boolean => {
    let v = isVariant.get(atlas);
    if (v === undefined) isVariant.set(atlas, (v = atlas.read<SpriteAtlas>().m_IsVariant));
    return v;
  };
  for (const atlas of env.objects) {
    if (atlas.type !== ClassID.SpriteAtlas) continue;
    const data = atlas.read<SpriteAtlas>();
    if (!data.m_PackedSprites || data.m_RenderDataMap.length === 0) continue;
    for (const pointer of data.m_PackedSprites) {
      const found = env.resolve(pointer, atlas);
      if (found.status !== "found" || found.object.type !== ClassID.Sprite) continue;
      const sprite = found.object;
      let current = moved.get(sprite);
      if (!current) {
        const own = sprite.read<Sprite>().m_SpriteAtlas;
        const resolved = own && env.resolve(own, sprite);
        if (resolved?.status !== "found" || resolved.object.type !== ClassID.SpriteAtlas) continue;
        current = resolved.object;
      }
      if (variant(current)) moved.set(sprite, atlas);
    }
  }
  masterAtlasesByEnv.set(env, moved);
  return moved;
}

/** The Texture2D a pointer names. */
function findTexture(env: Env, pointer: PPtr, from: ObjectReader, what: string): ObjectReader {
  return resolveOrThrow(env, pointer, from, what, ClassID.Texture2D);
}

/**
 * The alpha texture a pointer names; `undefined` for a null pointer, which is
 * no alpha texture, as UnityPy takes it, and before 5.2, which has no pointer.
 */
function findAlphaTexture(
  env: Env,
  pointer: PPtr | undefined,
  from: ObjectReader,
  what: string,
): ObjectReader | undefined {
  return pointer && pointer.m_PathID !== 0n ? findTexture(env, pointer, from, what) : undefined;
}

/**
 * UnityPy's `get_image` for a sprite with an alpha texture: the texture's red,
 * green and blue with the alpha texture's red as alpha, pixel for pixel
 * (`Image.merge`), into a new image, so that neither decoded texture (maybe
 * the caller's `decodedTextures` entry) changes. Both are top row first.
 *
 * ponytail: each call copies the whole texture, once per sprite. `images()`
 * keeps the merged image per (texture, alpha texture) pair, as UnityPy does;
 * `decodeSprite` and `decodeImage` could too, given a cache to keep it in.
 *
 * @throws {UnsupportedError} when the two are not the same size: Unity samples
 *   them with the same UVs, so it could be drawn, but merging it would need a
 *   resampling that neither upstream does (UnityPy's merge fails on it)
 */
function mergeAlpha(image: RgbaImage, alpha: RgbaImage, what: string): RgbaImage {
  const { width, height } = image;
  if (alpha.width !== width || alpha.height !== height) {
    throw new UnsupportedError(
      "sprite alpha texture size",
      `${alpha.width} x ${alpha.height}`,
      `${what}'s texture is ${width} x ${height}; its alpha texture is merged pixel for ` +
        "pixel, and resampling it is not implemented",
    );
  }
  const data = new Uint8Array(image.data);
  for (let i = 3; i < data.length; i += 4) data[i] = alpha.data[i - 3]!;
  return { data, width, height };
}

/** Whether two `m_RenderDataKey`s (a GUID and a 64-bit id) are the same. */
function sameKey(a: RenderDataKey, b: RenderDataKey): boolean {
  const [guidA, idA] = a;
  const [guidB, idB] = b;
  if (idA !== idB) return false;
  for (let i = 0; i < 4; i++) if (guidA[`data[${i}]`] !== guidB[`data[${i}]`]) return false;
  return true;
}

// --- the pixels: upstream CutImage -------------------------------------------------

/** 32-bit float rounding: upstream computes in `float`. */
const f32 = Math.fround;

/**
 * Upstream `CutImage`, over a texture already decoded: resize it for a
 * variant atlas, cut the rectangle out, undo the packing rotation, and, when
 * asked and the packing mode is Tight, clear the pixels outside the sprite's
 * mesh. `image` is not changed. Internal: exported for the tests, not from
 * the package.
 *
 * Upstream works on the texture with its rows as Unity stores them, bottom
 * row first, and flips the result at the end; so does this, reading the
 * top-down `image` bottom up.
 *
 * @param image the texture, as `decodeTexture2D` returns it (top row first)
 * @param sprite the Sprite's fields (its mesh, rectangle, pivot)
 * @param rect where the pixels are: the atlas entry, or `sprite.m_RD`
 * @param version the Unity version of the sprite's file, for its vertex formats
 * @param tightMesh whether to clear what is outside the mesh
 * @returns a new RGBA image, top row first
 * @throws {UnsupportedError} / {CorruptError} as {@link decodeSprite} does
 */
export function cutSprite(
  image: RgbaImage,
  sprite: SpriteShape,
  rect: SpriteRect,
  version: UnityVersion,
  tightMesh: boolean,
): RgbaImage {
  const { settingsRaw } = rect;
  const { size, x, y, width, height } = locateCut(rect, image.width, image.height);

  // Rows bottom first, as upstream holds them until its final flip. A
  // variant atlas is resized first; ImageSharp copies a same-size resize.
  let out =
    size.width === image.width && size.height === image.height
      ? crop(image, x, y, width, height)
      : resizeCrop(image, size.width, size.height, x, y, width, height);
  if ((settingsRaw & 1) === 1) out = unpack(out, (settingsRaw >> 2) & 0xf);
  if (tightMesh && ((settingsRaw >> 1) & 1) === 0) {
    const mask = meshMask(sprite, rect, version, out.width, out.height);
    // Upstream blends the mask over every pixel with premultiplied alpha, so a
    // pixel it keeps loses its colour too when its alpha is 0.
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] === 0 || out.data[i * 4 + 3] === 0) out.data.fill(0, i * 4, i * 4 + 4);
    }
  }
  return flipRows(out);
}

/**
 * The size {@link cutSprite} cuts out of a `textureWidth x textureHeight`
 * texture, resized first for a variant atlas, with a `Rotate90` packing
 * turned back. Internal: for `imageInfo`.
 *
 * @throws {CorruptError} when the texture resizes to less than a pixel, the
 *   rectangle does not lie in it, or the result is past the size cap
 */
export function spriteSize(
  rect: SpriteRect,
  textureWidth: number,
  textureHeight: number,
): { width: number; height: number } {
  const { width, height } = locateCut(rect, textureWidth, textureHeight);
  const packed = (rect.settingsRaw & 1) === 1;
  const turned = packed && ((rect.settingsRaw >> 2) & 0xf) === SpritePackingRotation.Rotate90;
  return turned ? { width: height, height: width } : { width, height };
}

/** Unity's largest texture side (its `SystemInfo.maxTextureSize` page). */
const MAX_SIDE = 16384;

/**
 * The most pixels a resized sprite may have per pixel of its texture. A
 * variant atlas' scale is 0.1 to 1 (Unity's Variant Sprite Atlas manual
 * page), so a whole atlas grows 100 times at most; the rest is room for the
 * rounding of its sides.
 */
const MAX_GROWTH = 128;

/**
 * The size a sprite's texture is resized to, and where the sprite is in it.
 * Upstream resizes to any size; here the result is capped, as a small
 * `downscaleMultiplier` makes gigabytes of a few bytes (#376).
 *
 * @throws {CorruptError} what {@link scaledSize} and {@link cutRect} throw,
 *   and when the result has more than {@link MAX_GROWTH} times the texture's
 *   pixels, or a side over both {@link MAX_SIDE} and the texture's
 */
function locateCut(
  rect: SpriteRect,
  textureWidth: number,
  textureHeight: number,
): {
  size: { width: number; height: number };
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const size = scaledSize(rect, textureWidth, textureHeight);
  const cut = cutRect(rect.textureRect, size.width, size.height);
  const { width, height } = cut;
  if (
    width > Math.max(MAX_SIDE, textureWidth) ||
    height > Math.max(MAX_SIDE, textureHeight) ||
    width * height > textureWidth * textureHeight * MAX_GROWTH
  ) {
    throw new CorruptError(
      `sprite downscaleMultiplier ${rect.downscaleMultiplier} makes a ${width} x ${height} ` +
        `sprite of its ${textureWidth} x ${textureHeight} texture, expected sides up to ` +
        `${MAX_SIDE} and at most ${MAX_GROWTH} times the texture's pixels`,
    );
  }
  return { size, ...cut };
}

/**
 * The size upstream resizes a sprite's texture to before cutting it: for a
 * `downscaleMultiplier` above 0 and not 1 (a variant atlas, scaled down by
 * it), the texture's size divided by it in floats and truncated, as
 * `(int)(m_Width / downscaleMultiplier)`; otherwise the texture's own. 0, the
 * value before 2017.1, means none.
 *
 * @throws {CorruptError} when that is not at least one pixel, or past 32 bits
 */
function scaledSize(
  rect: SpriteRect,
  width: number,
  height: number,
): { width: number; height: number } {
  const multiplier = rect.downscaleMultiplier ?? 0;
  if (!(multiplier > 0) || multiplier === 1) return { width, height };
  const scaled = {
    width: Math.trunc(f32(width / multiplier)),
    height: Math.trunc(f32(height / multiplier)),
  };
  const { width: w, height: h } = scaled;
  if (!(w >= 1 && h >= 1 && Math.max(w, h) < 2 ** 31)) {
    throw new CorruptError(
      `sprite downscaleMultiplier ${multiplier} resizes its ${width} x ${height} texture to ` +
        `${w} x ${h}`,
    );
  }
  return scaled;
}

/**
 * Where upstream cuts `textureRect` out of its texture: widened to whole
 * pixels, its far edges clipped to the texture.
 *
 * @throws {CorruptError} when the result is empty or starts outside the texture
 */
function cutRect(
  tr: Rectf,
  textureWidth: number,
  textureHeight: number,
): { x: number; y: number; width: number; height: number } {
  const x = Math.floor(tr.x);
  const y = Math.floor(tr.y);
  const right = Math.min(Math.ceil(f32(tr.x + tr.width)), textureWidth);
  const top = Math.min(Math.ceil(f32(tr.y + tr.height)), textureHeight);
  const width = right - x;
  const height = top - y;
  if (!(x >= 0 && y >= 0 && width > 0 && height > 0)) {
    throw new CorruptError(
      `sprite textureRect (${tr.x}, ${tr.y}) ${tr.width} x ${tr.height} does not lie in its ` +
        `${textureWidth} x ${textureHeight} texture`,
    );
  }
  return { x, y, width, height };
}

/** `width x height` pixels from (`x`, `y`) up, of a top-down image, rows bottom first. */
function crop(image: RgbaImage, x: number, y: number, width: number, height: number): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row++) {
    const from = ((image.height - 1 - (y + row)) * image.width + x) * 4;
    data.set(image.data.subarray(from, from + width * 4), row * width * 4);
  }
  return { data, width, height };
}

/**
 * Undo a packer's flip or rotation (upstream's `RotateAndFlip` switch), on
 * rows bottom first as upstream holds them. `Rotate90` is upstream's
 * ImageSharp `Rotate(270)` on those rows: output pixel (x, y) is input pixel
 * (width - 1 - y, x), counting y from the first stored row.
 *
 * ponytail: `Rotate90`'s direction follows upstream and is unverified against
 * Unity's packer (no fixture has one; UnityPy's opposite turn mistranslates
 * the same upstream call). A real Rotate90 sprite's mesh UV0 against its
 * positions settles it (#160).
 *
 * @throws {UnsupportedError} for a value `SpritePackingRotation` does not
 *   define, which upstream leaves as it is
 */
function unpack(image: RgbaImage, rotation: number): RgbaImage {
  const { data, width, height } = image;
  const out = new Uint8Array(data.length);
  const copy = (toPixel: number, fromX: number, fromY: number) => {
    const to = toPixel * 4;
    const from = (fromY * width + fromX) * 4;
    out[to] = data[from]!;
    out[to + 1] = data[from + 1]!;
    out[to + 2] = data[from + 2]!;
    out[to + 3] = data[from + 3]!;
  };
  switch (rotation) {
    case SpritePackingRotation.None:
      return image;
    case SpritePackingRotation.FlipHorizontal:
    case SpritePackingRotation.FlipVertical:
    case SpritePackingRotation.Rotate180: {
      const flipX = rotation !== SpritePackingRotation.FlipVertical;
      const flipY = rotation !== SpritePackingRotation.FlipHorizontal;
      for (let row = 0; row < height; row++) {
        for (let col = 0; col < width; col++) {
          copy(row * width + col, flipX ? width - 1 - col : col, flipY ? height - 1 - row : row);
        }
      }
      return { data: out, width, height };
    }
    case SpritePackingRotation.Rotate90:
      // Output (col, row), `height` wide and `width` high, is input (width - 1 - row, col).
      for (let row = 0; row < width; row++) {
        for (let col = 0; col < height; col++) copy(row * height + col, width - 1 - row, col);
      }
      return { data: out, width: height, height: width };
    default:
      throw new UnsupportedError(
        "sprite packing rotation",
        rotation,
        "SpritePackingRotation defines 0 to 4",
      );
  }
}

/** Reverse the rows, into a new image: bottom first to top first. */
function flipRows({ data, width, height }: RgbaImage): RgbaImage {
  const out = new Uint8Array(data.length);
  const stride = width * 4;
  for (let row = 0; row < height; row++) {
    out.set(data.subarray(row * stride, row * stride + stride), (height - 1 - row) * stride);
  }
  return { data: out, width, height };
}

// --- the tight mesh mask ------------------------------------------------------------

type Point = readonly [x: number, y: number];

/**
 * 1 for each pixel of a `width x height` image (rows bottom first) inside the
 * sprite's mesh, 0 outside: upstream's mask. Its triangles are moved from
 * units to the image's pixels by `m_PixelsToUnits`, the pivot and
 * `textureRectOffset`, and filled one by one.
 *
 * Upstream sizes the mask like the cut rectangle and draws it over the
 * unrotated image; for a `Rotate90` sprite that is not square the two sizes
 * differ, and the mask here is the image's size.
 */
function meshMask(
  sprite: SpriteShape,
  rect: SpriteRect,
  version: UnityVersion,
  width: number,
  height: number,
): Uint8Array {
  const scale = sprite.m_PixelsToUnits;
  // Upstream's default pivot, for files before 5.4.1p3 that have none.
  const pivot = sprite.m_Pivot ?? { x: 0.5, y: 0.5 };
  const dx = f32(f32(sprite.m_Rect.width * pivot.x) - rect.textureRectOffset.x);
  const dy = f32(f32(sprite.m_Rect.height * pivot.y) - rect.textureRectOffset.y);
  const mask = new Uint8Array(width * height);
  for (const triangle of meshTriangles(sprite, version)) {
    const moved = triangle.map(
      ([x, y]): Point => [f32(f32(x * scale) + dx), f32(f32(y * scale) + dy)],
    );
    fillTriangle(mask, width, height, moved);
  }
  return mask;
}

/**
 * Upstream `GetTriangles`: the sprite mesh's triangles, as x and y in units.
 * Before 5.6 from `vertices` and `indices`; from 5.6 from each sub-mesh of
 * `m_VertexData` and `m_IndexBuffer` (`UInt16`, little-endian, as upstream
 * reads it), whatever the sub-mesh's topology. A 6000.6 packed sprite's mesh
 * is read the same way.
 *
 * One triangle at a time, and a vertex only when an index names it, so that
 * sub-meshes over the same data do not multiply it in memory (#409). Sub-meshes
 * may share vertices, but their indices together must fit `m_IndexBuffer`:
 * upstream has no such limit.
 *
 * @throws {UnsupportedError} for positions that are not 32-bit floats, a
 *   vertex format upstream does not know, or a 6000.6 `m_IndexFormat` that
 *   is not `UInt16`
 * @throws {CorruptError} for positions of 0 components, an index past its
 *   vertices, a read past the vertex or index data, or sub-meshes with more
 *   indices in all than `m_IndexBuffer` holds
 */
function* meshTriangles(sprite: SpriteShape, version: UnityVersion): Generator<Point[]> {
  const rd = sprite.m_RD;
  if (rd.vertices && rd.indices) {
    const { vertices, indices } = rd;
    for (let i = 0; i + 2 < indices.length; i += 3) {
      yield [indices[i]!, indices[i + 1]!, indices[i + 2]!].map((index): Point => {
        const vertex = vertices[index];
        if (!vertex) throw new CorruptError(`sprite mesh index ${index} is past its vertices`);
        return [vertex.pos.x, vertex.pos.y];
      });
    }
    return;
  }

  const vd = rd.m_VertexData;
  const channel = vd?.m_Channels[0];
  if (!vd || !channel || !rd.m_SubMeshes || !rd.m_IndexBuffer) {
    throw new CorruptError("sprite has no mesh: m_RD has neither vertices nor m_VertexData");
  }
  if (channel.format !== 0) {
    throw new UnsupportedError(
      "sprite vertex format",
      channel.format,
      "upstream reads sprite positions as 32-bit floats only",
    );
  }
  // Vertices of no bytes would be any number of them in any data (#376).
  if ((channel.dimension & 0xf) === 0) {
    throw new CorruptError(
      `sprite position channel has dimension ${channel.dimension}, which is 0 components, ` +
        `expected 3`,
    );
  }
  // 6000.6's packed sprites say how their indices are stored; every fixture's are UInt16 (0).
  const indexFormat = rd.m_IndexFormat ?? 0;
  if (indexFormat !== 0) {
    throw new UnsupportedError(
      "sprite index format",
      indexFormat,
      "sprite mesh indices are read as UInt16 (IndexFormat 0) only",
    );
  }
  const stream = streamLayout(vd.m_Channels, vd.m_VertexCount, version)[channel.stream]!;
  const vertexData = view(vd.m_DataSize);
  const indexData = view(rd.m_IndexBuffer);
  let indexBytes = 0;
  for (const subMesh of rd.m_SubMeshes) {
    const vertexAt = (v: number) =>
      stream.offset + (subMesh.firstVertex + v) * stream.stride + channel.offset;
    // The last vertex, before any is read: the count may be far past the data.
    // Upstream reads three floats per vertex and keeps x and y.
    const last = subMesh.vertexCount - 1;
    if (last >= 0 && vertexAt(last) + 12 > vertexData.byteLength) {
      throw new CorruptError(
        `sprite vertex ${subMesh.firstVertex + last} at byte ${vertexAt(last)} runs past the ` +
          `${vertexData.byteLength} bytes of m_DataSize`,
      );
    }
    const count = Math.floor(subMesh.indexCount / 3);
    if (subMesh.firstByte + count * 6 > indexData.byteLength) {
      throw new CorruptError(
        `sprite sub-mesh indices ${subMesh.firstByte}+${count * 6} run past the ` +
          `${indexData.byteLength} bytes of m_IndexBuffer`,
      );
    }
    indexBytes += count * 6;
    if (indexBytes > indexData.byteLength) {
      throw new CorruptError(
        `sprite sub-meshes have ${indexBytes} bytes of indices or more in all, expected at most ` +
          `the ${indexData.byteLength} bytes of m_IndexBuffer`,
      );
    }
    for (let t = 0; t < count; t++) {
      const triangle: Point[] = [];
      for (let k = 0; k < 3; k++) {
        const index = indexData.getUint16(subMesh.firstByte + (t * 3 + k) * 2, true);
        const v = index - subMesh.firstVertex;
        if (v < 0 || v > last) {
          throw new CorruptError(
            `sprite mesh index ${index} is outside its sub-mesh's vertices ` +
              `${subMesh.firstVertex}..${subMesh.firstVertex + subMesh.vertexCount - 1}`,
          );
        }
        const at = vertexAt(v);
        triangle.push([vertexData.getFloat32(at, true), vertexData.getFloat32(at + 4, true)]);
      }
      yield triangle;
    }
  }
}

/** A `DataView` over exactly `bytes`. */
function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Upstream `VertexData.GetStreams` (5.0+): each stream's offset and vertex
 * size, from the channels in it, streams padded to 16 bytes.
 */
function streamLayout(
  channels: readonly { stream: number; format: number; dimension: number }[],
  vertexCount: number,
  version: UnityVersion,
): { offset: number; stride: number }[] {
  const count = Math.max(...channels.map((c) => c.stream)) + 1;
  const streams: { offset: number; stride: number }[] = [];
  let offset = 0;
  for (let s = 0; s < count; s++) {
    let stride = 0;
    for (const channel of channels) {
      // Upstream `ChannelInfo` keeps the low 4 bits of `dimension`.
      const dimension = channel.dimension & 0xf;
      if (channel.stream === s && dimension > 0) {
        stride += dimension * vertexFormatSize(channel.format, version);
      }
    }
    streams.push({ offset, stride });
    offset = Math.ceil((offset + vertexCount * stride) / 16) * 16;
  }
  return streams;
}

/**
 * Bytes per component of a vertex format (upstream `MeshHelper.ToVertexFormat`
 * and `GetFormatSize`): Unity numbered the formats differently before 2017,
 * and again before 2019.
 *
 * @throws {UnsupportedError} for a number the version's numbering does not have
 */
function vertexFormatSize(format: number, [major]: UnityVersion): number {
  const sizes =
    major < 2017
      ? [4, 2, 1, 1, 4] // Float, Float16, Color, Byte, UInt32
      : major < 2019
        ? [4, 2, 1, 1, 1, 2, 2, 1, 1, 2, 2, 4, 4] // Float .. SInt32, Color at 2
        : [4, 2, 1, 1, 2, 2, 1, 1, 2, 2, 4, 4]; // Float, Float16, UNorm8 .. SInt32
  const size = sizes[format];
  if (size === undefined) {
    throw new UnsupportedError(
      "sprite vertex format",
      format,
      `not a vertex format of Unity ${major}`,
    );
  }
  return size;
}

// --- the triangle fill: derived from ImageSharp.Drawing (Apache-2.0) -----------------
//
// Everything from here to the end of this file is derived from ImageSharp.Drawing
// v1.0.0-beta15 (https://github.com/SixLabors/ImageSharp.Drawing, tag
// v1.0.0-beta15), Copyright (c) Six Labors, licensed under the Apache License,
// Version 2.0 (see LICENSE-APACHE in this package). It is a modified TypeScript
// translation of parts of these files of that tag:
//   src/ImageSharp.Drawing/Shapes/Rasterization/ScanEdge.cs (`line`)
//   src/ImageSharp.Drawing/Shapes/Rasterization/ScanEdgeCollection.Build.cs
//     (`scanEdges`: EdgeCategory, ApplyVertexCategory; `snap`: RoundY)
//   src/ImageSharp.Drawing/Shapes/Rasterization/RasterizerExtensions.cs
//     (`addSpan`: ScanCurrentSubpixelLineInto)
//   src/ImageSharp.Drawing/Shapes/Rasterization/PolygonScanner.cs and
//     ActiveEdgeList.cs (ScanOddEven), and
//     Processing/Processors/Drawing/FillPathProcessor{TPixel}.cs (`fillTriangle`)
//   src/ImageSharp.Drawing/Shapes/InternalPath.cs (Simplify: `near`, `collinear`)
//   src/ImageSharp.Drawing/Shapes/Helpers/TopologyUtilities.cs (EnsureOrientation)
// Changes: translated from C# to TypeScript; cut down to filling one closed
// triangle into a 0/1 mask, without antialiasing, with the odd-even rule; the
// memory pools, sort helpers and spans are replaced by plain arrays. It is kept
// derived on purpose: upstream AssetStudio fills sprite meshes with this exact
// version, and the mask has to match its output to the pixel.

/**
 * Fill one triangle into `mask` (rows bottom first) as ImageSharp.Drawing
 * 1.0.0-beta15's `FillPathProcessor` fills a polygon without antialiasing,
 * which is what upstream's mask uses, so the mask agrees with upstream's to
 * the pixel (#34). Derived from its code (see above), in 32-bit floats as it
 * computes:
 *
 * - A triangle whose last corner is within 0.2 px of its first (on both axes),
 *   or whose corners are collinear (cross product within 0.003), is dropped.
 * - The corners' y is snapped to the nearest eighth (half away from zero), x
 *   is kept.
 * - Each pixel row is sampled on eight lines, at its y plus 0/8 to 7/8. On a
 *   line through the triangle, the span between its two edges adds, to each
 *   pixel it crosses, the part of the pixel's width it covers, divided by
 *   eight; the pixels at its two ends each add their own part, even when both
 *   ends are in one pixel (then that pixel adds `(1 + span) / 8`). A line
 *   through a lone top or bottom corner is a span of width 0.
 * - A pixel is filled when the sum reaches 0.5. Only the pixels of the
 *   triangle's bounding box, widened to whole pixels, are sampled.
 */
function fillTriangle(mask: Uint8Array, width: number, height: number, corners: Point[]): void {
  let [a, b, c] = corners as [Point, Point, Point];
  if (near(a, c) || collinear(a, b, c) || collinear(b, c, a)) return;
  // Clockwise in y-down terms (a positive shoelace sum), as ImageSharp orders a lone ring.
  let sum = 0;
  for (const [p, q] of [
    [a, b],
    [b, c],
    [c, a],
  ] as const) {
    sum = f32(sum + f32(f32(p[0] * q[1]) - f32(q[0] * p[1])));
  }
  if (sum < 0) [b, c] = [c, b];

  const ring = [a, b, c].map(([x, y]): Point => [x, snap(y)]);
  const edges = scanEdges(ring);

  const xs = [a[0], b[0], c[0]];
  const ys = [a[1], b[1], c[1]];
  const left = Math.max(Math.floor(Math.min(...xs)), 0);
  const right = Math.min(Math.ceil(Math.max(...xs)), width);
  const bottom = Math.max(Math.floor(Math.min(...ys)), 0);
  const top = Math.min(Math.ceil(Math.max(...ys)), height);
  const span = right - left;
  if (span <= 0 || edges.length === 0) return;

  const coverage = new Float32Array(span);
  for (let row = bottom; row < top; row++) {
    coverage.fill(0);
    for (let sub = 0; sub < 8; sub++) {
      const y = row + sub / 8;
      const hits: number[] = [];
      for (const edge of edges) {
        if (y < edge.y0 || y > edge.y1) continue;
        const x = f32(f32(edge.p * y) + edge.q);
        const times = y === edge.y0 ? edge.emit0 : y === edge.y1 ? edge.emit1 : 1;
        for (let t = 0; t < times; t++) hits.push(x);
      }
      hits.sort((m, n) => m - n);
      for (let h = 0; h + 1 < hits.length; h += 2) {
        addSpan(coverage, hits[h]! - left, hits[h + 1]! - left);
      }
    }
    for (let i = 0; i < span; i++) if (coverage[i]! >= 0.5) mask[row * width + left + i] = 1;
  }
}

/**
 * One sample line over `[start, end]`, relative to the box's left edge, into
 * `coverage`: an eighth of the part of each pixel it covers.
 */
function addSpan(coverage: Float32Array, spanStart: number, spanEnd: number): void {
  const start = f32(spanStart);
  const end = f32(spanEnd);
  const startX = Math.floor(start);
  const endX = Math.floor(end);
  if (startX >= 0 && startX < coverage.length) {
    coverage[startX] = f32(coverage[startX]! + f32(startX + 1 - start) / 8);
  }
  if (endX >= 0 && endX < coverage.length) {
    coverage[endX] = f32(coverage[endX]! + f32(end - endX) / 8);
  }
  for (let x = Math.max(startX + 1, 0); x < Math.min(endX, coverage.length); x++) {
    coverage[x] = f32(coverage[x]! + 0.125);
  }
}

/** A non-horizontal edge, top (`y0`) to bottom, with `x = p * y + q`. */
interface ScanEdge {
  y0: number;
  y1: number;
  p: number;
  q: number;
  /** How many times the sample line through `y0` / `y1` counts this edge. */
  emit0: number;
  emit1: number;
}

/**
 * The triangle's non-horizontal edges, top to bottom, each with how often a
 * sample line through one of its ends counts it: twice where it meets a
 * horizontal edge on the outside of a corner, once or not at all otherwise,
 * so a line through a corner gives the triangle's two sides exactly.
 */
function scanEdges(ring: Point[]): ScanEdge[] {
  const n = ring.length;
  // 0 up, 1 down, 2 left, 3 right: the direction of edge i, ring[i] -> ring[i + 1].
  const kind = ring.map(([x, y], i) => {
    const [nx, ny] = ring[(i + 1) % n]!;
    if (y === ny) return x < nx ? 3 : 2;
    return y < ny ? 1 : 0;
  });
  // [emit at the end of the incoming edge, at the start of the outgoing one], by kinds.
  const EMITS = [
    [
      [0, 1],
      [1, 1],
      [2, 0],
      [1, 0],
    ],
    [
      [1, 1],
      [0, 1],
      [1, 0],
      [2, 0],
    ],
    [
      [0, 1],
      [0, 2],
      [0, 0],
      [0, 0],
    ],
    [
      [0, 2],
      [0, 1],
      [0, 0],
      [0, 0],
    ],
  ];
  const start = new Array<number>(n).fill(0);
  const end = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const before = (i + n - 1) % n;
    const [emitEnd, emitStart] = EMITS[kind[before]!]![kind[i]!]!;
    end[before] = emitEnd!;
    start[i] = emitStart!;
  }
  const edges: ScanEdge[] = [];
  for (let i = 0; i < n; i++) {
    if (kind[i]! >= 2) continue;
    let from = ring[i]!;
    let to = ring[(i + 1) % n]!;
    let emit0 = start[i]!;
    let emit1 = end[i]!;
    if (kind[i] === 0) [from, to, emit0, emit1] = [to, from, emit1, emit0];
    edges.push({ ...line(from, to), y0: from[1], y1: to[1], emit0, emit1 });
  }
  return edges;
}

/** `x = p * y + q` through two points, centred first as ImageSharp does for accuracy. */
function line([x0, y0]: Point, [x1, y1]: Point): { p: number; q: number } {
  const dy = f32(y1 - y0);
  const cx = f32(f32(x0 + x1) * 0.5);
  const cy = f32(f32(y0 + y1) * 0.5);
  const [ax, ay, bx, by] = [f32(x0 - cx), f32(y0 - cy), f32(x1 - cx), f32(y1 - cy)];
  const p = f32(f32(bx - ax) / dy);
  const q = f32(f32(f32(ax * by) - f32(bx * ay)) / dy);
  return { p, q: f32(q + f32(cx - f32(p * cy))) };
}

/** `y` to the nearest eighth, halves away from zero. */
function snap(y: number): number {
  const scaled = f32(y * 8);
  return (Math.sign(scaled) * Math.round(Math.abs(scaled))) / 8;
}

/** Whether two points are within 0.2 of each other on both axes. */
function near([ax, ay]: Point, [bx, by]: Point): boolean {
  const limit = f32(0.2);
  return Math.abs(f32(ax - bx)) < limit && Math.abs(f32(ay - by)) < limit;
}

/** Whether `q` is on the line `p`-`r`, within ImageSharp's 0.003 cross-product tolerance. */
function collinear([px, py]: Point, [qx, qy]: Point, [rx, ry]: Point): boolean {
  const cross = f32(f32(f32(qy - py) * f32(rx - qx)) - f32(f32(qx - px) * f32(ry - qy)));
  const limit = f32(0.003);
  return cross > -limit && cross < limit;
}
