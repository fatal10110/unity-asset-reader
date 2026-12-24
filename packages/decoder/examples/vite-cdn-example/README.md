# Vite CDN Example

This example uses `texture2ddecoder-wasm` in a [Vite](https://vite.dev/) project, and loads the
library and its WASM files from the jsDelivr CDN. It decodes a real ETC2 texture and draws it on a
canvas. More buttons run the BC1, BC3, ETC1 and ASTC decoders on generated data.

## Quick Start

You need Node.js 20.19+ or 22.12+.

```bash
npm install
npm run dev      # development server with hot reload, on http://localhost:3000
npm run build    # production build in dist/
npm run preview  # serve the production build
```

## Project Structure

```
vite-cdn-example/
├── index.html                              # The page
├── vite.config.js
├── package.json
├── public/
│   └── compressed_etc2_rgba_400x400.bin    # 400x400 texture, ETC2 with 8-bit alpha (160 KB)
└── src/
    ├── main.js                             # Loads the decoder, decodes, draws
    └── style.css
```

## How It Works

[`src/main.js`](src/main.js) does the work:

1. It imports the library from the CDN, at a pinned version.
2. It calls `initialize({ wasmPath })` with the CDN folder of the same version.
3. It fetches the `.bin` file and calls `decode_etc2a8(data, 400, 400)`.
4. The result is BGRA, so it swaps red and blue, and puts the pixels on the canvas.

To change the version, change it in both URLs.

## Use your own copy instead of the CDN

To work offline, or to not depend on another server, serve the files from your site:

```bash
npm install texture2ddecoder-wasm
npx texture2ddecoder-copy-wasm public/wasm
```

```javascript
import { initialize, decode_etc2a8 } from "texture2ddecoder-wasm";

await initialize({ wasmPath: "/wasm" });
```

## Next Steps

- [Main README](../../README.md): formats and API
- [Other examples](../): other frameworks
