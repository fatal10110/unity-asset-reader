# unity-asset-reader-encode

Encode pictures as Unity texture data: RGBA pixels in, the bytes of a Texture2D out. It is an add-on
for [`unity-asset-reader`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md)
and the reverse of
[`unity-asset-reader-texture`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/texture/README.md),
which decodes them. It runs in browsers and Node.js.

The uncompressed formats are TypeScript. The ETC formats use
[etcpak](https://github.com/wolfpld/etcpak), compiled to a 38 KB WASM file.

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

The uncompressed formats need no setup. For the ETC formats, serve the two files of the package's
`wasm/` folder as static files, and load them once:

```bash
mkdir -p public/wasm && cp node_modules/unity-asset-reader-encode/wasm/* public/wasm/
```

```js
import { initEncoder } from "unity-asset-reader-encode";

await initEncoder({ wasmPath: "/wasm" }); // the URL of the folder
```

Node.js finds the files by itself.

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

ETC stores blocks of 4 x 4 pixels. Any size works: a picture that does not fill its last blocks is
padded by repeating its edge pixels.

ETC loses detail. Measured on three pictures, encoded and decoded again (PSNR in dB, higher is
closer to the source):

| Picture | `ETC_RGB4` | `ETC2_RGB` | `ETC2_RGBA8`: colour, alpha |
|---|---|---|---|
| A smooth gradient | 36.6 | 42.2 | 42.2, 54.4 |
| A sprite atlas | 27.5 | 29.1 | 29.1, 49.9 |
| A sprite sheet with hard edges | 27.6 | 28.0 | 28.0, 50.5 |

## API reference

| Export | What |
|---|---|
| `encodeTexture(image, format)` | Encodes a picture in a `TextureFormat`. Returns a promise of a new `Uint8Array`. |
| `SourceImage` | The type of `image`: `{ data, width, height }`. |
| `initEncoder(options?)` | Loads the WASM the ETC formats need. Browsers need it once, before the first ETC picture; in Node.js it is optional. If it fails, call it again. |
| `InitEncoderOptions` | The type of its options: `{ wasmPath? }`, the URL of the folder with the `wasm/` files. Node.js ignores it. |

Full JSDoc is in the package's type declarations, so your editor shows it on hover.

## Not supported

- The other texture formats, which throw `UnsupportedError`: BC (DXT), ASTC, PVRTC, EAC,
  `ETC2_RGBA1`, Crunch, and the formats with 16-bit, half or float channels.
- Making mip levels. Encode each level yourself, from a picture of its size, and join the bytes.
- Quality settings.
- Console layouts (Xbox 360 byte order, Switch swizzle).
- Writing the bytes into a bundle.

## Errors

- `UnsupportedError`: a format that is not in the table above, or `YUY2` with an odd width.
- `RangeError`: a width or height that is not a positive integer, or `data` that is not
  `width * height * 4` bytes.
- `Error`: the WASM cannot be loaded.

## How it is tested

Everything is encoded, decoded with `unity-asset-reader-texture`, and compared with the source
picture:

- The uncompressed formats, with every byte value in every channel. The image data of eight textures
  Unity made comes back byte for byte.
- The ETC formats, against a lower limit for the PSNR of each picture above.

## Requirements

Node.js 20.19+ or 22.12+ (`engines`: `^20.19.0 || >=22.12.0`), like `unity-asset-reader`, for
both `import` and `require`. Browsers and Web Workers: ES2020, and WebAssembly for the ETC formats.
The WASM is single-threaded and uses no SIMD, so pages need no special headers (COOP/COEP).

## Acknowledgements

- [etcpak](https://github.com/wolfpld/etcpak) (BSD-3-Clause, © 2013-2026 Bartosz Taudul): the ETC
  encoders.
- [Emscripten](https://github.com/emscripten-core/emscripten) (MIT): compiles them to WASM.

The full list is in the [repository README](https://github.com/fatal10110/unity-asset-reader/blob/main/README.md#acknowledgements).

## License

`MIT AND BSD-3-Clause`. The WASM contains etcpak, which is under the BSD 3-Clause License
(`LICENSE-ETCPAK`); the rest is MIT. See
[`NOTICE`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/encode/NOTICE).
