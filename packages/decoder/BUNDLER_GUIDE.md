# Bundler Configuration Guide

How to use `texture2ddecoder-wasm` with each common bundler and framework.

The decoder is two files that the browser fetches at run time: `texture2ddecoder.js`, a small loader,
and `texture2ddecoder.wasm`. Bundlers leave them out of your bundle, so your site has to serve them.
Every setup is the same three steps:

1. Install the package.
2. Copy the two files to a folder your site serves.
3. Call `initialize()` with the URL of that folder.

```bash
npm install texture2ddecoder-wasm
npx texture2ddecoder-copy-wasm public/wasm
```

```javascript
import { initialize, decode_bc1 } from "texture2ddecoder-wasm";

await initialize({ wasmPath: "/wasm" });
const pixels = await decode_bc1(textureData, 512, 512);
```

The sections below say which folder to copy to, and what else a tool needs. Most need nothing else.

## Pick your setup

| You use | Go to |
| --- | --- |
| No bundler (plain HTML, CodePen, a demo) | [CDN Usage](#cdn-usage-no-bundler) |
| Node.js | [Node.js](#nodejs) (no path needed) |
| Vite (plain, React or Vue) | [Vite](#vite) |
| Webpack 5 | [Webpack 5](#webpack-5) |
| Next.js (App Router or Pages Router) | [Next.js](#nextjs) |
| Create React App | [Create React App](#create-react-app-cra) |
| Rollup | [Rollup](#rollup) |
| Parcel | [Parcel](#parcel) |
| esbuild | [esbuild](#esbuild) |
| SvelteKit | [SvelteKit](#sveltekit) |
| Angular | [Angular](#angular) |
| Astro | [Astro](#astro) |
| Nuxt 3 | [Nuxt 3](#nuxt-3) |
| Remix | [Remix](#remix) |
| Something is not working | [Troubleshooting](#troubleshooting) |
| Making it faster | [Performance Tips](#performance-tips) |

## General Principles

These hold for every bundler.

### Copy the WASM files again after an update

The files have to match the installed version of the package. Fixes to a decoder are in the `.wasm`
file, so an old copy keeps the old behaviour. Let a script copy them before every build:

```json
{
  "scripts": {
    "prebuild": "texture2ddecoder-copy-wasm public/wasm",
    "build": "vite build"
  }
}
```

The copies are generated files, so add `public/wasm/` to `.gitignore`.

### What `wasmPath` can be

- A path from the root of your site: `"/wasm"`. When the site is deployed under a sub-path, include
  it: `"/my-app/wasm"`.
- A full URL: `"https://cdn.example.com/wasm"`.
- Not a bare name: `"wasm"` fails with `Failed to resolve module specifier`.

### Initialize in the browser

`initialize()` belongs in code that runs in the browser: an event handler, `useEffect` in React,
`onMounted` in Vue, `onMount` in Svelte. Importing the package during server-side rendering is
harmless: it loads nothing until the first call.

You can call `initialize()` as often as you like. Once the module is loaded, it returns at once.

### React component

This component works in every React setup below:

```jsx
import { useEffect, useState } from "react";
import { initialize } from "texture2ddecoder-wasm";

export default function TextureDecoder() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    initialize({ wasmPath: "/wasm" }).then(() => setReady(true), setError);
  }, []);

  if (error) return <div>Error: {error.message}</div>;
  return ready ? <div>Ready to decode</div> : <div>Loading...</div>;
}
```

### Without copying

The package exports its two files as `texture2ddecoder-wasm/wasm/*` (1.3.0 and later). A bundler that
can turn an import into a URL can then serve them for you. Pass the URL of the `.js` file as
`wasmPath`, and return the URL of the `.wasm` file from `locateFile`:

```javascript
import { initialize } from "texture2ddecoder-wasm";

// Vite
import glueUrl from "texture2ddecoder-wasm/wasm/texture2ddecoder.js?url";
import wasmUrl from "texture2ddecoder-wasm/wasm/texture2ddecoder.wasm?url";

// Webpack 5 (instead of the two imports above)
// const glueUrl = new URL("texture2ddecoder-wasm/wasm/texture2ddecoder.js", import.meta.url).href;
// const wasmUrl = new URL("texture2ddecoder-wasm/wasm/texture2ddecoder.wasm", import.meta.url).href;

await initialize({ wasmPath: glueUrl, locateFile: () => wasmUrl });
```

Import the `.js` file as a URL only. In a browser bundle, a plain `import` of it gives an empty
module.

## Node.js

There is nothing to copy or configure. The first decode call loads the files from the installed
package:

```javascript
import { decode_bc1 } from "texture2ddecoder-wasm";

const pixels = await decode_bc1(textureData, 512, 512);
```

If you bundle a Node.js app, keep `texture2ddecoder-wasm` external, so that it finds its files in
`node_modules`.

## CDN Usage (No Bundler)

A plain page can import the package and its WASM files from a CDN. Serve the page over HTTP: from
`file://`, the browser blocks reading your texture files.

```html
<script type="module">
  import {
    initialize,
    decode_bc1,
  } from "https://cdn.jsdelivr.net/npm/texture2ddecoder-wasm@1.3.0/dist/index.mjs";

  await initialize({
    wasmPath: "https://cdn.jsdelivr.net/npm/texture2ddecoder-wasm@1.3.0/wasm",
  });

  console.log("Ready to decode");
</script>
```

[examples/cdn-example.html](examples/cdn-example.html) is a complete page
([how to run it](examples/cdn-example-README.md)).

### CDN URLs

Use the same version in both URLs:

| Version in the URL | You get |
| --- | --- |
| `texture2ddecoder-wasm@1.3.0` | That version. Use this in production |
| `texture2ddecoder-wasm@1` | The latest 1.x |
| `texture2ddecoder-wasm` | The latest version |

Other CDNs that serve npm packages work too:

- **unpkg:** `https://unpkg.com/texture2ddecoder-wasm@1.3.0/dist/index.mjs`, and `wasmPath`
  `https://unpkg.com/texture2ddecoder-wasm@1.3.0/wasm`.
- **esm.sh:** `https://esm.sh/texture2ddecoder-wasm@1.3.0`, with the `wasmPath` of jsDelivr or
  unpkg.

An app with a bundler can use a CDN `wasmPath` too, and skip the copy. Then use the version you
installed.

## Vite

```bash
npm install texture2ddecoder-wasm
npx texture2ddecoder-copy-wasm public/wasm
```

```javascript
// src/main.js
import { initialize, decode_bc1 } from "texture2ddecoder-wasm";

await initialize({ wasmPath: "/wasm" });
const pixels = await decode_bc1(textureData, 512, 512);
```

- If you set `base` in the Vite config, use ``{ wasmPath: `${import.meta.env.BASE_URL}wasm` }``.
- To call the decoder in a Web Worker, Vite 7 needs `worker: { format: "es" }` in the config.
- To skip the copy, import the files as URLs: see [Without copying](#without-copying).

### Vite + React

Use the [React component](#react-component) as it is. A project is in
[examples/vite-react-example/](examples/vite-react-example/).

### Vite + Vue

```vue
<!-- src/App.vue -->
<script setup>
import { ref, onMounted } from "vue";
import { initialize } from "texture2ddecoder-wasm";

const ready = ref(false);

onMounted(async () => {
  await initialize({ wasmPath: "/wasm" });
  ready.value = true;
});
</script>

<template>
  <div v-if="ready">Ready to decode</div>
  <div v-else>Loading...</div>
</template>
```

## Webpack 5

Copy the files into the output folder with `copy-webpack-plugin`:

```bash
npm install texture2ddecoder-wasm
npm install copy-webpack-plugin --save-dev
```

```javascript
// webpack.config.js
const path = require("path");
const CopyWebpackPlugin = require("copy-webpack-plugin");

module.exports = {
  // ...your entry, output and loaders
  plugins: [
    new CopyWebpackPlugin({
      patterns: [
        {
          from: path.resolve(__dirname, "node_modules/texture2ddecoder-wasm/wasm"),
          to: "wasm",
        },
      ],
    }),
  ],
};
```

Then call `initialize({ wasmPath: "/wasm" })`. No WebAssembly option or Node.js polyfill is needed:
the `.wasm` file never goes through webpack. To do it without the plugin, see
[Without copying](#without-copying).

## Next.js

```bash
npm install texture2ddecoder-wasm
npx texture2ddecoder-copy-wasm public/wasm
```

No `next.config.js` change is needed, with Turbopack or webpack.

Initialize in the browser. The [React component](#react-component) works in both routers. In the App
Router, make it a client component with `"use client";` as its first line:

```tsx
// app/texture-viewer/page.tsx
"use client";

import { useEffect, useState } from "react";
import { initialize } from "texture2ddecoder-wasm";

export default function TextureViewer() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    initialize({ wasmPath: "/wasm" }).then(() => setReady(true));
  }, []);

  return ready ? <div>Ready to decode</div> : <div>Loading...</div>;
}
```

In a route handler, which runs in Node.js, call the decode functions without `initialize()`. A project
is in [examples/nextjs-example/](examples/nextjs-example/).

## Create React App (CRA)

CRA serves the `public` folder as is, so you do not have to change its hidden webpack config:

```bash
npm install texture2ddecoder-wasm
npx texture2ddecoder-copy-wasm public/wasm
```

```json
{
  "scripts": {
    "prestart": "texture2ddecoder-copy-wasm public/wasm",
    "start": "react-scripts start",
    "prebuild": "texture2ddecoder-copy-wasm public/wasm",
    "build": "react-scripts build"
  }
}
```

Then use the [React component](#react-component).

## Rollup

Resolve packages for the browser, and write to a folder, not to one file: the package has a dynamic
import, which makes a second chunk.

```javascript
// rollup.config.js
import resolve from "@rollup/plugin-node-resolve";

export default {
  input: "src/index.js",
  output: { dir: "dist", format: "es" },
  plugins: [resolve({ browser: true })],
};
```

Copy the files next to the bundle after the build:

```json
{
  "scripts": {
    "build": "rollup -c && texture2ddecoder-copy-wasm dist/wasm"
  }
}
```

When `dist` is the root of your site, `wasmPath` is `"/wasm"`.

## Parcel

`parcel-reporter-static-files-copy` copies the files into the output folder:

```bash
npm install texture2ddecoder-wasm
npm install parcel-reporter-static-files-copy --save-dev
```

`.parcelrc`:

```json
{
  "extends": "@parcel/config-default",
  "reporters": ["...", "parcel-reporter-static-files-copy"]
}
```

`package.json`:

```json
{
  "staticFiles": {
    "staticPath": [
      {
        "staticPath": "node_modules/texture2ddecoder-wasm/wasm",
        "staticOutPath": "wasm"
      }
    ]
  }
}
```

Then call `initialize({ wasmPath: "/wasm" })`.

## esbuild

Bundle for the browser, and copy the files next to the bundle:

```json
{
  "scripts": {
    "build": "esbuild src/index.js --bundle --format=esm --outfile=dist/bundle.js && texture2ddecoder-copy-wasm dist/wasm"
  }
}
```

When `dist` is the root of your site, `wasmPath` is `"/wasm"`.

## SvelteKit

Copy the files into `static`. No Vite or Svelte config is needed.

```bash
npm install texture2ddecoder-wasm
npx texture2ddecoder-copy-wasm static/wasm
```

```svelte
<!-- src/routes/+page.svelte -->
<script>
  import { onMount } from "svelte";
  import { initialize } from "texture2ddecoder-wasm";

  let ready = false;
  let error = "";

  onMount(async () => {
    try {
      await initialize({ wasmPath: "/wasm" });
      ready = true;
    } catch (err) {
      error = err.message;
    }
  });
</script>

{#if error}
  <p>Error: {error}</p>
{:else if ready}
  <p>Ready to decode</p>
{:else}
  <p>Loading...</p>
{/if}
```

## Angular

`angular.json` can copy the files from `node_modules` on every build. Add this entry to `assets`, in
the options of `build` and of `test`, next to the entries you have:

```json
{
  "glob": "**/*",
  "input": "node_modules/texture2ddecoder-wasm/wasm",
  "output": "/wasm"
}
```

Call the decoder from a service:

```typescript
// src/app/services/texture-decoder.service.ts
import { Injectable } from "@angular/core";
import { initialize, decode_bc1 } from "texture2ddecoder-wasm";

@Injectable({ providedIn: "root" })
export class TextureDecoderService {
  async decodeBc1(data: Uint8Array, width: number, height: number) {
    await initialize({ wasmPath: "/wasm" });
    return decode_bc1(data, width, height);
  }
}
```

## Astro

```bash
npm install texture2ddecoder-wasm
npx texture2ddecoder-copy-wasm public/wasm
```

Initialize in a client-side `<script>`:

```astro
<div id="status">Loading...</div>

<script>
  import { initialize } from "texture2ddecoder-wasm";

  const status = document.getElementById("status")!;
  try {
    await initialize({ wasmPath: "/wasm" });
    status.textContent = "Ready to decode";
  } catch (error) {
    status.textContent = String(error);
  }
</script>
```

## Nuxt 3

```bash
npm install texture2ddecoder-wasm
npx texture2ddecoder-copy-wasm public/wasm
```

```typescript
// nuxt.config.ts
export default defineNuxtConfig({
  vite: {
    optimizeDeps: {
      exclude: ["texture2ddecoder-wasm"],
    },
  },

  nitro: {
    externals: {
      inline: ["texture2ddecoder-wasm"],
    },
  },
});
```

Import the package in `onMounted`, so that it never runs on the server:

```vue
<!-- pages/index.vue -->
<script setup lang="ts">
const ready = ref(false);

onMounted(async () => {
  const { initialize } = await import("texture2ddecoder-wasm");
  await initialize({ wasmPath: "/wasm" });
  ready.value = true;
});
</script>

<template>
  <div v-if="ready">Ready to decode</div>
  <div v-else>Loading...</div>
</template>
```

## Remix

```bash
npm install texture2ddecoder-wasm
npx texture2ddecoder-copy-wasm public/wasm
```

Use the [React component](#react-component) in a route: effects run in the browser only.

## Troubleshooting

Most problems come down to the WASM files not being served from the path you gave `initialize()`.

### Issue: "Browser environment requires wasmPath parameter"

A decode function ran in the browser before `initialize({ wasmPath })`, or `initialize()` got no
`wasmPath`. After `dispose()`, you have to call `initialize({ wasmPath })` again.

### Issue: "Failed to load WASM module from ..."

The message has the URL. Open it in the browser:

- **404, or your app's own page:** the files are not there. Copy them, and check the path. A browser
  console message that says `the server responded with a MIME type of "text/html"` means the same: the
  server sent its fallback page.
- **The script text:** the file is there. If it is on another domain, that server has to allow
  cross-origin requests (CORS).

### Issue: "Incorrect response MIME type. Expected 'application/wasm'"

This is a warning in the console: the decoder still works, but loads less efficiently. Configure the
server to send `.wasm` files as `application/wasm`:

```nginx
# nginx
location ~ \.wasm$ {
    types { application/wasm wasm; }
}
```

```apache
# Apache (.htaccess)
AddType application/wasm .wasm
```

Do not set `Content-Type` for every response, for example with Vite's `server.headers`: that breaks
the page itself.

### Issue: Content Security Policy (CSP) Errors

The loader compiles WebAssembly and creates functions from strings, so `script-src` needs
`'unsafe-eval'`. `'wasm-unsafe-eval'` alone is not enough:

```
Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-eval'
```

With the WASM files on a CDN, allow its origin in both `script-src` and `connect-src`.

If the page cannot allow this, decode in a Web Worker. A Worker loaded from a URL follows the policy
in the response for its own script, not the page's.

### Issue: "Can't resolve 'module'" or "Cannot find module 'http://.../texture2ddecoder.js'"

You have version 1.2.3 or earlier, which Next.js and webpack cannot bundle. Update the package.

### Issue: "Cannot use 'import.meta' outside a module"

Your Node.js is too old. You need 20.19+ or 22.12+.

### Issue: Works in development but not production

The files are missing from the production build. Look for `wasm/texture2ddecoder.wasm` in the output
folder, and check that your deployment includes it.

## Performance Tips

### Load it when needed

A dynamic import keeps the package out of the first page load, and the WASM files are fetched only
by `initialize()`:

```javascript
button.onclick = async () => {
  const { initialize, decode_bc1 } = await import("texture2ddecoder-wasm");
  await initialize({ wasmPath: "/wasm" });
  const pixels = await decode_bc1(data, width, height);
};
```

### Preload it when you know you need it

```html
<link rel="modulepreload" href="/wasm/texture2ddecoder.js" />
<link rel="preload" href="/wasm/texture2ddecoder.wasm" as="fetch" crossorigin />
```

### Decode in a Web Worker

A large texture blocks the thread that decodes it. `initialize({ wasmPath })` works the same in a
Worker.

### Cache the files

For a long cache lifetime, put the version in the folder name, so that an update gets a new URL:

```bash
npx texture2ddecoder-copy-wasm public/wasm-1.3.0
```

```javascript
await initialize({ wasmPath: "/wasm-1.3.0" });
```

### Release the memory

WASM memory never shrinks by itself. Call [`dispose()`](README.md#dispose-void) when you have
finished decoding.

## Contributing

Found a problem with these configurations, or want to add a new bundler? [Open an
issue](https://github.com/fatal10110/unity-asset-reader/issues) or submit a pull request.
