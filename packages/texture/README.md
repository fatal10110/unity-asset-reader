# unity-asset-reader-texture

[![npm version](https://img.shields.io/npm/v/unity-asset-reader-texture?logo=npm)](https://www.npmjs.com/package/unity-asset-reader-texture)

Turns Unity `Texture2D` and `Sprite` objects into RGBA pixels that you can draw on a canvas or save
as a PNG. A `Texture2D` is an image; a `Sprite` is a part of one, often of an atlas (one big texture
that holds many sprites). It works on files read by
[`unity-asset-reader`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md),
in browsers, Web Workers and Node.js.

- **The output is always the same**, whatever format Unity stored: 8-bit RGBA, top row first, as
  `{ data, width, height }`.
- **Plain formats** (uncompressed ones, such as RGBA32, RGB565 or RHalf) are converted in TypeScript.
- **Block-compressed and Crunch formats** (BC1-BC7, ETC, EAC, PVRTC, ASTC, ATC) are decoded by
  [`texture2ddecoder-wasm`](https://www.npmjs.com/package/texture2ddecoder-wasm), a small
  WebAssembly module (about 175 KB in two files). It is single-threaded, so your server needs no
  special headers (COOP/COEP).

## Install

```bash
npm install unity-asset-reader unity-asset-reader-texture
```

`unity-asset-reader` is a peer dependency, so your app has exactly one copy of the parser. This
package needs version `^2.1.0` of it.
`texture2ddecoder-wasm` is installed with this package.

## Quick start

Save every image of a bundle as a PNG file, in Node.js:

```js
import { readFileSync, writeFileSync } from "node:fs";
import { load } from "unity-asset-reader";
import { encodePng, images } from "unity-asset-reader-texture";

const env = load({ name: "ui.bundle", data: readFileSync("ui.bundle") });
for await (const image of images(env)) {
  const { kind, name, pathId, rgba, width, height } = image;
  if (width === 0 || height === 0) continue; // a dynamic font's empty texture has no PNG
  // The name comes from the game's file: replace what a file name cannot hold.
  const file = `${kind}-${name.replace(/[\\/:*?"<>|]/g, "_")}-${pathId}.png`;
  writeFileSync(file, encodePng({ data: rgba, width, height }));
}
```

`images` decodes every texture and sprite of the files you loaded. In Node.js the WASM decoder loads
by itself. In a browser, tell it where the WASM files are:
`images(env, { wasmPath: "/wasm" })`. See
[Where the WASM files come from](#where-the-wasm-files-come-from).

## Common tasks

### Go through the images of a file

`env.assets()` lists everything in the files. Pick the images, and decode the ones you need:

```ts
import { load } from "unity-asset-reader";
import { isImage, imageInfo, decodeImage, images } from "unity-asset-reader-texture";

const env = load([{ name: "ui.bundle", data: bundleBytes }]);

for (const asset of env.assets()) {
  if (isImage(asset)) {                     // a Texture2D or Sprite asset
    const info = imageInfo(asset);          // size, format, ...: nothing is decoded
    const image = await decodeImage(asset); // the same, and the pixels in image.rgba
  }
}
for await (const image of images(env)) {    // or: every texture and sprite, decoded
  console.log(image.kind, image.name, image.width, image.height, image.formatName);
}
```

- **`isImage(asset)`** is `true` for a `Texture2D` or `Sprite` asset, and narrows its type in
  TypeScript.
- **`decodeImage(asset, options?)`** returns `imageInfo(asset)` plus `rgba`: RGBA pixels, top row
  first, `width * height * 4` bytes. A Sprite is cut out of its texture or atlas.
- **`images(env, options?)`** decodes every Texture2D and Sprite, in `env.assets()` order.
  - It also finds the sprites that only an atlas holds: see
    [Unity 6000.6 packed sprites](#unity-60006-packed-sprites).
  - An image that fails to decode throws. To go on with the others, pass `onError: "skip"` or a
    function: see [Skip the images that fail](#skip-the-images-that-fail).
  - It decodes an atlas once for the sprites that share it: see
    [Reuse an atlas across sprites](#reuse-an-atlas-across-sprites).
  - It gives the event loop a turn between images, about every 8 ms, so a page stays responsive.

### Skip the images that fail

Pass `images` a function as `onError` to get the images that decode and learn which ones do not:

```ts
const decoded = images(env, {
  onError: ({ where, error }) => console.warn(where.file, where.pathId, error.message),
});
for await (const image of decoded) show(image);
```

- The function is called once per image left out, with the error it failed with.
- `where` holds the `file` and `pathId` of the image. For a sprite that only an atlas holds
  ([Unity 6000.6](#unity-60006-packed-sprites)) they are those of the atlas, and `where.part` is
  `{ kind: "sprite", index }`. An atlas that cannot be read is reported once, without a `part`.
- An error that the function throws ends the loop.
- When the WASM decoder itself cannot load, `images` throws, whatever `onError` is.

### Read image metadata without decoding

**`imageInfo(asset)`** describes an image without decoding it. It is synchronous and needs no WASM.
It reads no image data either, so it works when the `.resS` file (where Unity can keep a texture's
data, outside the object) is not loaded. It returns:

- `kind`, `name`, `path`, `pathId`, `file`
- `width`, `height`
- `mipCount`: how many sizes are stored (see [Mip levels](#mip-levels))
- `format`: the number of Unity's texture format, a `TextureFormat` value
- `formatName`: for example `"DXT5"`
- `compression`: `"none"`, `"bc"`, `"etc"`, `"etc2"`, `"eac"`, `"pvrtc"`, `"atc"`, `"astc"`,
  `"crunch"`, or `"unknown"` for a format number `TextureFormat` does not name
- `readable`, `filterMode`
- `colorSpace`: `"srgb"` or `"linear"`
- `wrapMode`: `{ u, v, w }`
- `platform`: the platform the file was built for, a `BuildTarget`
- `encodedSize`: bytes of stored image data, all mip levels
- `streamed`: whether the data is in a `.resS`

Each field's JSDoc names the Unity field it comes from.

For a **Sprite** (`info.kind === "Sprite"` narrows to it):

- `width` and `height` are the size of the cut-out image.
- The encoding fields are those of the texture it is cut from.
- `info.sprite` adds `rect`, `textureRect`, `pivot`, `border`, `pixelsPerUnit`, `packed`,
  `packingMode` (`"tight"` or `"rectangle"`), `rotation` (a `SpritePackingRotation`), `atlas`
  (the name of its atlas, when that is loaded) and `texture` (the texture's own `imageInfo`).

### Draw an image on a canvas

```js
const { rgba, width, height } = await decodeImage(asset, { wasmPath: "/wasm" });
const image = new ImageData(new Uint8ClampedArray(rgba), width, height);
canvas.getContext("2d").putImageData(image, 0, 0);
```

`wasmPath` is where your site serves the WASM files
([how to set it up](#where-the-wasm-files-come-from)). Pass it to every call, or call
`initTexture({ wasmPath })` once at the start.

### Save a PNG

`encodePng` turns the pixels into a PNG file, in browsers and Node.js alike:

```js
import { writeFileSync } from "node:fs";

const { rgba, width, height } = await decodeImage(asset);
writeFileSync("out.png", encodePng({ data: rgba, width, height }));
```

`encodePng` is synchronous and does not compress: the file is about as large as the pixels
(`width * height * 4` bytes). It throws a `RangeError` for an image of 0 x 0 pixels.

`encodePngCompressed` makes a smaller file of the same pixels. It is async:

```js
writeFileSync("out.png", await encodePngCompressed({ data: rgba, width, height }));
```

It uses the platform's `CompressionStream`, which Chrome 80+, Firefox 113+, Safari 16.4+, Deno and
Node.js 18+ have. Without it the promise rejects with a `ReferenceError`.

For other formats, or more compression, hand the RGBA to an image library instead, for example
[`sharp`](https://www.npmjs.com/package/sharp):
`sharp(rgba, { raw: { width, height, channels: 4 } }).png().toFile("out.png")`.

### Compare a texture between two builds

`diffTexture` takes a modified `Texture2D` from core's `diff()` and compares its pixels in the two
builds:

```js
import { writeFileSync } from "node:fs";
import { diff } from "unity-asset-reader";
import { diffTexture, encodePng } from "unity-asset-reader-texture";

for (const entry of diff(oldEnv, newEnv)) {
  if (entry.change !== "modified" || entry.type !== "Texture2D") continue;
  const result = await diffTexture(entry);
  if (result.sizeChanged) {
    console.log(entry.path, "resized", result.before, "->", result.after);
  } else {
    console.log(entry.path, `${(result.changedShare * 100).toFixed(1)}% of pixels changed`);
    // The name comes from the game's file: replace what a file name cannot hold.
    const name = entry.name.replace(/[\\/:*?"<>|]/g, "_");
    writeFileSync(`${name}.diff.png`, encodePng(result.image));
  }
}
```

- Both sides' first mip level is decoded to RGBA. A pixel changed when any of its four bytes
  differs, so a format change alone (RGB24 to an opaque RGBA32) changes no pixel.
- `image` has the texture's size: opaque red where a pixel changed, transparent elsewhere.
- When the width or height differs, nothing is decoded or compared: the result is
  `{ sizeChanged: true, before, after }` with both sizes.
- In a browser, pass `{ wasmPath }` as the last argument, as for `decodeImage`.
- `diffTexture(before, after)` takes the two assets instead, for two textures matched some other
  way than by `diff()`.

### Reuse an atlas across sprites

`images` decodes each atlas once for the sprites that share it. While it runs, it keeps the decoded
textures it used last, up to 128 MiB of pixels (or one larger texture). So do not edit a texture's
bytes during the loop.

`decodeImage` and `decodeSprite` keep nothing between calls, so each call decodes the whole atlas
again. To avoid that, pass a map of your own as `decodedTextures`. `images` takes one too, and then
keeps no textures itself.

- Its keys are `ObjectReader`s of `Texture2D` objects, from `env.objects`.
- Its values are `RgbaImage`s: RGBA, top row first, as `decodeTexture2D` returns them.
- A texture that is not in the map is decoded and added. You can also add ones you decoded earlier.

```ts
import type { ObjectReader } from "unity-asset-reader";
import { images, type RgbaImage } from "unity-asset-reader-texture";

const decodedTextures = new Map<ObjectReader, RgbaImage>();
try {
  for await (const image of images(env, { decodedTextures })) {
    show(image); // sprites sharing an atlas reuse its pixels
  }
} finally {
  decodedTextures.clear();
}
```

Things to keep in mind:

- You decide when to clear the map. A 2048 x 2048 atlas takes 16 MiB.
- Treat the stored pixels as read-only, and remove an entry after you edit its source bytes.
- For a Texture2D, `decodeImage().rgba` is the array in the map. Do not change it, or transfer its
  buffer, while the map holds it. A sprite's pixels are always a separate array.
- Wait for each decode before you start the next. Two at once can decode the same texture twice.

### Use the low-level API

`decodeTexture2D` and `decodeSprite` work directly on the objects of `env.objects`. They do not load
the WASM decoder themselves: call `initTexture()` once, and wait for it, before the first
block-compressed or Crunch texture. Plain formats do not need it.

```ts
import { load, ClassID } from "unity-asset-reader";
import { initTexture, decodeTexture2D, decodeSprite } from "unity-asset-reader-texture";

await initTexture(); // Node.js: no options. Browsers: see "Where the WASM files come from".

const env = load([{ name: "ui.bundle", data: bundleBytes }]);
for (const obj of env.objects) {
  if (obj.type === ClassID.Texture2D) {
    const { data, width, height } = await decodeTexture2D(obj.read()); // RGBA, top row first
  }
  if (obj.type === ClassID.Sprite) {
    const { data, width, height } = await decodeSprite(obj, env); // its rectangle, cut out
  }
}
```

`decodeTexture2D` also decodes texture data that is not from a Unity file. Give it an object with
`m_Width`, `m_Height`, `m_TextureFormat` and `imageData`; every other Texture2D field is optional.
The rows of `imageData` are bottom row first, as Unity stores them.

```ts
import { TextureFormat } from "unity-asset-reader";
import { initTexture, decodeTexture2D } from "unity-asset-reader-texture";

await initTexture();

const { data } = await decodeTexture2D({
  m_Width: 256,
  m_Height: 256,
  m_TextureFormat: TextureFormat.DXT1Crunched,
  imageData: crunchBytes,
}, { crunch: "original" });
```

`crunch` matters for DXT1 and DXT5 Crunch data only, which has two variants: `"unity"` (Unity 2017.3
and later) and `"original"` (earlier). For a texture read from a Unity file, the package can tell.
For an object you built it cannot, and takes `"original"` unless you say otherwise.

### Where the WASM files come from

The WASM decoder is two files, `texture2ddecoder.js` and `texture2ddecoder.wasm`. Only
block-compressed and Crunch formats need them; the plain formats, those with `compression` `"none"`,
decode without them.

- **Node.js:** nothing to do. The files are found in the installed package.
- **Browser, from your own site:** copy the files into your public folder, and pass its URL:

  ```bash
  npx texture2ddecoder-copy-wasm public/wasm
  ```

  ```js
  await initTexture({ wasmPath: "/wasm" });
  ```

  Copy them again after every update of the packages, so that they match the installed version.
- **Browser, from a CDN:**

  ```js
  await initTexture({
    wasmPath: "https://cdn.jsdelivr.net/npm/texture2ddecoder-wasm@1/wasm",
  });
  ```

  `@1` is the latest 1.x. In production, use an exact version, 1.3.0 or later.

When the decoder loads:

- `decodeImage`, `images` and `diffTexture` load it at the first texture that needs it, from the
  `wasmPath` you give them. Calling `initTexture` first is optional.
- `decodeTexture2D`, `decodeSprite`, `decodeCubemap`, `decodeCubemapArray`, `decodeTexture2DArray`
  and `decodeTexture3D` need `initTexture()` called, and waited for, before.

The same code works in a Web Worker. The
[Bundler Guide](https://github.com/fatal10110/unity-asset-reader/blob/main/BUNDLER_GUIDE.md) has
complete setups for Vite, Next.js and pages without a bundler.

### Releasing the WASM memory

WASM memory never shrinks, so what one large decode needed stays in use as long as the page lives.
When you have finished decoding, release it:

```js
disposeTexture();
```

- Wait for the decodes in progress first: one that still needs the decoder may reject.
- Afterwards you can decode again. `decodeImage` and `images` load the decoder again, in a browser
  with the `wasmPath` you give them. The low-level functions need `initTexture()` again.
- Do not call `dispose()` of `texture2ddecoder-wasm` instead. This package would not notice, and the
  next decode in a browser would reject.

## Sprites

### How a sprite is found and cut

A sprite's pixels are in another object: a texture, or the texture of a `SpriteAtlas`. Both can be in
another file. So **pass the bundles that hold the texture and the atlas to the same `load()`.**

`decodeImage(asset)` and `decodeSprite(obj, env, options?)` then do the rest: they find the texture,
through the atlas when it is loaded, cut out the sprite's rectangle, and undo the flip or rotation
that the packer applied. `env` is the one that loaded the sprite.

Unity can pack a sprite "tight", by its outline, so its rectangle can show parts of its neighbours.
By default you get the whole rectangle. With `decodeSprite`'s `{ tightMesh: true }`, the pixels
outside the outline become transparent, as in AssetStudio.

### Variant atlases

A variant `SpriteAtlas` is a scaled copy of another atlas, its master. A sprite packed into a variant
is cut from that variant, at its size, as UnityPy does.

AssetStudio cuts it from the master atlas instead, when that is loaded. For the same result, use
`decodeSprite`'s `{ preferMasterAtlas: true }`. It takes the first loaded atlas that is not a
variant, lists the sprite and has render data. Without such an atlas, the variant is used.
`decodeImage` and `imageInfo` do not have this option.

### Unity 6000.6 packed sprites

From Unity 6000.6, the sprites packed into an atlas are no longer objects of their own: only the
`SpriteAtlas` holds them. `images` finds them by itself, at the place of their atlas. To list them
yourself, use `packedSprites(atlas)`. `imageInfo`, `decodeImage` and `decodeSprite` take its results
where they take a Sprite.

```ts
for (const atlas of env.assets("SpriteAtlas")) {
  for (const sprite of packedSprites(atlas)) {
    const { name, rgba, width, height } = await decodeImage(sprite);
  }
}
```

A packed sprite's `pathId` and `file` are those of its atlas, and its `path` is `undefined`. For an
atlas from before 6000.6, `packedSprites` returns `[]`: its sprites are `Sprite` objects.

### Sprite support

The test sprites were built by Unity 2019.4.41f2, 2022.3.62f3, 6000.3.25f1 and 6000.6.4f1.

| Sprite | Support |
|---|---|
| Cut from its own texture, in the object or in a `.resS` | Yes, at any rectangle and pivot, with a border |
| Packed into a `SpriteAtlas`, tight or rectangle packing | Yes, when the atlas is loaded (tested with Sprite Atlas V1) |
| Packed into a Unity 6000.6 `SpriteAtlas` | Yes, with `packedSprites`. A `Sprite` object that points at a loaded 6000.6 atlas is refused |
| Packed into a variant `SpriteAtlas` | Cut from the variant, or with `{ preferMasterAtlas: true }` from its master atlas |
| Turned by the packer: `FlipHorizontal`, `FlipVertical`, `Rotate180` | Undone |
| Turned by the packer: `Rotate90` | Undone as AssetStudio does; not confirmed on a real bundle ([#160](https://github.com/fatal10110/unity-asset-reader/issues/160)) |
| Pixels outside a tight mesh | Transparent with `{ tightMesh: true }` |
| Alpha in a second texture (Android, ETC1 "split alpha") | Merged, as UnityPy does; AssetStudio ignores it. Refused when the two textures differ in size. For 6000.6 atlases, tested on patched data only |
| Scaled atlas (`downscaleMultiplier` other than 1) | The texture is resized as AssetStudio does (bicubic), then the sprite is cut. Equal to AssetStudio to the byte on a 2019.4 atlas; only close on a 6000.6 one ([#230](https://github.com/fatal10110/unity-asset-reader/issues/230)). A `CorruptError` when the result would have a side over 16384 pixels (and over the texture's), or over 128 times the texture's pixels |

## API reference

Every export. The parameters, return values and errors of each one are in the JSDoc of the package's
type declarations, which your editor shows on hover.

| Export | What |
|---|---|
| `isImage(asset)` | Whether an asset is a `Texture2D` or `Sprite` (an `ImageAsset`); a type guard |
| `imageInfo(asset)` | The `ImageInfo` of an image asset or a `PackedSprite`. Sync, no WASM, reads no image data |
| `decodeImage(asset, options?)` | Decode an image asset or a `PackedSprite`: its `ImageInfo` plus `rgba`, top row first. Loads the WASM when a texture first needs it |
| `images(env, options?)` | Async generator: every `Texture2D`, `Sprite` and 6000.6 packed sprite of `env`, decoded |
| `packedSprites(atlas)` | The sprites a Unity 6000.6 `SpriteAtlas` asset holds itself, as `PackedSprite`s; `[]` before 6000.6 |
| `PackedSprite` | `{ type: "PackedSprite", name, atlas, index }`: one of them, by its `renderDataMap` index |
| `ImageAsset` | `Asset<"Texture2D" \| "Sprite">` |
| `ImageInfo`, `TextureImageInfo`, `SpriteImageInfo`, `SpriteInfo` | What `imageInfo` returns; `kind` tells the two apart |
| `ImageCompression` | `compression`'s values |
| `DecodedImage` | `ImageInfo & { rgba }` |
| `DecodeImageOptions`, `ImagesOptions` | `{ wasmPath?, decodedTextures? }`, and `{ wasmPath?, decodedTextures?, onError? }` |
| `initTexture(options?)` | Load the WASM decoder; see [Where the WASM files come from](#where-the-wasm-files-come-from) |
| `disposeTexture()` | Release the WASM decoder and its memory, sync; see [Releasing the WASM memory](#releasing-the-wasm-memory) |
| `InitTextureOptions` | `{ wasmPath?, locateFile? }`, passed to `texture2ddecoder-wasm`'s `initialize` |
| `decodeTexture2D(texture, options?)` | A `Texture2D`, as `obj.read()` returns it or built by hand (only `m_Width`, `m_Height`, `m_TextureFormat`, `imageData` required), to RGBA, top row first |
| `DecodeTexture2DOptions` | `{ crunch?, mip? }`: `"unity"` or `"original"`, the Crunch variant of hand-built DXT Crunch data; the mip level to decode (default 0) |
| `decodeCubemap(cubemap, options?)` | A `Cubemap`'s six faces at one mip level, as `RgbaImage[]` in Unity's `CubemapFace` order (+X, -X, +Y, -Y, +Z, -Z), each top row first |
| `decodeCubemapArray(array, options?)` | The six faces of every cube of a `CubemapArray` at one mip level, as one flat `RgbaImage[]`: face `f` (in `CubemapFace` order) of cube `c` is `images[c * 6 + f]` |
| `decodeTexture2DArray(array, options?)` | Every slice of a `Texture2DArray` at one mip level, as `RgbaImage[]` in slice order |
| `decodeTexture3D(texture, options?)` | The depth slices of one mip level of a `Texture3D`, as `RgbaImage[]`: `max(1, depth >> mip)` of them, front to back |
| `DecodeLayersOptions` | `{ mip? }`: the mip level to decode (default 0), for the four functions above |
| `decodeSprite(obj, env, options?)` | A `Sprite` (or a `PackedSprite`) to RGBA, top row first, cut out of its texture or atlas |
| `DecodeSpriteOptions` | `{ tightMesh?, preferMasterAtlas?, decodedTextures? }` |
| `convertPlain(data, width, height, format)` | One plain-format image to RGBA, rows **as stored** (bottom row first), without the console handling of [Platforms](#platforms). `decodeTexture2D` is usually what you want |
| `RgbaImage` | `{ data, width, height }`: 4 bytes per pixel, R G B A |
| `encodePng(image)` | An `RgbaImage`, top row first, to a PNG file (8-bit RGBA, uncompressed deflate), sync |
| `encodePngCompressed(image)` | The same PNG, rows filtered and deflated by the platform's `CompressionStream`: a promise of a smaller file of the same pixels |
| `diffTexture(entry, options?)`, `diffTexture(before, after, options?)` | A modified `Texture2D` of core's `diff()`, or its two sides, compared pixel by pixel after decoding. Loads the WASM on first use |
| `TextureDiff`, `TexturePixelDiff`, `TextureSizeChange` | What `diffTexture` returns: `{ sizeChanged: false, width, height, changedPixels, changedShare, image }`, or `{ sizeChanged: true, before, after }` when the sizes differ |

## Texture formats

Every format in this table decodes. All others are refused: see [Not supported](#not-supported).
The **Tested on** column says on what data (see [How it is tested](#how-it-is-tested)):

- **editor-built:** a texture made by the Unity editor, of the versions in brackets.
- **synthetic:** generated data, not made by the Unity editor.

| Group | Formats | Decoded by | Tested on |
|---|---|---|---|
| Plain | `Alpha8`, `ARGB4444`, `RGB24`, `RGBA32`, `ARGB32`, `RGB565`, `R16`, `RGBA4444`, `BGRA32`, `RHalf`, `RGHalf`, `RGBAHalf`, `RFloat`, `RGFloat`, `RGBAFloat`, `RGB9e5Float`, `YUY2` | TypeScript | editor-built (6000.3), all 17 |
| | `R8`, `RG16`, `RG32`, `RGB48`, `RGBA64` | TypeScript | editor-built (2019.4, 6000.6), all five |
| | `BGR24` | TypeScript | synthetic |
| BC | `DXT1` (BC1), `DXT5` (BC3), `BC4`, `BC5`, `BC6H`, `BC7` | WASM `decode_bc1`, `decode_bc3` to `decode_bc7` | editor-built (2022.3, 6000.3) |
| | `DXT3` (BC2) | WASM `decode_bc3` for the color, TypeScript for the alpha | synthetic |
| ETC | `ETC_RGB4` (ETC1), `ETC2_RGB`, `ETC2_RGBA1`, `ETC2_RGBA8` | WASM `decode_etc1`, `decode_etc2`, `decode_etc2a1`, `decode_etc2a8` | editor-built (2022.3, 6000.3) |
| | `ETC_RGB4_3DS`, `ETC_RGBA8_3DS` | WASM, the decoder of `ETC_RGB4` / `ETC2_RGBA8` | the data of `ETC_RGB4` / `ETC2_RGBA8` |
| EAC | `EAC_R`, `EAC_RG` | WASM `decode_eacr`, `decode_eacrg` | editor-built (2022.3, 6000.3) |
| | `EAC_R_SIGNED`, `EAC_RG_SIGNED` | WASM `decode_eacr_signed`, `decode_eacrg_signed` | editor-built (2019.4, 2020.3, 2022.3, 6000.3, 6000.6), from generated blocks |
| PVRTC | `PVRTC_RGB2`, `PVRTC_RGBA2`, `PVRTC_RGB4`, `PVRTC_RGBA4` | WASM `decode_pvrtc` | editor-built (2019.4) |
| ATC | `ATC_RGB4`, `ATC_RGBA8` | WASM `decode_atc_rgb4`, `decode_atc_rgba8` | synthetic |
| ASTC | `ASTC_RGB_4x4`, `ASTC_RGB_5x5`, `ASTC_RGB_6x6`, `ASTC_RGB_8x8`, `ASTC_RGB_10x10`, `ASTC_RGB_12x12` (Unity's `ASTC_4x4` ... `ASTC_12x12`), `ASTC_HDR_4x4`, `ASTC_HDR_12x12` | WASM `decode_astc` | editor-built (2022.3, 6000.3; `ASTC_HDR_*`: 6000.3) |
| | `ASTC_RGBA_4x4`, `ASTC_RGBA_5x5`, `ASTC_RGBA_6x6`, `ASTC_RGBA_8x8`, `ASTC_RGBA_10x10`, `ASTC_RGBA_12x12`, `ASTC_HDR_5x5`, `ASTC_HDR_6x6`, `ASTC_HDR_8x8`, `ASTC_HDR_10x10` | WASM `decode_astc` | the data of the `ASTC_RGB_*` format of the same block size |
| Crunch | `DXT1Crunched`, `DXT5Crunched`, `ETC_RGB4Crunched`, `ETC2_RGBA8Crunched` | WASM `unpack_unity_crunch` (or `unpack_crunch`, see below), then the block decoder | editor-built (2022.3, 6000.3; Unity's crunch, 2017.3+) |

Details worth knowing:

- Output is 8 bits per channel. Half and float channels are scaled by 255 and clamped, so HDR
  values above 1 are cut off.
- Unsigned 16-bit channels (`R16`, `RG32`, `RGB48`, `RGBA64`) are rounded to 8 bits as AssetStudio
  does.
- Channels that a format lacks are 0 (color) or 255 (alpha). `Alpha8` is white with that alpha.
- `DXT1Crunched` and `DXT5Crunched` from before Unity 2017.3 use the original Crunch format, which
  is decoded too.
- `DXT5` and `BC6H` differ from AssetStudio on some blocks: see
  [Not supported](#not-supported). AssetStudio does not decode `DXT3` and `BGR24` at all; their
  pixels match UnityPy.
- Damaged Crunch data, or a Crunch file whose width, height or format is not the texture's, throws a
  `CorruptError`.

### Mip levels

A texture can hold smaller copies of itself, the mip levels, each half as wide and high as the one
before. Level 0 is the full size, and the default. `mip` picks another:

```ts
const { mipCount } = imageInfo(asset); // levels 0 to mipCount - 1
const half = await decodeTexture2D(asset.reader.read(), { mip: 1 });
```

- Level `n` is `max(1, width >> n)` by `max(1, height >> n)` pixels.
- A level that the texture does not have is a `RangeError`. For an object you built, set `m_MipCount`
  to decode past level 0.
- Switch and Xbox 360 textures decode at level 0 only. Later levels throw an `UnsupportedError`.
- Later levels of Crunch textures need the WASM files of `texture2ddecoder-wasm` 1.3.0 or later at
  `wasmPath`.
- PVRTC stores at least 2 x 2 blocks for a level, so a smaller level is decoded at that size and
  cropped, level 0 included. When the data is too short for that, level 0 is decoded at its own
  size.

### Cubemaps, texture arrays and 3D textures

A `Cubemap` is six square images, a `CubemapArray` a list of cubemaps, a `Texture2DArray` a list of
images, and a `Texture3D` a volume of depth slices. You get one `RgbaImage` per face or slice, top
row first:

```ts
await initTexture();
for (const asset of env.assets("Cubemap")) {
  const [px, nx, py, ny, pz, nz] = await decodeCubemap(asset.reader.read()); // +X, -X, +Y, ...
}
for (const asset of env.assets("CubemapArray")) {
  const faces = await decodeCubemapArray(asset.reader.read()); // one flat list, six per cube
  const secondCube = faces.slice(6, 12); // +X, -X, +Y, ...
}
for (const asset of env.assets("Texture2DArray")) {
  const slices = await decodeTexture2DArray(asset.reader.read(), { mip: 1 });
}
for (const asset of env.assets("Texture3D")) {
  const slices = await decodeTexture3D(asset.reader.read()); // front to back
}
```

- Level `n` of a `Texture3D` has `max(1, m_Depth >> n)` slices.
- A `Cubemap` decodes in the formats of a `Texture2D`, except Crunch.
- A `CubemapArray`, `Texture2DArray` or `Texture3D` decodes in `RGBA32`, `DXT1`, `BC7`, `ETC2_RGBA8`
  and `ASTC_4x4`, UNorm and sRGB. Unity stores these formats with other numbers (`GraphicsFormat`),
  and only these are confirmed.
- Any other format, and every Switch, Xbox 360, PS4 and PS5 build of these classes, throws an
  `UnsupportedError`.

### Platforms

The image data is decoded as stored, for every platform (Windows, macOS, Linux, Android, iOS, WebGL
and others) except these consoles:

- **Switch:** textures that are stored in the console's own pixel order (swizzled) are put back in
  order first, as UnityPy does; AssetStudio has no Switch support. Crunch, `DXT3`, ETC, PVRTC, ASTC
  HDR, half and float formats have no known Switch layout, and are refused when swizzled.
- **Xbox 360:** the byte order of `ARGB4444`, `RGB565`, `DXT1` and `DXT5` is swapped back. `DXT3` is
  refused, because its byte order is not known.
- **PS4, PS5:** refused. Their textures can be tiled, and that layout is not supported
  ([#130](https://github.com/fatal10110/unity-asset-reader/issues/130)).

## Not supported

Each of these throws an `UnsupportedError`, whose `kind` and `found` say what was refused:

- The formats `ARGBFloat`, `RGBFloat` and the signed plain formats (values 75-82), and `YUY2` of odd
  width.
- `R16_Alt`. AssetStudio's fork gives this format the number 66, which is `ASTC_HDR_4x4` in Unity.
  This package follows Unity; for 16-bit single-channel data use `R16` (9).
- PS4 and PS5 textures, and on Switch and Xbox 360 the cases under [Platforms](#platforms).
- Mip levels past the first of Switch and Xbox 360 textures.
- Crunch cubemaps, and `Cubemap`, `CubemapArray`, `Texture2DArray` and `Texture3D` of console
  builds.
- A sprite whose alpha texture is not the size of its texture.
- A `Sprite` object that points at a loaded Unity 6000.6 `SpriteAtlas`. (The packed sprites of a
  6000.6 bundle are not `Sprite` objects; `packedSprites` lists them.)
- With `tightMesh`, a mesh whose positions are not 32-bit floats, or a 6000.6 packed sprite's whose
  indices are not 16-bit.

Not provided: JPEG encoding.

Known differences from AssetStudio:

- **`DXT5`:** its color is decoded in 4-color mode, as the S3TC specification says, so blocks with
  `c0 <= c1` come out different
  ([#137](https://github.com/fatal10110/unity-asset-reader/issues/137)).
- **`BC6H`:** blocks with a color endpoint at half its range or at its maximum follow the format's
  rule for the largest endpoint
  ([#490](https://github.com/fatal10110/unity-asset-reader/issues/490)).
- **PVRTC below 2 x 2 blocks:** the pixels match Imagination's own decoder.

## How it is tested

- **Formats:** every format in the [Texture formats](#texture-formats) table is checked against
  pixels from UnityPy or AssetStudio.
- **Mip levels:** checked against the Unity editor's own pixels of every level, in Unity 2019.4,
  2020.3, 2022.3, 6000.3 and 6000.6, for `RGBA32`, `DXT1`, `DXT5`, `BC7`, `ETC2_RGB`, `ETC2_RGBA8`, `ASTC_4x4`
  and `ASTC_6x6`. Crunch levels are checked against uncrunched copies, and those of `DXT3` and
  `BGR24` against UnityPy on generated data. For the other block formats, only the size of the levels
  is checked against Unity.
- **Cubemaps, texture arrays and 3D textures:** checked the same way for `RGBA32`, `DXT1`, `BC7`,
  `ETC2_RGBA8` and `ASTC_4x4` (in 2019.4, 3D textures only for `RGBA32`). The pixels are equal, except
  `ASTC_4x4` cubemap faces and 3D slices, which are within 1 of the editor's values. Cubemap arrays
  are checked the same way in 2022.3 and 6000.3, with the same difference for `ASTC_4x4`.
- **PVRTC below 2 x 2 blocks:** whether Unity stores level 0 the way this package reads it is not
  checked against an editor.
- **Sprites:** see [Sprite support](#sprite-support).
- **Consoles:** Switch and Xbox 360 are tested on generated data checked against UnityPy, not on real
  console builds.

## Requirements

- **Browsers:** Chrome and Edge 85+, Firefox 79+, Safari 15+: the first versions with every feature
  the WASM decoder uses. In a Web Worker, Firefox needs 114+. No COOP/COEP headers are needed. A
  Content Security Policy must allow `'unsafe-eval'` for scripts
  ([details](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/decoder/BUNDLER_GUIDE.md#issue-content-security-policy-csp-errors)).
- **Node.js:** 20.19+ or 22.12+ (`engines`: `^20.19.0 || >=22.12.0`), for both `import` and
  `require`. CI tests on 20.19.0 and 22.12.0.

## Acknowledgements

- [AssetStudio](https://github.com/Razviar/assetstudio) (MIT, © Perfare, RazTools, Razviar): the
  plain texture conversion, the choice of block decoder per format, the Xbox 360 byte swap, the
  vertical flip, and sprite cropping, rotation and the tight-mesh mask are hand-ported from it.
- [UnityPy](https://github.com/K0lb3/UnityPy) (MIT, © K0lb3): generates the test goldens, and is
  the source of the Switch texture deswizzle, which is based in turn on
  [AssetsTools.NET](https://github.com/nesrak1/AssetsTools.NET)'s `SwitchSwizzle.cs` (MIT,
  © nesrak1).
- [ImageSharp.Drawing](https://github.com/SixLabors/ImageSharp.Drawing) (Apache-2.0, © Six Labors):
  the tight-mesh triangle fill is a modified translation of parts of it.
- [ImageSharp](https://github.com/SixLabors/ImageSharp) (Apache-2.0, © Six Labors): the
  variant-atlas resize is a modified translation of parts of it.
- [`texture2ddecoder-wasm`](https://www.npmjs.com/package/texture2ddecoder-wasm) (MIT): the block
  and Crunch decoding, which is [K0lb3's texture2ddecoder](https://github.com/K0lb3/texture2ddecoder)
  compiled to WASM with [Emscripten](https://github.com/emscripten-core/emscripten).

The full list is in the [repository README](https://github.com/fatal10110/unity-asset-reader/blob/main/README.md#acknowledgements),
and a comparison with similar npm packages in [COMPARISON.md](https://github.com/fatal10110/unity-asset-reader/blob/main/COMPARISON.md).

## License

`MIT AND Apache-2.0`. The package is MIT, except the sprite tight-mesh fill and the variant-atlas
resize in `decodeSprite`. They are derived from
[ImageSharp.Drawing](https://github.com/SixLabors/ImageSharp.Drawing) and
[ImageSharp](https://github.com/SixLabors/ImageSharp) and are under the Apache License 2.0. See
[`NOTICE`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/texture/NOTICE)
and
[`LICENSE-APACHE`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/texture/LICENSE-APACHE).
The texture conversion is ported from AssetStudio and UnityPy (MIT).
