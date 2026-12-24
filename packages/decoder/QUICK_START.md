# Quick Start Guide

This guide gets `texture2ddecoder-wasm` running in Node.js, in a browser with no install, or in a
bundled web app. Pick the section that matches your project.

- [Node.js](#for-nodejs-projects): install and call a decode function.
- [Browser from a CDN](#quick-browser-demo-cdn---no-install): no install, no build tools.
- [Browser with build tools](#for-browser-projects-with-build-tools): copy the WASM files, then
  initialize.

Every decode function takes raw block data (without a `.dds`, `.ktx` or `.astc` file header), the
width and the height. It returns BGRA pixels, 4 bytes each, or `null` when the data does not decode.

## For Node.js Projects

```bash
npm install texture2ddecoder-wasm
```

```javascript
// app.mjs
import { readFileSync } from "node:fs";
import { decode_bc1 } from "texture2ddecoder-wasm";

const pixels = await decode_bc1(readFileSync("texture.bin"), 512, 512);
console.log(pixels); // Uint8Array of 512 * 512 * 4 bytes, or null
```

That is all: Node.js needs no `initialize()`. You need Node.js 20.19+ or 22.12+.

## Quick Browser Demo (CDN - No Install)

Load the library and its WASM files from the jsDelivr CDN:

```html
<!DOCTYPE html>
<html>
  <body>
    <script type="module">
      import {
        initialize,
        decode_bc1,
      } from "https://cdn.jsdelivr.net/npm/texture2ddecoder-wasm@1.3.0/dist/index.mjs";

      await initialize({
        wasmPath: "https://cdn.jsdelivr.net/npm/texture2ddecoder-wasm@1.3.0/wasm",
      });

      // One BC1 block: a solid red 4 x 4 texture.
      const pixels = await decode_bc1(new Uint8Array([0, 248, 0, 0, 0, 0, 0, 0]), 4, 4);
      console.log(pixels); // 0, 0, 255, 255, ... (BGRA)
    </script>
  </body>
</html>
```

[examples/cdn-example.html](examples/cdn-example.html) is a page that decodes a real texture and
draws it.

## For Browser Projects (with Build Tools)

### Step 1: Install

```bash
npm install texture2ddecoder-wasm
```

### Step 2: Copy WASM Files

The browser fetches two files at run time, `texture2ddecoder.js` and `texture2ddecoder.wasm`. Copy
them into the folder your site serves as is:

```bash
npx texture2ddecoder-copy-wasm public/wasm
```

That folder is `public` in Vite, Next.js, Create React App, Astro, Nuxt and Remix, and `static` in
SvelteKit. For webpack, Rollup, Parcel, esbuild and Angular, see the
[Bundler Guide](BUNDLER_GUIDE.md).

Copy them again after every update of the package. A script does it for you, and puts them into every
production build:

```json
{
  "scripts": {
    "prebuild": "texture2ddecoder-copy-wasm public/wasm",
    "build": "vite build"
  }
}
```

### Step 3: Initialize and Use

```javascript
import { initialize, decode_bc1 } from "texture2ddecoder-wasm";

await initialize({ wasmPath: "/wasm" });

const pixels = await decode_bc1(textureData, 512, 512);
```

You can call `initialize` before every decode: once the module is loaded, it returns at once. In a
framework, call it in code that runs in the browser, such as `useEffect` in React, `onMounted` in Vue
or `onMount` in Svelte. The [Bundler Guide](BUNDLER_GUIDE.md) has the code for each.

To draw the pixels on a canvas, swap BGRA to RGBA first: see
[Draw the result](README.md#draw-the-result).

## Load it only when needed

In a large app, import the decoder at the first use:

```javascript
button.onclick = async () => {
  const { initialize, decode_bc1 } = await import("texture2ddecoder-wasm");
  await initialize({ wasmPath: "/wasm" });
  const pixels = await decode_bc1(data, width, height);
};
```

When you have finished decoding, `dispose()` releases the memory. See
[the API reference](README.md#dispose-void).

## Troubleshooting

| Message | Fix |
|---|---|
| `Browser environment requires wasmPath parameter` | Call `await initialize({ wasmPath: "/wasm" })` before the first decode. |
| `Failed to load WASM module from ...` | The files are not at that URL. Check that it opens in the browser, and copy the files again (step 2). |

For more, see [Troubleshooting](BUNDLER_GUIDE.md#troubleshooting) in the Bundler Guide.

## Next Steps

- [Bundler Guide](BUNDLER_GUIDE.md): the setup for each bundler and framework.
- [API reference](README.md#api-reference) and
  [supported formats](README.md#supported-formats).
- [examples/](examples/): complete projects.
- [GitHub Issues](https://github.com/fatal10110/unity-asset-reader/issues): report a problem.
