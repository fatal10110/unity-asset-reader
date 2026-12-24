# texture2ddecoder-wasm

[![npm version](https://img.shields.io/npm/v/texture2ddecoder-wasm.svg)](https://www.npmjs.com/package/texture2ddecoder-wasm)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/node-20.19%2B%20%7C%2022.12%2B-brightgreen.svg)](https://nodejs.org/)

Decode compressed GPU textures (BC, ETC, EAC, ASTC, PVRTC, ATC and Crunch) to plain pixels in
JavaScript. It is a WebAssembly build, so it runs in the browser and in Node.js with no native
toolchain. Use it for Unity textures, game assets, or any raw block-compressed data.

```bash
npm install texture2ddecoder-wasm
```

Try it now. Save this as `decode.mjs` and run `node decode.mjs`.

```javascript
import { decode_bc1 } from "texture2ddecoder-wasm";

// One BC1 block representing a solid red 4 x 4 texture; no input file needed.
const data = new Uint8Array([0, 248, 0, 0, 0, 0, 0, 0]);
const decoded = await decode_bc1(data, 4, 4);
if (!decoded) throw new Error("Texture decoding failed");
console.log(decoded.length); // 64 bytes: 4 x 4 pixels x 4 channels
console.log([...decoded.slice(0, 4)]); // [0, 0, 255, 255] — BGRA, not RGBA
```

**Live demo:** [fatal10110.github.io/unity-asset-reader/decoder.html](https://fatal10110.github.io/unity-asset-reader/decoder.html)

**In a browser**, first call `initialize({ wasmPath })` with the URL of the two WASM files: see
[Browser](#browser).

The input is the raw block data. A file such as `.dds`, `.ktx` or `.astc` has a header first: skip
it, and read the size and format from it. For Unity bundles, use
[`unity-asset-reader-texture`](https://www.npmjs.com/package/unity-asset-reader-texture) instead. It
finds the textures, calls this package, and returns RGBA with the top row first.

- [Quick Start Guide](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/decoder/QUICK_START.md): the shortest path for your setup.
- [Bundler Guide](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/decoder/BUNDLER_GUIDE.md): Vite, webpack, Next.js and others.

## Features

- **No native dependencies.** The codecs are compiled to WebAssembly.
- **Browser, Web Worker and Node.js**, with the same API.
- **Many formats:** BC1, BC3-BC7, ETC1/2, EAC, PVRTC, ASTC, ATC and Crunch.
- **TypeScript types** are included.

The codecs are those of
[Perfare's Texture2DDecoder](https://github.com/Perfare/AssetStudio/tree/master/Texture2DDecoderNative)
(AssetStudio), and cover the formats of
[K0lb3/texture2ddecoder](https://github.com/K0lb3/texture2ddecoder) (Python and native).

## Supported Formats

Each `decode_*` function takes the block data and the image size, and resolves to BGRA pixels, or to
`null` when the data does not decode. Crunch is compression on top of a block format: the two
`unpack_*` functions return the block data, which you then pass to that format's decoder.

| Format | Function | Notes |
|---|---|---|
| BC1 (DXT1) | `decode_bc1` | |
| BC3 (DXT5) | `decode_bc3` | [Differs from AssetStudio](#differences-from-assetstudio) on some blocks |
| BC4 | `decode_bc4` | One channel |
| BC5 | `decode_bc5` | Two channels |
| BC6H | `decode_bc6` | Unsigned. [Differs from AssetStudio](#differences-from-assetstudio) on some blocks |
| BC7 | `decode_bc7` | |
| ETC1 | `decode_etc1` | |
| ETC2 RGB | `decode_etc2` | |
| ETC2 RGB A1 | `decode_etc2a1` | 1-bit alpha |
| ETC2 RGBA8 | `decode_etc2a8` | 8-bit alpha |
| EAC R11 | `decode_eacr` | |
| EAC R11 signed | `decode_eacr_signed` | |
| EAC RG11 | `decode_eacrg` | |
| EAC RG11 signed | `decode_eacrg_signed` | |
| PVRTC 2 bpp and 4 bpp | `decode_pvrtc` | `is2bpp` picks the mode. The number of blocks across and down must be a power of two |
| ASTC | `decode_astc` | The block size is `blockWidth` x `blockHeight` |
| ATC RGB4 | `decode_atc_rgb4` | |
| ATC RGBA8 | `decode_atc_rgba8` | |
| Crunch | `unpack_crunch` | The original format, also in Unity before 2017.3 |
| Unity Crunch (Unity 2017.3+) | `unpack_unity_crunch` | Unity's own variant |

BC2 (DXT3) and signed BC6H have no function here. `unity-asset-reader-texture` decodes DXT3.

### Differences from AssetStudio

Two formats decode differently here than in AssetStudio and K0lb3/texture2ddecoder:

- **BC3:** the colour part always decodes in 4-colour mode, as the S3TC specification says. Blocks
  whose first colour is not larger than the second (`c0 <= c1`) come out different
  ([#137](https://github.com/fatal10110/unity-asset-reader/issues/137)).
- **BC6H:** a colour endpoint at half its range or at its maximum follows the format's rule for the
  largest endpoint ([#490](https://github.com/fatal10110/unity-asset-reader/issues/490)).

## Installation

```bash
npm install texture2ddecoder-wasm
```

## Usage

Complete projects for Node.js, Vite, React and Next.js are in
[examples/](https://github.com/fatal10110/unity-asset-reader/tree/main/packages/decoder/examples).

### Node.js

There is nothing to set up. The first call loads the WASM files from the installed package.

```typescript
import { readFileSync } from "node:fs";
import { decode_astc } from "texture2ddecoder-wasm";

// Raw ASTC blocks, without the 16-byte header of an .astc file.
const data = readFileSync("texture.bin");
const pixels = await decode_astc(data, 512, 512, 4, 4); // 512 x 512 pixels, 4 x 4 blocks
if (!pixels) throw new Error("The data does not decode");
```

`require("texture2ddecoder-wasm")` works too.

### Browser

The decoder is two files, `texture2ddecoder.js` and `texture2ddecoder.wasm`, which the browser
fetches at run time. Call `initialize` once with the URL of the folder that holds them:

```typescript
import { initialize, decode_bc1 } from "texture2ddecoder-wasm";

await initialize({ wasmPath: "/wasm" });

const response = await fetch("texture.bin");
const pixels = await decode_bc1(await response.arrayBuffer(), 512, 512);
```

There are two ways to serve the files:

- **From your own site (for production).** Copy them into your public folder, and use `"/wasm"`:

  ```bash
  npx texture2ddecoder-copy-wasm public/wasm
  ```

  Copy them again after every update of the package, so that they match its version.
- **From a CDN (for a quick start).** Nothing to copy:

  ```typescript
  await initialize({
    wasmPath: "https://cdn.jsdelivr.net/npm/texture2ddecoder-wasm@1.3.0/wasm",
  });
  ```

  Use the version you installed, not `@latest`.

The same call works in a Web Worker. Decode large textures there, to keep the page responsive.

### Without a build step

A plain HTML page can load the package itself from the CDN too:

```html
<script type="module">
  import {
    initialize,
    decode_bc1,
  } from "https://cdn.jsdelivr.net/npm/texture2ddecoder-wasm@1.3.0/dist/index.mjs";

  await initialize({
    wasmPath: "https://cdn.jsdelivr.net/npm/texture2ddecoder-wasm@1.3.0/wasm",
  });

  // const pixels = await decode_bc1(textureData, width, height);
</script>
```

Serve the page over HTTP: from `file://`, the browser blocks reading your texture files. A page that
decodes a texture and draws it is
[examples/cdn-example.html](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/decoder/examples/cdn-example.html).

### Draw the result

The output is BGRA. A canvas and most image libraries want RGBA, so swap red and blue:

```typescript
for (let i = 0; i < pixels.length; i += 4) {
  const blue = pixels[i];
  pixels[i] = pixels[i + 2];
  pixels[i + 2] = blue;
}
const image = new ImageData(new Uint8ClampedArray(pixels), width, height);
canvas.getContext("2d").putImageData(image, 0, 0);
```

Rows come out in the order they are stored. Unity stores the bottom row first, so a Unity texture
is upside down until you reverse them.

## API Reference

### Decoders

Most decoders have the same signature. The [table above](#supported-formats) lists them.

```typescript
decode_bc1(data: Uint8Array | ArrayBuffer, width: number, height: number): Promise<Uint8Array | null>
```

- `data` is the block data. A Node.js `Buffer` works too. Only the first `width` x `height` image is
  read, so data with more mip levels after it is fine.
- The result is a new array of BGRA pixels, 8 bits per channel: `width * height * 4` bytes.
- It is `null` when the data cannot be decoded, also when it is shorter than the size needs.

Two take more arguments:

```typescript
decode_pvrtc(data, width, height, is2bpp?: boolean)
decode_astc(data, width, height, blockWidth: number, blockHeight: number)
```

- `is2bpp`: `true` for 2 bits per pixel, `false` (the default) for 4.
- `blockWidth`, `blockHeight`: the ASTC block size in pixels, such as 4 and 4, up to 12 and 12. A
  block that is illegal in the format decodes to magenta, its error colour.

### Crunch

```typescript
unpack_crunch(data: Uint8Array | ArrayBuffer, level?: number): Promise<Uint8Array | null>
unpack_unity_crunch(data: Uint8Array | ArrayBuffer, level?: number): Promise<Uint8Array | null>
```

They unpack one mip level (one of the smaller copies stored with an image) to block data. `level` is
0 by default, the full size. Each level is half as wide and high as the one before, rounded down,
but at least 1 pixel. For example, level 1 of a 512 x 512 DXT1 texture from Unity 2017.3 or later:

```typescript
const blocks = await unpack_unity_crunch(data, 1);
const pixels = blocks && (await decode_bc1(blocks, 256, 256));
```

The result is `null` when the data does not unpack or has no such level. Damaged data can also give
wrong blocks, when the damage does not show. If it stops the WebAssembly module, the next call loads
the module again by itself, in a browser with the options `initialize()` got.

`level` needs 1.3.0 or later, for the package and for the files at `wasmPath`.

### Initialization

#### `initialize(options?: { wasmPath?: string; locateFile?: (path: string, prefix: string) => string }): Promise<void>`

Loads the WebAssembly module. In Node.js the first decode call does this for you, and `wasmPath` is
ignored. In a browser or a Web Worker you must call it yourself: without it, decode calls reject.

- `wasmPath`: the URL of the folder with the WASM files, or of the `.js` file itself. A path that
  starts with `/` is resolved against the page's or the Worker's address.
- `locateFile` (optional): returns the URL of the `.wasm` file, when it is not next to the `.js`
  file. In a browser `wasmPath` is still needed, for the `.js` file:

  ```typescript
  await initialize({
    wasmPath: "/wasm",
    locateFile: (path) => `https://cdn.example.com/custom/${path}`,
  });
  ```

You can call it as often as you like: calls made while the module loads share that load, and later
ones return at once. After a failed load you can call it again.

#### `dispose(): void`

Releases the WebAssembly module and its memory (1.3.0 and later). WASM memory never shrinks, so what
one large decode needed stays in use until you call this.

```typescript
const pixels = await decode_bc7(data, 16384, 16384);
dispose();
```

- Calls made before `dispose()` still finish.
- In Node.js the next decode call loads the module again.
- In a browser or a Web Worker, call `initialize()` again before the next decode, with its options:
  they are not kept.
- The JavaScript engine frees the memory at its next garbage collection, not at once.
- With `unity-asset-reader-texture`, call its `disposeTexture()` instead.

## Building from Source

You need Node.js 20.19+ or 22.12+, and [Docker](https://www.docker.com/get-started) for the
WebAssembly build. Docker runs the pinned Emscripten image, so you do not install Emscripten.

```bash
git clone --recurse-submodules https://github.com/fatal10110/unity-asset-reader.git
cd unity-asset-reader
npm ci

npm run build:wasm    # C++ to WebAssembly, in Docker
npm run build:rollup  # TypeScript
npm test -w texture2ddecoder-wasm
```

The WebAssembly build is
[scripts/build-wasm.sh](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/decoder/scripts/build-wasm.sh).

## License & Credits

This project is licensed under MIT.

The decoders are the C++ sources of [K0lb3's texture2ddecoder](https://github.com/K0lb3/texture2ddecoder)
(MIT, © K0lb3), included as a git submodule and compiled to WebAssembly with
[Emscripten](https://github.com/emscripten-core/emscripten) (MIT or University of Illinois/NCSA),
which also generates the JavaScript loader in `wasm/`.

The texture compression codecs were derived from the following sources:

| Codec          | License       | Source                                                                                                                                |
| -------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| ATC            | MIT           | [Perfare/AssetStudio - Texture2DDecoderNative/atc.cpp](https://github.com/Perfare/AssetStudio/blob/master/Texture2DDecoderNative/atc.cpp) |
| ASTC           | MIT           | [Ishotihadus/mikunyan - ext/decoders/native/astc.c](https://github.com/Ishotihadus/mikunyan/tree/master/ext/decoders/native/astc.c)   |
| BCn            | MIT           | [Perfare/AssetStudio - Texture2DDecoderNative/bcn.cpp](https://github.com/Perfare/AssetStudio/blob/master/Texture2DDecoderNative/bcn.cpp) |
| ETC            | MIT           | [Ishotihadus/mikunyan - ext/decoders/native/etc.c](https://github.com/Ishotihadus/mikunyan/tree/master/ext/decoders/native/etc.c)     |
| f16            | MIT           | [Maratyszcza/FP16](https://github.com/Maratyszcza/FP16)                                                                               |
| PVRTC          | MIT           | [Ishotihadus/mikunyan - ext/decoders/native/pvrtc.c](https://github.com/Ishotihadus/mikunyan/tree/master/ext/decoders/native/pvrtc.c) |
| Crunch         | PUBLIC DOMAIN | [BinomialLLC/crunch](https://github.com/BinomialLLC/crunch)                                                                           |
| Crunch (Unity) | ZLIB          | [Unity-Technologies/crunch](https://github.com/Unity-Technologies/crunch)                                                             |

## Related Projects

- [texture2ddecoder](https://github.com/K0lb3/texture2ddecoder) - the C++ decoders this package compiles, with Python bindings
- [AssetStudio](https://github.com/Perfare/AssetStudio) - Original C++ texture decoders
- [UnityPy](https://github.com/K0lb3/UnityPy) - Unity asset extraction tool
- [unity-asset-reader-texture](https://www.npmjs.com/package/unity-asset-reader-texture) - decodes Unity `Texture2D` and `Sprite` assets with this package; [COMPARISON.md](https://github.com/fatal10110/unity-asset-reader/blob/main/COMPARISON.md) compares it with similar npm packages

## Contributing

Contributions are welcome. The [Contributing Guide](https://github.com/fatal10110/unity-asset-reader/blob/main/CONTRIBUTING.md) has the
development setup, how to build and test your changes, and how to propose them.

## Platform Support

- **Node.js**: 20.19+ or 22.12+ (`engines`: `^20.19.0 || >=22.12.0`), for both `import` and `require`
- **Browsers**: Chrome and Edge 85+, Firefox 79+, Safari 15+. These are the first versions with every
  WebAssembly and JavaScript feature the build uses. In a Web Worker, Firefox needs 114+, for
  `import()`. No special headers (COOP/COEP) are needed.
- **Content Security Policy**: `script-src` needs `'unsafe-eval'`. See the
  [Bundler Guide](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/decoder/BUNDLER_GUIDE.md#issue-content-security-policy-csp-errors).
- **Operating systems**: any that runs one of these; the WebAssembly is the same everywhere.
- Node.js 22 prints a `MODULE_TYPELESS_PACKAGE_JSON` warning when it loads the module. It is
  harmless.
