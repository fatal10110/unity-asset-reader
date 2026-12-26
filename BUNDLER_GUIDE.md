# Bundler Guide

How to set up the reader packages with Vite, Next.js, a plain CDN page, and Node.js (ESM and
CommonJS). Most packages need no setup at all. Only the texture package does: it has two WASM files
that your app must serve.

For `texture2ddecoder-wasm` on its own, see its
[Bundler Guide](packages/decoder/BUNDLER_GUIDE.md).

- [What each package needs](#what-each-package-needs)
- [Run the reader in a Worker](#run-the-reader-in-a-worker)
- [Vite](#vite)
- [Next.js](#nextjs)
- [CDN, no bundler](#cdn-no-bundler)
- [Node.js: ESM and CommonJS](#nodejs-esm-and-commonjs)
- [Troubleshooting](#troubleshooting)

## What each package needs

| Package | In a bundler |
|---|---|
| `unity-asset-reader` | Nothing. Plain ES2020 with no WASM, no Node.js built-ins and no DOM. |
| `unity-asset-reader-mesh`, `-audio`, `-spine`, `-shader`, `-animation`, `-write` | Nothing, like `unity-asset-reader`. |
| `unity-asset-reader-texture` | Serve the two WASM files as static files, and pass the URL of their folder to `initTexture({ wasmPath })`. An app that reads only uncompressed formats (`RGBA32`, `RGB565`, ...) needs neither. |
| `unity-asset-reader-encode` | Nothing for the uncompressed formats. For ETC and BC, serve the two files of its `wasm/` folder as static files, and pass the URL of their folder to `initEncoder({ wasmPath })`. |
| `unity-asset-reader-node` | Node.js only (`node:fs`). Never import it in browser code. |
| `unity-asset-reader-cli` | Not for bundling: a command line tool, run with `npx unity-asset-reader-cli`. |

The pages work from any static host, with no special headers (COOP/COEP). They have to be served
over HTTP: `file://` does not work.

## Run the reader in a Worker

Parsing is synchronous. On the main thread, a big bundle freezes the page until it is parsed. So:

- Parse in a module Worker.
- Post plain data back: object lists, strings, RGBA pixels.
- Transfer the pixels' `ArrayBuffer`s instead of copying them.
- Do not post an `Env` or an asset: they hold functions, which cannot be posted.
- Copy a byte array from `asset.data` before you post it (`new Uint8Array(bytes)`). It is a view
  into the whole unpacked bundle, and posting it would send all of that.
- `bigint`s can be posted, but convert them to strings if the data also goes into JSON.

Every setup below uses a Worker. On the main thread, the same imports work unchanged, which is
fine for small files.

## Vite

Tested with Vite 7 and 8, in `vite` (dev) and `vite build`.

1. Install, and copy the WASM files into `public/`:

   ```bash
   npm install unity-asset-reader unity-asset-reader-texture
   npx texture2ddecoder-copy-wasm public/wasm
   ```

2. On Vite 7, build Workers as ES modules. The WASM loader uses a dynamic `import()`, which Vite
   7's default Worker format (`iife`) cannot hold. Vite 8 needs no config.

   ```js
   // vite.config.js
   import { defineConfig } from "vite";

   export default defineConfig({
     worker: { format: "es" },
   });
   ```

3. The Worker:

   ```js
   // src/reader.worker.js
   import { load, ClassID } from "unity-asset-reader";
   import { initTexture, decodeTexture2D } from "unity-asset-reader-texture";

   const ready = initTexture({ wasmPath: "/wasm" });

   self.onmessage = async ({ data: { name, bytes } }) => {
     await ready;
     const env = load([{ name, data: new Uint8Array(bytes) }]);
     for (const obj of env.objects) {
       if (obj.type !== ClassID.Texture2D) continue;
       const { data, width, height } = await decodeTexture2D(obj.read());
       self.postMessage({ width, height, rgba: data.buffer }, [data.buffer]);
     }
   };
   ```

4. The page:

   ```js
   // src/main.js
   const worker = new Worker(new URL("./reader.worker.js", import.meta.url), { type: "module" });

   worker.onmessage = ({ data: { width, height, rgba } }) => {
     const canvas = document.querySelector("canvas");
     canvas.width = width;
     canvas.height = height;
     canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
   };

   document.querySelector("input[type=file]").onchange = async ({ target }) => {
     const file = target.files[0];
     const bytes = await file.arrayBuffer();
     worker.postMessage({ name: file.name, bytes }, [bytes]);
   };
   ```

## Next.js

Tested with Next.js 16 (Turbopack, and `next build --webpack`), with `next build && next start`.

Import the packages in a module Worker started from a client component. No `next.config.js`
change is needed.

1. Install, and copy the WASM files into `public/`:

   ```bash
   npm install unity-asset-reader unity-asset-reader-texture
   npx texture2ddecoder-copy-wasm public/wasm
   ```

2. The Worker:

   ```js
   // app/reader.worker.js
   import { load, ClassID } from "unity-asset-reader";
   import { initTexture, decodeTexture2D } from "unity-asset-reader-texture";

   const ready = initTexture({ wasmPath: "/wasm" });

   self.onmessage = async ({ data: { name, bytes } }) => {
     await ready;
     const env = load([{ name, data: new Uint8Array(bytes) }]);
     for (const obj of env.objects) {
       if (obj.type !== ClassID.Texture2D) continue;
       const { data, width, height } = await decodeTexture2D(obj.read());
       self.postMessage({ width, height, rgba: data.buffer }, [data.buffer]);
     }
   };
   ```

3. The client component:

   ```jsx
   // app/page.jsx
   "use client";

   import { useEffect, useRef } from "react";

   export default function Page() {
     const worker = useRef(null);
     useEffect(() => {
       worker.current = new Worker(new URL("./reader.worker.js", import.meta.url), { type: "module" });
       worker.current.onmessage = ({ data }) => console.log(data);
       return () => worker.current.terminate();
     }, []);

     const pick = async (event) => {
       const file = event.target.files[0];
       const bytes = await file.arrayBuffer();
       worker.current.postMessage({ name: file.name, bytes }, [bytes]);
     };
     return <input type="file" onChange={pick} />;
   }
   ```

**On the server**, in a route handler, `initTexture()` takes no options, as in
[Node.js](#nodejs-esm-and-commonjs). No `next.config.js` change is needed either.

## CDN, no bundler

[`examples/cdn.html`](examples/cdn.html) is a complete page: pick a bundle, list its objects, draw
a texture. Its Worker, [`examples/cdn-worker.js`](examples/cdn-worker.js), is made to be copied.

Import jsDelivr's `/+esm` builds:

```js
const CDN = "https://cdn.jsdelivr.net/npm";
const { load, ClassID } = await import(`${CDN}/unity-asset-reader@2/+esm`);
const { initTexture, decodeTexture2D } = await import(`${CDN}/unity-asset-reader-texture@2/+esm`);
await initTexture({ wasmPath: `${CDN}/texture2ddecoder-wasm@1/wasm` });
```

The packages import each other by bare name (`unity-asset-reader`, `texture2ddecoder-wasm`), which a
browser cannot resolve, and import maps do not apply inside Workers. The `/+esm` builds have those
names rewritten to CDN URLs.

**Pin exact versions in production.** Each package has its own version, and the `/+esm` build of the
texture package imports one exact version of the other two. Use those same versions, or the page
loads a second copy of the parser. To see which they are, open
`https://cdn.jsdelivr.net/npm/unity-asset-reader-texture@<version>/+esm` and look at its imports.

To try the page on this repo's own builds, see [`examples/README.md`](examples/README.md).

## Node.js: ESM and CommonJS

```js
// ESM
import { load, ClassID } from "unity-asset-reader";
import { initTexture, decodeTexture2D } from "unity-asset-reader-texture";
import { loadPath } from "unity-asset-reader-node";
```

```js
// CommonJS
const { load, ClassID } = require("unity-asset-reader");
const { initTexture, decodeTexture2D } = require("unity-asset-reader-texture");
const { loadPath } = require("unity-asset-reader-node");
```

In Node.js, `initTexture()` takes no options: the WASM files are found in the installed
`texture2ddecoder-wasm` package.

**Node.js version.** Every package needs Node.js 20.19+ or 22.12+
(`engines`: `^20.19.0 || >=22.12.0`), for both `import` and `require`. Older versions cannot
`require()` the LZMA dependency, `lzma1`, or load the WASM.

**Bundling a Node.js app** (esbuild, Rollup, webpack with `target: "node"`): keep
`texture2ddecoder-wasm` external. `initTexture()` finds the WASM files relative to its own
installed location.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `Invalid value "iife" for option "worker.format"` (Vite build) | Set `worker: { format: "es" }` in `vite.config.js`. |
| `Failed to load WASM module from ...` | The two files are not at that URL. Run `npx texture2ddecoder-copy-wasm public/wasm`, and check that `<wasmPath>/texture2ddecoder.js` opens in the browser. |
| `Browser environment requires wasmPath parameter` | `initTexture()` without options only works in Node.js. In a browser, pass `{ wasmPath }`. |
| `Can't resolve 'module'`, `Cannot find module 'unknown'`, `Failed to fetch dynamically imported module: .../texture2ddecoder.js?import` or `TypeError: a is not a function` | An old `texture2ddecoder-wasm` (1.2.4 or earlier). Update it: `npm update texture2ddecoder-wasm`. |
| A Content Security Policy error about `unsafe-eval` or WebAssembly | The WASM loader needs `'unsafe-eval'` in `script-src`; see the [decoder's guide](packages/decoder/BUNDLER_GUIDE.md#issue-content-security-policy-csp-errors). |
| `decodeTexture2D: the texture decoder is not initialized` | Await `initTexture()` before the first `decodeTexture2D()`. Only uncompressed formats decode without it. |
| `ERR_REQUIRE_ESM` on `lzma1` | Node.js below 20.19 / 22.12 cannot `require()` it. Use `import`, or a newer Node.js. |
| `Cannot use 'import.meta' outside a module` from `initTexture()` | Node.js below 20.19. Upgrade. |
| The page freezes while a bundle loads | The reader runs on the main thread. Move it into a Worker. |
