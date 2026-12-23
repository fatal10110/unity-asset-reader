# unity-asset-reader-texture

Turns Unity `Texture2D` and `Sprite` objects into RGBA8 pixels that you can draw on a canvas or
save as a PNG. It works on files read by
[`unity-asset-reader`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md),
in browsers, Web Workers and Node.js.

- **Plain formats** (RGBA32, RGB565, RHalf, ...) are converted in TypeScript.
- **Block-compressed and Crunch formats** (BC1–BC7, ETC, EAC, PVRTC, ASTC, ATC) are decoded by
  [`texture2ddecoder-wasm`](https://www.npmjs.com/package/texture2ddecoder-wasm), a
  small single-threaded WASM module (about 150 KB). It needs no special headers (COOP/COEP).
- **Output is always RGBA, top row first:** `{ data, width, height }`, ready for `ImageData` or
  `encodePng`. Unity stores rows bottom first, and the WASM decoders produce BGRA. The package
  undoes both for you.

## Install

```bash
npm install unity-asset-reader unity-asset-reader-texture
```

`unity-asset-reader` is a peer dependency, so your app has exactly one copy of the parser.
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
  writeFileSync(`${kind}-${name}-${pathId}.png`, encodePng({ data: rgba, width, height }));
}
```

`images` decodes every `Texture2D`, `Sprite` and Unity 6000.6 packed sprite of the files you
loaded. In Node.js the WASM decoder loads by itself. In a browser, tell it where the WASM files
are, unless all your textures are in plain formats such as RGBA32: see
[Where the WASM files come from](#where-the-wasm-files-come-from).

## Common tasks

### Go through the images of a file

Images are free functions over the assets of `env.assets()`:

```ts
import { load } from "unity-asset-reader";
import { isImage, imageInfo, decodeImage, images } from "unity-asset-reader-texture";

const env = load([{ name: "ui.bundle", data: bundleBytes }]);

for (const asset of env.assets()) {
  if (isImage(asset)) {                     // a Texture2D or Sprite asset
    const info = imageInfo(asset);          // sync metadata, no WASM
    const image = await decodeImage(asset); // info + { rgba, width, height }
  }
}
for await (const image of images(env)) {    // every Texture2D and Sprite, decoded
  console.log(image.kind, image.name, image.width, image.height, image.formatName);
}
```

- **`isImage(asset)`** is a type guard: `true` for a `Texture2D` or `Sprite` asset.
- **`decodeImage(asset, options?)`** returns `imageInfo(asset)` plus `rgba`: RGBA8 pixels, top
  row first, `width * height * 4` bytes. A Sprite is cut out of its texture or atlas, as
  `decodeSprite` does.
- **`images(env, { onError })`** decodes every Texture2D and Sprite, in `env.assets()` order.
  At each Unity 6000.6 `SpriteAtlas` it also decodes the sprites that atlas holds itself (see
  [Unity 6000.6 packed sprites](#unity-60006-packed-sprites)).
  - An image that fails to decode throws (`onError: "throw"`, the default) or is left out
    (`onError: "skip"`, or a function that is called with each one: see
    [Skip the images that fail](#skip-the-images-that-fail)).
  - It decodes an atlas once for the sprites that share it: see
    [Reuse an atlas across sprites](#reuse-an-atlas-across-sprites).
  - It gives the event loop a turn between images, at most every 8 ms, so a loop on a page's main
    thread keeps the page responsive.

### Skip the images that fail

Pass `images` a function as `onError` to get the images that decode and learn which ones do not:

```ts
const decoded = images(env, {
  onError: ({ where, error }) => console.warn(where.file, where.pathId, error.message),
});
for await (const image of decoded) show(image);
```

- It is called once per image left out, with the error that `onError: "throw"` throws for it.
- `where` holds the image's `file` and `pathId`. For a sprite that a Unity 6000.6 atlas holds
  itself they are the atlas', and `where.part` is `{ kind: "sprite", index }`, with the
  `PackedSprite`'s `index`. An atlas that cannot be read is reported once, without a `part`.
- What the function throws ends the loop.
- A WASM decoder that does not load is no image's failure: it throws whatever `onError` is.

### Read image metadata without decoding

**`imageInfo(asset)`** describes an image without decoding it. It is synchronous, needs no
WASM, and reads no image data, so a `.resS` that is not loaded does not stop it. It returns:

- `kind`, `name`, `path`, `pathId`, `file`
- `width`, `height`, `mipCount`
- `format`: the `TextureFormat` value
- `formatName`: for example `"DXT5"`
- `compression`: `"none"`, `"bc"`, `"etc"`, `"etc2"`, `"eac"`, `"pvrtc"`, `"atc"`, `"astc"`,
  `"crunch"`, or `"unknown"` for a format number `TextureFormat` does not name
- `readable`, `filterMode`
- `colorSpace`: `"srgb"` or `"linear"`
- `wrapMode`: `{ u, v, w }`
- `platform`: the `BuildTarget`
- `encodedSize`
- `streamed`: whether the data is in a `.resS`

Each field's JSDoc names the Unity field it comes from.

For a **Sprite** (`info.kind === "Sprite"` narrows to it):

- `width` and `height` are the size of the cut-out image.
- The encoding fields are those of the texture it is cut from.
- `info.sprite` adds `rect`, `textureRect`, `pivot`, `border`, `pixelsPerUnit`, `packed`,
  `packingMode` (`"tight"` or `"rectangle"`), `rotation` (a `SpritePackingRotation`), `atlas`
  (the SpriteAtlas' name, when it is packed into one that is loaded) and `texture` (the
  texture's own `imageInfo`).

### Draw an image on a canvas

`decodeImage` and `images` load the WASM decoder for the first texture in a block-compressed or
Crunch format; plain formats such as RGBA32 do not need it. In Node.js that needs nothing. A
browser has to say where the WASM files are: call `initTexture({ wasmPath })` once before, or pass
`{ wasmPath }` to every call, since any of them can be the first that needs the decoder (see
[Where the WASM files come from](#where-the-wasm-files-come-from)).

In a browser, put the pixels on a canvas:

```js
const { rgba, width, height } = await decodeImage(asset, { wasmPath });
const imageData = new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length), width, height);
canvas.getContext("2d").putImageData(imageData, 0, 0);
```

### Save a PNG

`encodePng` turns the pixels into a PNG file, in browsers and Node.js alike:

```js
import { writeFileSync } from "node:fs";

const { rgba, width, height } = await decodeImage(asset);
writeFileSync("out.png", encodePng({ data: rgba, width, height }));
```

`encodePng` is synchronous and has no dependency, so it does not compress. The deflate stream
holds stored blocks, and the file is about as large as the pixels (`width * height * 4` bytes).

For a smaller file of the same pixels, `encodePngCompressed` filters the rows and deflates them
with the platform's `CompressionStream`, so it is async:

```js
writeFileSync("out.png", await encodePngCompressed({ data: rgba, width, height }));
```

`CompressionStream` is in Chrome 80+, Firefox 113+, Safari 16.4+, Workers, Deno and Node.js 18+;
without it the promise rejects with a `ReferenceError`.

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
    writeFileSync(`${entry.name}.diff.png`, encodePng(result.image));
  }
}
```

- Both sides' first mip level is decoded to RGBA. A pixel changed when any of its four bytes
  differs, so a format change alone (RGB24 to an opaque RGBA32) changes no pixel.
- `image` has the texture's size: opaque red where a pixel changed, transparent elsewhere.
- When the width or height differs, nothing is decoded or compared: the result is
  `{ sizeChanged: true, before, after }` with both sizes.
- `diffTexture(before, after)` takes the two assets instead, for two textures matched some other
  way than by `diff()`.

### Reuse an atlas across sprites

`images` decodes each atlas once for the sprites that share it. While it runs, it keeps the
decoded textures it used last, up to 128 MiB of pixels (or one larger texture), so do not edit a
texture's bytes during the loop. An atlas that was dropped is decoded again when a later sprite
needs it.

`decodeImage` and `decodeSprite` keep nothing between calls. To decode each shared texture once
across sequential calls, or to choose yourself what `images` keeps, pass a `decodedTextures` map
that you own to `decodeImage`, `decodeSprite` or `images` (which then keeps no textures of its
own):

- Keys are the Texture2D `ObjectReader`s from `env.objects`.
- Values are `RgbaImage`s from `decodeTexture2D`: RGBA, top row first.
- A missing entry is decoded and added, only on success.
- You can also put textures you decoded earlier into the map before the call.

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

- You choose when to clear the map or delete entries. A 2048×2048 atlas holds 16 MiB of pixels.
- Treat stored pixels as read-only, and clear an entry after you edit its source bytes.
- A Texture2D's `decodeImage().rgba` shares the map's array. Do not modify it, or transfer its
  buffer, while you keep the entry. Sprite images have separate arrays.
- Await each decode before you start the next. Concurrent misses can decode the same texture
  more than once.

### Use the low-level API

`decodeTexture2D`, `decodeSprite` and `initTexture` work directly on the objects of
`env.objects`. `decodeImage` does the same on assets. They do not load the WASM themselves: call
`initTexture()` once, and wait for it, before the first decode of a block-compressed or Crunch
format. The plain formats do not need it.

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

`decodeTexture2D` also decodes texture data from outside a bundle. Give it an object with
`m_Width`, `m_Height`, `m_TextureFormat` and `imageData`; every other Texture2D field is
optional. The rows of `imageData` are bottom row first, as Unity stores them.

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

DXT1 and DXT5 Crunch data comes in two variants. Unity 2017.3 and later write Unity's own
crunch, earlier versions the original one. A Texture2D read from a bundle tells them apart by
the fields Unity 2017.3 added, which hand-built input does not have. So say which one it is with
`crunch`: `"unity"` or `"original"`. Without it, data with none of those fields is read as the
original crunch. The ETC Crunch formats exist only in Unity's crunch.

### Where the WASM files come from

`initTexture()` loads `texture2ddecoder.js` and `texture2ddecoder.wasm`. The block-compressed and
Crunch formats need them. The plain formats, those with `compression` `"none"`, do not: without
the files, they still decode.

- `decodeImage` and `images` call `initTexture()` for the first texture that needs it, with the
  `wasmPath` they were given.
- `decodeTexture2D`, `decodeSprite` and the functions for cubemaps, arrays and 3D textures need it
  called, and waited for, before the first such decode.

Where the files are found:

- **Node.js:** nothing to do, or `await initTexture()`. The files are found inside the installed
  package.
- **Browser, self-hosted:** copy the files into your static folder, then pass their URL:

  ```bash
  npx texture2ddecoder-copy-wasm public/wasm
  ```

  ```js
  await initTexture({ wasmPath: "/wasm" });
  ```

  A root-relative path is resolved against the page's or the Worker's location.
- **Browser, CDN:**
  `await initTexture({ wasmPath: "https://cdn.jsdelivr.net/npm/texture2ddecoder-wasm@1/wasm" })`.

**In a Web Worker**, you need `texture2ddecoder-wasm` 1.2.3 or later. Version 1.2.2 refuses to
initialize in a Worker ([#149](https://github.com/fatal10110/unity-asset-reader/issues/149)).
This package depends on `^1.2.3`. A CDN `wasmPath` should point at 1.2.3 or later too.

The [Bundler Guide](https://github.com/fatal10110/unity-asset-reader/blob/main/BUNDLER_GUIDE.md)
has the setup for Vite, Next.js and CDN pages. Next.js, and a root-relative `wasmPath` in the
Vite dev server, need `texture2ddecoder-wasm` 1.2.4 or later
([#171](https://github.com/fatal10110/unity-asset-reader/issues/171)).

### Releasing the WASM memory

WASM memory never shrinks, so what one large decode needed stays for the page's lifetime. When you
have finished decoding, release it:

```js
disposeTexture();
```

- Afterwards `decodeImage` and `images` load the decoder again when a texture needs it, in a
  browser with the `wasmPath` they are given. `decodeTexture2D`, `decodeSprite` and the functions
  for cubemaps, arrays and 3D textures need `initTexture()` again.
- Wait for the decodes in progress first: one that still needs the decoder may reject.
- Use this, not `dispose()` of `texture2ddecoder-wasm`. That one releases the same memory, but this
  package then still takes the decoder for loaded, so a browser's next decode of a
  block-compressed or Crunch texture rejects until you call `initTexture({ wasmPath })`.
- It needs `texture2ddecoder-wasm` 1.3.0 or later.

## Sprites

### How a sprite is found and cut

A sprite's pixels are in another object: a texture, or a `SpriteAtlas`'s texture.

- `decodeImage` finds it through the Sprite asset's `env`.
- `decodeSprite(obj, env, options?)` takes the Sprite's `ObjectReader` and the `env` that loaded
  it.

Both follow the Sprite's pointers to the texture, through its `SpriteAtlas` when that atlas is
loaded. They cut the sprite's rectangle out, and undo the packer's flip or rotation. So pass the
bundles that hold the texture and the atlas to the same `load()`.

With `decodeSprite`'s `{ tightMesh: true }`, pixels outside a tight-packed sprite's mesh become
transparent, as AssetStudio does. The default, and `decodeImage`, return the whole rectangle.

### Variant atlases

A variant `SpriteAtlas` (`m_IsVariant`) is a scaled copy of a master atlas.

- By default, a sprite packed into a variant is cut from that variant, as its pointer says and
  as UnityPy does.
- AssetStudio's loader moves it to its master atlas when that is loaded. `decodeSprite`'s
  `{ preferMasterAtlas: true }` does the same. It walks the loaded atlases in load order, and
  cuts the sprite from the first one that has render data (`m_RenderDataMap`), lists the sprite
  in `m_PackedSprites`, and is not a variant.
- A variant loaded without its master keeps the variant.
- `decodeImage` and `imageInfo` always use the sprite's own atlas.

### Unity 6000.6 packed sprites

From Unity 6000.6, a `SpriteAtlas` holds its packed sprites itself (each `renderDataMap` entry's
`spriteInstanceData`), and the bundle has no `Sprite` objects for them.

- `packedSprites(atlas)` lists them as `PackedSprite`s (`{ type: "PackedSprite", name, atlas,
  index }`).
- `imageInfo`, `decodeImage` and `decodeSprite` take a `PackedSprite` where they take a Sprite.
- `images` lists them at their atlas' place.
- One is described and cut as a Sprite, from its atlas entry and the name, rectangle, pivot,
  border and mesh it holds.
- Its `pathId` and `file` are its atlas', and its `path` is `undefined`.
- Before 6000.6, `packedSprites` returns `[]`.

```ts
for (const atlas of env.assets("SpriteAtlas")) {
  for (const sprite of packedSprites(atlas)) {
    const { name, rgba, width, height } = await decodeImage(sprite);
    const masked = await decodeSprite(sprite, env, { tightMesh: true });
  }
}
```

### Sprite support

What is supported, and what it is tested on (sprites built by 2019.4.41f2, 6000.3.25f1 and
6000.6.4f1):

| Sprite | Support |
|---|---|
| Cut from its own texture, inline or in the `.resS` | Yes, at any rectangle and pivot, with a border |
| Packed into a `SpriteAtlas` (Sprite Atlas V1 fixtures), tight or rectangle packing | Yes, when the atlas is loaded |
| Packed into a Unity 6000.6 `SpriteAtlas` (V1 and V2 fixtures, tight or rectangle packing, a half-scale variant) | Yes, as a `PackedSprite` (`packedSprites`). A `Sprite` object that points at a 6000.6 atlas, which no fixture has, is refused. No 6000.6 fixture has an alpha texture: split alpha is tested on a patched entry only |
| Packed into a variant `SpriteAtlas` (2019.4.41f2 half-scale variant) | Cut from the variant by default; from its loaded master atlas with `decodeSprite`'s `{ preferMasterAtlas: true }`, equal to AssetStudio's PNG |
| Packer rotation `FlipHorizontal`, `FlipVertical`, `Rotate180` | Undone |
| Packer rotation `Rotate90` | Undone as AssetStudio does; no fixture ([#160](https://github.com/fatal10110/unity-asset-reader/issues/160)) |
| Pixels outside a tight mesh | Transparent with `decodeSprite`'s `{ tightMesh: true }` |
| Alpha texture (Android ETC1 split alpha, 2019.4.41f2 atlases) | Its red channel is the sprite's alpha, as UnityPy merges it; one of another size than its texture is refused |
| Variant atlas (`downscaleMultiplier` other than 1) | Texture resized as AssetStudio resizes it (ImageSharp 2.1.3 bicubic), then cut; a result with a side over 16384 pixels (and over the texture's), or over 128 times the texture's pixels, throws `CorruptError`; matches AssetStudio's image to the byte (2019.4 half-scale fixture). The 6000.6 half-scale fixture is checked for size and closeness only ([#230](https://github.com/fatal10110/unity-asset-reader/issues/230)) |

## API reference

Every export. Each one has full JSDoc (parameters, return values, what it throws) in the bundled
`index.d.ts`.

| Export | What |
|---|---|
| `isImage(asset)` | Type guard: whether an asset is a `Texture2D` or `Sprite` (an `ImageAsset`) |
| `imageInfo(asset)` | An image asset's (or a `PackedSprite`'s) `ImageInfo`, sync, no WASM, no image data read |
| `decodeImage(asset, options?)` | An image asset (or a `PackedSprite`) decoded: its `ImageInfo` plus `rgba`, top row first. Loads the WASM when a texture first needs it |
| `images(env, options?)` | Async generator: every `Texture2D`, `Sprite` and 6000.6 packed sprite of `env`, decoded |
| `packedSprites(atlas)` | The sprites a Unity 6000.6 `SpriteAtlas` asset holds itself, as `PackedSprite`s; `[]` before 6000.6 |
| `PackedSprite` | `{ type: "PackedSprite", name, atlas, index }`: one of them, by its `renderDataMap` index |
| `ImageAsset` | `Asset<"Texture2D" \| "Sprite">` |
| `ImageInfo`, `TextureImageInfo`, `SpriteImageInfo`, `SpriteInfo` | What `imageInfo` returns; `kind` tells the two apart |
| `ImageCompression` | `compression`'s values |
| `DecodedImage` | `ImageInfo & { rgba }` |
| `DecodeImageOptions`, `ImagesOptions` | `{ wasmPath?, decodedTextures? }`, and `{ wasmPath?, decodedTextures?, onError? }` |
| `initTexture(options?)` | Load the WASM decoder. Optional before `decodeImage` and `images`, and for plain formats; call it once, and await it, before `decodeTexture2D` and `decodeSprite` of a block-compressed or Crunch format |
| `disposeTexture()` | Release the WASM decoder and its memory, sync. Use it instead of `dispose()` of `texture2ddecoder-wasm`; see [Releasing the WASM memory](#releasing-the-wasm-memory) |
| `InitTextureOptions` | `{ wasmPath?, locateFile? }`, passed to `texture2ddecoder-wasm`'s `initialize` |
| `decodeTexture2D(texture, options?)` | A `Texture2D`, as `obj.read()` returns it or built by hand (only `m_Width`, `m_Height`, `m_TextureFormat`, `imageData` required), to RGBA, top row first |
| `DecodeTexture2DOptions` | `{ crunch?, mip? }`: `"unity"` or `"original"`, the Crunch variant of hand-built DXT Crunch data; the mip level to decode (default 0) |
| `decodeCubemap(cubemap, options?)` | A `Cubemap`'s six faces at one mip level, as `RgbaImage[]` in Unity's `CubemapFace` order (+X, -X, +Y, -Y, +Z, -Z), each top row first |
| `decodeTexture2DArray(array, options?)` | Every slice of a `Texture2DArray` at one mip level, as `RgbaImage[]` in slice order |
| `decodeTexture3D(texture, options?)` | The depth slices of one mip level of a `Texture3D`, as `RgbaImage[]`: `max(1, depth >> mip)` of them, front to back |
| `DecodeLayersOptions` | `{ mip? }`: the mip level to decode (default 0), for the three functions above |
| `decodeSprite(obj, env, options?)` | A `Sprite` (or a `PackedSprite`) to RGBA, top row first, cut out of its texture or atlas |
| `DecodeSpriteOptions` | `{ tightMesh?, preferMasterAtlas?, decodedTextures? }` |
| `convertPlain(data, width, height, format)` | One plain-format image to RGBA, rows **as stored** (bottom row first). No console layouts undone. `decodeTexture2D` is usually what you want |
| `RgbaImage` | `{ data, width, height }`: 4 bytes per pixel, R G B A |
| `encodePng(image)` | An `RgbaImage`, top row first, to a PNG file (8-bit RGBA, uncompressed deflate), sync |
| `encodePngCompressed(image)` | The same PNG, rows filtered and deflated by the platform's `CompressionStream`: a promise of a smaller file of the same pixels |
| `diffTexture(entry, options?)`, `diffTexture(before, after, options?)` | A modified `Texture2D` of core's `diff()`, or its two sides, compared pixel by pixel after decoding. Loads the WASM on first use |
| `TextureDiff`, `TexturePixelDiff`, `TextureSizeChange` | What `diffTexture` returns: `{ sizeChanged: false, width, height, changedPixels, changedShare, image }`, or `{ sizeChanged: true, before, after }` when the sizes differ |

## Texture formats

`decodeTexture2D` decodes the first mip level, or the one `options.mip` names (see
[Mip levels](#mip-levels)). The **Tested on** column says what test data each format is checked on
(see [How it is tested](#how-it-is-tested)):

- **Editor-built:** the test texture was made by the Unity editor.
- **Synthetic:** generated data, not built by the Unity editor.

| Group | Formats | Decoded by | Tested on |
|---|---|---|---|
| Plain | `Alpha8`, `ARGB4444`, `RGB24`, `RGBA32`, `ARGB32`, `RGB565`, `R16`, `RGBA4444`, `BGRA32`, `RHalf`, `RGHalf`, `RGBAHalf`, `RFloat`, `RGFloat`, `RGBAFloat`, `RGB9e5Float`, `YUY2` | TypeScript | editor-built (6000.3), all 17 |
| | `R8`, `RG16`, `RG32`, `RGB48`, `RGBA64` | TypeScript | editor-built (2019.4, 6000.6), all five |
| | `BGR24` | TypeScript | synthetic |
| BC | `DXT1` (BC1), `DXT5` (BC3), `BC4`, `BC5`, `BC6H`, `BC7` | WASM `decode_bc1`, `decode_bc3` to `decode_bc7` | editor-built (6000.3) |
| | `DXT3` (BC2) | WASM `decode_bc3` for the color, TypeScript for the alpha | synthetic |
| ETC | `ETC_RGB4` (ETC1), `ETC2_RGB`, `ETC2_RGBA1`, `ETC2_RGBA8` | WASM `decode_etc1`, `decode_etc2`, `decode_etc2a1`, `decode_etc2a8` | editor-built (6000.3) |
| | `ETC_RGB4_3DS`, `ETC_RGBA8_3DS` | WASM, the decoder of `ETC_RGB4` / `ETC2_RGBA8` | `ETC_RGB4` / `ETC2_RGBA8` fixture data |
| EAC | `EAC_R`, `EAC_RG` | WASM `decode_eacr`, `decode_eacrg` | editor-built (6000.3) |
| | `EAC_R_SIGNED`, `EAC_RG_SIGNED` | WASM `decode_eacr_signed`, `decode_eacrg_signed` | editor-script-built (2019.4, 2020.3, 6000.3, 6000.6) |
| PVRTC | `PVRTC_RGB2`, `PVRTC_RGBA2`, `PVRTC_RGB4`, `PVRTC_RGBA4` | WASM `decode_pvrtc` | editor-built (2019.4) |
| ATC | `ATC_RGB4`, `ATC_RGBA8` | WASM `decode_atc_rgb4`, `decode_atc_rgba8` | synthetic |
| ASTC | `ASTC_RGB_4x4`, `ASTC_RGB_5x5`, `ASTC_RGB_6x6`, `ASTC_RGB_8x8`, `ASTC_RGB_10x10`, `ASTC_RGB_12x12` (Unity's `ASTC_4x4` ... `ASTC_12x12`), `ASTC_HDR_4x4`, `ASTC_HDR_12x12` | WASM `decode_astc` | editor-built (6000.3) |
| | `ASTC_RGBA_4x4`, `ASTC_RGBA_5x5`, `ASTC_RGBA_6x6`, `ASTC_RGBA_8x8`, `ASTC_RGBA_10x10`, `ASTC_RGBA_12x12`, `ASTC_HDR_5x5`, `ASTC_HDR_6x6`, `ASTC_HDR_8x8`, `ASTC_HDR_10x10` | WASM `decode_astc` | fixture data of the `ASTC_RGB_*` format of the same block size |
| Crunch | `DXT1Crunched`, `DXT5Crunched`, `ETC_RGB4Crunched`, `ETC2_RGBA8Crunched` | WASM `unpack_unity_crunch` (or `unpack_crunch`, see below), then the block decoder | editor-built (6000.3; Unity's crunch, 2017.3+) |

Every other `TextureFormat` is refused (see [Not supported](#not-supported)).

Details worth knowing:

- Output is 8 bits per channel. Half and float channels are scaled by 255 and clamped, so HDR
  values saturate.
- Unsigned 16-bit channels (`R16`, `RG32`, `RGB48`, `RGBA64`) use AssetStudio's rounded
  `(component * 255 + 32895) >> 16` conversion.
- Channels a format lacks are 0 (color) or 255 (alpha). `Alpha8` is white with that alpha.
- `DXT1Crunched` / `DXT5Crunched` from before Unity 2017.3 use the original crunch format. It is
  unpacked too (with `unpack_crunch`).
- A Crunch file whose width, height or format is not the texture's is a `CorruptError`.
- `DXT3` and `DXT5` color is decoded in 4-color mode, as the S3TC spec says. On `DXT5` blocks
  with `c0 <= c1` that differs from AssetStudio (see [Not supported](#not-supported)).
- AssetStudio decodes neither `DXT3` nor `BGR24`; both match UnityPy.

### Mip levels

`decodeTexture2D(texture, { mip: n })` decodes level `n`, `max(1, width >> n)` by
`max(1, height >> n)` pixels:

```ts
const info = imageInfo(asset); // info.mipCount levels, 0 to mipCount - 1
const half = await decodeTexture2D(obj.read(), { mip: 1 });
```

- The levels follow each other in the image data, largest first, each in whole blocks; PVRTC
  stores at least 2 x 2 blocks per level and is cropped back. This holds for level 0 too, and its
  pixels match Imagination's own decoder. Whether Unity stores a level 0 that small this way is not
  checked against an editor; data too short for 2 x 2 blocks is decoded at the texture's own size.
- `n` must be below the mip count (`m_MipCount`, or before Unity 5.2 the full chain when
  `m_MipMap` is set): a larger or negative one, or a fraction, is a `RangeError`. Data built by
  hand sets `m_MipCount` to decode past level 0.
- Level 0 only, an `UnsupportedError` past it: Switch and Xbox 360 textures (no reference reads
  their later levels).
- Levels past the first of the Crunch formats need `texture2ddecoder-wasm` 1.3.0 or later. They are
  checked against the same levels of uncrunched copies, not against the editor's pixels.
- Checked against the Unity editor's own pixels of every level (`GetPixels32(mip)`), for
  `RGBA32` (also at a size that is not a power of two), `DXT1`, `DXT5`, `BC7`, `ETC2_RGB`,
  `ETC2_RGBA8`, `ASTC_4x4` and `ASTC_6x6`, in the four fixture editors; the level layout of every
  other block format but `DXT3` against Unity's stored image size. `DXT3` and `BGR24` levels are
  checked against UnityPy on generated data.

### Cubemaps, texture arrays and 3D textures

Each face or slice decodes like a `Texture2D` of the same format, so you get one `RgbaImage` per
face or slice, top row first:

```ts
await initTexture();
const [px, nx, py, ny, pz, nz] = await decodeCubemap(cubemap.read());
const slices = await decodeTexture2DArray(array.read(), { mip: 1 });
const depth = await decodeTexture3D(volume.read()); // m_Depth slices at level 0
```

- **Cubemap:** six faces, each with its own mip chain, one after the other. `m_TextureFormat` is a
  `TextureFormat`, as for a `Texture2D`.
- **Texture2DArray:** `m_Depth` slices, each with its own mip chain.
- **Texture3D:** the levels follow each other, largest first; level `n` holds
  `max(1, m_Depth >> n)` depth slices.
- A `Texture2DArray` or `Texture3D` stores a `GraphicsFormat` in `m_Format`. Core's
  `textureFormatOfGraphicsFormat` maps the values a fixture checks (`RGBA32`, `DXT1`, `BC7`,
  `ETC2_RGBA8` and `ASTC_4x4`, UNorm and sRGB); any other value is refused.
- Refused: Crunch cubemaps, and Switch, Xbox 360, PS4 and PS5 builds of the three classes (no
  reference reads them).
- Checked against the Unity editor's pixels of every level of every face and slice
  (`Cubemap.GetPixels(face, mip)`, `Texture2DArray.GetPixels32(slice, mip)`,
  `Texture3D.GetPixels32(mip)`) for `RGBA32`, `DXT1`, `BC7`, `ETC2_RGBA8` and `ASTC_4x4`, in the
  four fixture editors (Unity 2019.4 makes only `RGBA32` 3D textures). All match exactly except
  `ASTC_4x4` cubemap faces and 3D slices, which are within 1 of the editor: the editor's own
  decode of those classes differs, already at level 0.

### Platforms

- **Switch:** swizzled textures are deswizzled first (as UnityPy does; AssetStudio has no Switch
  support). Formats with no known Switch layout, such as Crunch, `DXT3`, ETC, PVRTC and ASTC
  HDR, are refused. A swizzled texture stores `RGB24` as `RGBA32` and `BGR24` as `BGRA32`, and is
  decoded as that.
- **Xbox 360:** the byte order of `ARGB4444`, `RGB565`, `DXT1` and `DXT5` is swapped back.
  `DXT3` is refused: no reference implementation has its byte order.
- **PS4, PS5:** refused. Their textures can be tiled, and no reference implementation detiles them
  yet ([#130](https://github.com/fatal10110/unity-asset-reader/issues/130)).
- **Every other build target** (Windows, macOS, Linux, Android, iOS, WebGL, ...): the image data
  is decoded as stored.

## Not supported

Each of these throws `UnsupportedError`, whose `kind` and `found` say what was refused:

- Formats: `ARGBFloat`, `RGBFloat`, and signed plain formats (values 75–82). `YUY2` of odd width.
  `DXT3` in an Xbox 360 or a swizzled Switch texture.
- `R16_Alt`: this fork-only enum member conflicts with Unity's `ASTC_HDR_4x4` value 66.
  Unity's format numbers are preserved; use `R16` (9) for unsigned single-channel 16-bit data.
- Textures built for PS4 or PS5.
- Sprites whose alpha texture (ETC1 split alpha) is not the size of their texture.
- With `tightMesh`, a sprite mesh whose positions are not 32-bit floats, or a 6000.6 packed
  sprite's whose indices are not 16-bit.
- A `Sprite` object that points at a loaded Unity 6000.6 `SpriteAtlas`. (Packed sprites of a
  6000.6 bundle are not `Sprite` objects at all; `packedSprites` lists them.)

Not provided at all:

- Mip levels other than the first of Switch and Xbox 360 textures.
- Crunch cubemaps, and `Cubemap`, `Texture2DArray` and `Texture3D` of Switch, Xbox 360, PS4 and
  PS5 builds.
- `CubemapArray` ([#357](https://github.com/fatal10110/unity-asset-reader/issues/357)).
- JPEG encoding.

Known differences and open questions:

- `DXT5` blocks with `c0 <= c1` decode differently from AssetStudio, because this package
  decodes `DXT5` color in 4-color mode, as the S3TC spec says
  ([#137](https://github.com/fatal10110/unity-asset-reader/issues/137)).
- `BC6H` blocks with a color endpoint at half its range or at its maximum can decode differently
  from AssetStudio, because this package follows the format's rule for the largest endpoint
  ([#490](https://github.com/fatal10110/unity-asset-reader/issues/490)). It needs
  `texture2ddecoder-wasm` 1.3.0 or later.
- `Rotate90`-packed sprites are turned the way AssetStudio turns them, which no test bundle has
  confirmed against Unity's packer yet
  ([#160](https://github.com/fatal10110/unity-asset-reader/issues/160)).

## How it is tested

- **Formats:** every format in the [Texture formats](#texture-formats) table is checked against
  pixels from UnityPy (the test oracle) or, where UnityPy cannot decode it, against
  AssetStudio's decoder. `R8` uses UnityPy's golden. The other four newer plain formats (`RG16`,
  `RG32`, `RGB48`, `RGBA64`) use the executed AssetStudio cross-checks where UnityPy fails or
  disagrees.
- **Old Crunch:** `DXT1Crunched` / `DXT5Crunched` from before Unity 2017.3 are checked against
  AssetStudio's decoder only.
- **Sprites:** built by Unity 2019.4.41f2, 6000.3.25f1 and 6000.6.4f1. The
  [Sprite support](#sprite-support) table says which fixture covers which case.
- **Consoles:** no fixture editor here has the Switch or Xbox 360 module, so those two are
  tested on generated data checked against UnityPy, not on real console builds.
- **Node.js:** CI tests on 20.19.0 and 22.12.0 (see [Requirements](#requirements)).

## Requirements

- **Browsers:** WebAssembly and ES2020. No COOP/COEP headers, no `SharedArrayBuffer`.
- **Node.js:** 20.19+ or 22.12+ (`engines`: `^20.19.0 || >=22.12.0`), for both `import` and
  `require`; CI tests on 20.19.0 and 22.12.0. `initTexture()` loads
  `texture2ddecoder-wasm`'s ES-module glue code, which older Node.js versions refuse
  ([#172](https://github.com/fatal10110/unity-asset-reader/issues/172)).
- Node.js 22 prints a `MODULE_TYPELESS_PACKAGE_JSON` warning while loading that glue code. The
  warning is harmless.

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
