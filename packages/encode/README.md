# unity-asset-reader-encode

Encode pictures as Unity texture data: RGBA pixels in, the bytes of a Texture2D out. It is an add-on
for [`unity-asset-reader`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md)
and the reverse of
[`unity-asset-reader-texture`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/texture/README.md),
which decodes them. It runs in browsers and Node.js.

The uncompressed formats are TypeScript. The ETC and BC (DXT) formats use
[etcpak](https://github.com/wolfpld/etcpak), compiled to an 89 KB WASM file. The ASTC formats use
[astc-encoder](https://github.com/ARM-software/astc-encoder), compiled to a second one of 174 KB,
which is loaded only for ASTC.

**Not checked: that a Unity player loads the encoded bytes.** The tests read them back with
`unity-asset-reader-texture`. Try your output in your game.

## Install

```bash
npm install unity-asset-reader unity-asset-reader-encode
```

`unity-asset-reader` is a peer dependency, so your app has exactly one copy of the parser. This
package needs version 2 of it.

## Usage

```js
import { TextureFormat } from "unity-asset-reader";
import { encodeTexture } from "unity-asset-reader-encode";

// A 2 x 2 picture: red and green on top, blue and half-transparent white below.
const data = new Uint8Array([
  255, 0, 0, 255, /**/ 0, 255, 0, 255,
  0, 0, 255, 255, /**/ 255, 255, 255, 128,
]);
const bytes = await encodeTexture({ data, width: 2, height: 2 }, TextureFormat.ETC2_RGBA8);
```

- **The picture** is 4 bytes per pixel (R G B A), top row first. The browser's `ImageData` fits, and
  so does what `decodeTexture2D()` returns.
- **The bytes** are the image data of a Texture2D with these `m_Width`, `m_Height` and
  `m_TextureFormat`: one mip level, bottom row first, as Unity stores it.
- **Encoding blocks the thread.** Run big pictures in a Worker.

### In a browser

The uncompressed formats need no setup. For the others, serve the files of the package's `wasm/`
folder as static files, and load the encoder you need once:

```bash
mkdir -p public/wasm && cp node_modules/unity-asset-reader-encode/wasm/* public/wasm/
```

```js
import { initAstcEncoder, initEncoder } from "unity-asset-reader-encode";

await initEncoder({ wasmPath: "/wasm" }); // ETC and BC. The URL of the folder
await initAstcEncoder({ wasmPath: "/wasm" }); // ASTC
```

Each call downloads only its own encoder: `etcpak.js` and `etcpak.wasm`, or `astcenc.js` and
`astcenc.wasm`. Node.js finds the files by itself.

## Formats

| Formats | What is kept |
|---|---|
| `RGBA32`, `ARGB32`, `BGRA32` | Everything |
| `RGB24`, `BGR24` | The colour. Alpha is dropped |
| `RG16`, `R8` | Red and green, or red. The rest is dropped |
| `Alpha8` | Alpha. The colour is dropped |
| `ARGB4444`, `RGBA4444` | Every channel, rounded to 4 bits |
| `RGB565` | The colour, rounded to 5, 6 and 5 bits. Alpha is dropped |
| `YUY2` | The brightness of each pixel, and one colour for each two side by side. Alpha is dropped. The width must be even |
| `ETC_RGB4` | The colour, compressed (ETC1). Alpha is dropped |
| `ETC2_RGB` | The colour, compressed. Alpha is dropped |
| `ETC2_RGBA8` | The colour and alpha, compressed |
| `DXT1` | The colour, compressed (BC1). Alpha is dropped |
| `DXT5` | The colour and alpha, compressed (BC3) |
| `BC7` | The colour and alpha, compressed. Alpha can be off, see below |
| `ASTC_RGB_4x4`, `5x5`, `6x6`, `8x8`, `10x10`, `12x12`, and the same as `ASTC_RGBA_*` | The colour and alpha, compressed (LDR). The larger the block, the smaller the data and the more is lost |

`DXT1` could store pixels that are fully transparent, but this package does not write them: every
pixel comes back opaque, with the colour it has under its alpha. Use `DXT5` or `BC7` for a picture
with transparency.

`BC7` stores alpha less exactly than `DXT5`. A block of 4 x 4 opaque pixels comes back with alpha 254 or
255. Where opaque and transparent pixels share a block, alpha can be off by more: by up to 84 of 255 on
the sprite atlas measured below, whose alpha `DXT5` keeps exactly. So `DXT5` is the safer choice where
the edges of a cut-out matter more than its colours.

The `ASTC_RGB_*` and `ASTC_RGBA_*` names of a block size write the same bytes, and both keep alpha:
Unity's own `ASTC_4x4` is the value of `ASTC_RGB_4x4`. A block of any size takes 16 bytes, so
`ASTC_RGB_4x4` takes 8 bits a pixel, as `BC7` does, and `ASTC_RGB_12x12` less than 1.

ETC and BC store blocks of 4 x 4 pixels, ASTC blocks of the size in its name. Any picture size works: a
picture that does not fill its last blocks is padded by repeating its edge pixels.

These formats lose detail. Measured on three pictures, encoded and decoded again (PSNR in dB, higher is
closer to the source). The formats with alpha have two values, colour and alpha:

| Picture | `ETC_RGB4` | `ETC2_RGB` | `ETC2_RGBA8` | `DXT1` | `DXT5` | `BC7` |
|---|---|---|---|---|---|---|
| A smooth gradient | 36.6 | 42.2 | 42.2, 54.4 | 34.4 | 34.4, 49.4 | 40.3, 44.6 |
| A sprite atlas | 27.5 | 29.1 | 29.1, 49.9 | 27.3 | 27.3, exact | 41.0, 47.6 |
| A sprite sheet with hard edges | 27.6 | 28.0 | 28.0, 50.5 | 32.2 | 32.2, exact | 41.1, 54.4 |

The same for ASTC, by block size:

| Picture | 4x4 | 5x5 | 6x6 | 8x8 | 10x10 | 12x12 |
|---|---|---|---|---|---|---|
| A smooth gradient | 50.5, 40.8 | 50.6, 38.9 | 45.6, 37.0 | 42.1, 34.6 | 31.7, 43.4 | 30.4, 31.8 |
| A sprite atlas | 45.8, exact | 41.6, exact | 37.7, 40.6 | 29.2, 30.9 | 26.1, 23.4 | 24.0, 21.0 |
| A sprite sheet with hard edges | 45.0, exact | 41.5, exact | 39.2, exact | 33.5, 33.9 | 30.3, 24.8 | 26.4, 21.5 |

### Speed, and the quality of BC7 and ASTC

`BC7` and ASTC are far slower than the other formats, so they have a `quality` option:

```js
const bytes = await encodeTexture(image, TextureFormat.BC7, { quality: "fast" });
```

Measured in Node.js 22 on a 2.1 GHz Xeon, with the three pictures above repeated to 1024 x 1024
pixels, and the colour PSNR of each:

| Format, `quality` | Time | Gradient | Atlas | Sheet |
|---|---|---|---|---|
| `DXT1`, `DXT5` | 7 to 12 ms | 34.4 | 27.3 | 32.2 |
| `ETC2_RGBA8` | 70 to 190 ms | 42.2 | 29.1 | 28.0 |
| `BC7`, `"fast"` | 150 to 280 ms | 40.3 | 36.3 | 38.3 |
| `BC7`, `"normal"` (the default) | 310 to 460 ms | 40.3 | 41.0 | 41.1 |
| `BC7`, `"best"` | 1.5 to 2.3 s | 40.7 | 41.7 | 41.8 |
| ASTC 4x4, `"fast"` | 1.9 to 3.5 s | 40.7 | 43.4 | 42.1 |
| ASTC 4x4, `"normal"` (the default) | 5.0 to 8.8 s | 50.5 | 45.8 | 45.0 |
| ASTC 4x4, `"best"` | 7.7 to 13 s | 50.5 | 46.2 | 46.0 |
| ASTC 6x6, `"fast"` | 2.0 to 3.7 s | 36.2 | 34.4 | 33.8 |
| ASTC 6x6, `"normal"` (the default) | 6.2 to 8.8 s | 45.6 | 37.7 | 39.2 |
| ASTC 6x6, `"best"` | 15 to 25 s | 52.1 | 39.2 | 40.0 |
| ASTC 12x12, `"fast"` | 0.7 to 5.2 s | 29.2 | 23.4 | 25.7 |
| ASTC 12x12, `"normal"` (the default) | 3.8 to 12 s | 30.4 | 24.0 | 26.4 |
| ASTC 12x12, `"best"` | 16 to 29 s | 42.1 | 24.6 | 30.0 |

The other formats have one speed and ignore `quality`.

## API reference

| Export | What |
|---|---|
| `encodeTexture(image, format, options?)` | Encodes a picture in a `TextureFormat`. Returns a promise of a new `Uint8Array`. |
| `SourceImage` | The type of `image`: `{ data, width, height }`. |
| `EncodeOptions` | The type of `options`: `{ quality? }`, for `BC7` and ASTC only: `"fast"`, `"normal"` (the default) or `"best"`. |
| `initEncoder(options?)` | Loads the WASM the ETC and BC formats need. Browsers need it once, before the first picture in one of them; in Node.js it is optional. If it fails, call it again. |
| `initAstcEncoder(options?)` | The same for the ASTC formats, which have a WASM of their own. |
| `InitEncoderOptions` | The type of the options of both: `{ wasmPath? }`, the URL of the folder with the `wasm/` files. Node.js ignores it. |

Full JSDoc is in the package's type declarations, so your editor shows it on hover.

## Not supported

- The other texture formats, which throw `UnsupportedError`: `DXT3`, `BC4`, `BC5`, `BC6H`,
  `ASTC_HDR_*`, PVRTC, EAC, `ETC2_RGBA1`, Crunch, and the formats with 16-bit, half or float channels.
- Making mip levels. Encode each level yourself, from a picture of its size, and join the bytes.
- Transparent pixels in `DXT1`.
- Quality settings for the formats other than `BC7` and ASTC.
- Console layouts (Xbox 360 byte order, Switch swizzle).
- Writing the bytes into a bundle.

## Errors

- `UnsupportedError`: a format that is not in the table above, or `YUY2` with an odd width.
- `RangeError`: a width or height that is not a positive integer, or `data` that is not
  `width * height * 4` bytes, or a `quality` that is not one of the three.
- `Error`: the WASM cannot be loaded.

## How it is tested

Everything is encoded, decoded with `unity-asset-reader-texture`, and compared with the source
picture:

- The uncompressed formats, with every byte value in every channel. The image data of eight textures
  Unity made comes back byte for byte.
- The ETC, BC and ASTC formats, against a lower limit for the PSNR of each picture above, and of an opaque
  gradient. ASTC also with a picture of 61 x 47 pixels, which fills no last block.

## Requirements

Node.js 20.19+ or 22.12+ (`engines`: `^20.19.0 || >=22.12.0`), like `unity-asset-reader`, for
both `import` and `require`. Browsers and Web Workers: ES2020, and WebAssembly for the ETC, BC
and ASTC formats. The WASM is single-threaded and uses no SIMD, so pages need no special headers (COOP/COEP).

## Acknowledgements

- [etcpak](https://github.com/wolfpld/etcpak) (BSD-3-Clause, © 2013-2026 Bartosz Taudul): the ETC
  and BC encoders.
- [bc7enc](https://github.com/wolfpld/etcpak/blob/7f15da4739cc5f8562311bdbb800436986d268ca/bc7enc.cpp)
  (MIT or public domain, © 2020-2021 Richard Geldreich, Jr.): etcpak's BC7 encoder, the copy it
  contains.
- [astc-encoder](https://github.com/ARM-software/astc-encoder) (Apache-2.0, © 2011-2026 Arm Limited):
  the ASTC encoder.
- [Emscripten](https://github.com/emscripten-core/emscripten) (MIT): compiles them to WASM.

The full list is in the [repository README](https://github.com/fatal10110/unity-asset-reader/blob/main/README.md#acknowledgements).

## License

`MIT AND BSD-3-Clause AND Apache-2.0`. `wasm/etcpak.wasm` contains etcpak, which is under the BSD
3-Clause License (`LICENSE-ETCPAK`), and etcpak's copy of bc7enc, which is under the MIT License or
in the public domain, as you choose (`LICENSE-BC7ENC`). `wasm/astcenc.wasm` contains astc-encoder,
which is under the Apache License 2.0 (`LICENSE-APACHE`). The rest is MIT. See
[`NOTICE`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/encode/NOTICE).
