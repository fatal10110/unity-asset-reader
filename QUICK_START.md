# Quick Start

Read a Unity AssetBundle (the file format Unity games ship their assets in) from JavaScript, in
Node.js or in a browser. You will unpack a bundle, dump every asset as JSON, and get its textures
and sprites as pixels.

To only look inside a bundle or save its assets as files, you need no code:
`npx unity-asset-reader-cli extract ui.bundle -o out/`
([command line tool](packages/cli/README.md)).

## 1. Pick the packages

This guide uses three packages:

| You want to | Install |
|---|---|
| Unpack bundles and read objects (text, script data, raw audio / video / font bytes) | `unity-asset-reader` |
| Also get textures and sprites as RGBA pixels | `unity-asset-reader-texture` |
| Load files and folders from disk in Node.js | `unity-asset-reader-node` |

```bash
npm install unity-asset-reader unity-asset-reader-texture unity-asset-reader-node
```

There are more for meshes, audio, Spine, shaders and animation: see
[Choose your packages](README.md#choose-your-packages).

## 2. Node.js: extract a bundle

Save this as `extract.mjs` and run `node extract.mjs path/to/bundle-or-folder`:

```js
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadPath } from "unity-asset-reader-node";
import { decodeImage, encodePng, isImage } from "unity-asset-reader-texture";

/** A path from a bundle as a relative path that cannot leave the folder it is joined to. */
function safePath(path) {
  return path
    .replaceAll("..", "_") // no way up
    .replace(/[\\:*?"<>|\x00-\x1f]/g, "_") // no drive letter or "\", nothing Windows refuses
    // A name Windows reserves for a device, such as CON or NUL.txt
    .replace(/(?<![^/])(con|prn|aux|nul|(com|lpt)[\d¹²³]|con(in|out)\$)(?= *([./]|$))/gi, "_$1");
}

/** Write `data` to `out/<path>`, creating folders. `path` separates folders with `/`. */
function save(path, data) {
  const file = join("out", safePath(path)); // names in a bundle must not leave out/
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}

/** JSON.stringify replacer: 64-bit integers are bigints, byte arrays are Uint8Arrays. */
const replacer = (_key, value) =>
  typeof value === "bigint" ? value.toString()
  : value instanceof Uint8Array ? `<${value.length} bytes>`
  : value;

// A bundle with its .resS / .resource files, or every file below a folder.
const env = loadPath(process.argv[2]);

// 1. Unpack: every file inside the bundles, byte for byte.
for (const { path, data } of env.files) save(`files/${path}`, data);

// 2. Every asset, as JSON.
for (const asset of env.assets()) {
  // A path id is unique within its file only, so each file gets a folder.
  const name = `${asset.file}/${asset.typeName}-${asset.pathId}`;
  console.log(name, asset.name, asset.path ?? ""); // CAB-…/Texture2D-1234 icon assets/ui/icon.png
  try {
    save(`objects/${name}.json`, JSON.stringify(asset.data, replacer, 2));
  } catch (error) {
    console.warn(`${name}: ${error.message}`); // e.g. a Camera in a bundle without type trees
  }

  // 3. Textures and sprites as PNG files.
  if (isImage(asset)) {
    const { rgba, width, height } = await decodeImage(asset); // RGBA, top row first
    if (width === 0 || height === 0) continue; // e.g. the texture of a dynamic font
    save(`images/${name}.png`, encodePng({ data: rgba, width, height }));
  }
}
console.log(`${env.files.length} files, ${env.objects.length} objects -> out/`);
```

What happens here:

- **Loading.** `loadPath()` reads the bundle and unpacks it. It also finds the `.resS` and
  `.resource` files Unity can write next to a file to hold its pixels and audio.
- **Files.** `env.files` holds every file inside the bundles. Their paths come from the bundle, and
  a crafted one can hold `../`, so `safePath()` keeps them inside `out/`.
- **Assets.** `env.assets()` yields every asset in those files. Each has a `type`, a `name`, a
  `pathId` (its number within its file) and often a `path`: where it was in the Unity project.
- **Asset data.** `asset.data` holds the asset's fields, read when you first use it.
  - Common classes have fields with TypeScript names and types (`width`, `format`, `text`). Check
    `asset.type` to get the right type: `if (asset.type === "TextAsset") asset.data.text`.
  - Any other class has `asset.type === "Other"`, and its name in `asset.typeName`, such as
    `"Camera"`. Its fields keep Unity's names (`m_Enabled`). Reading them needs a *type tree*, the
    description of the fields that Unity stores in the file unless the build turns it off.
- **Images.** `isImage(asset)` is true for a texture (`Texture2D`) or a sprite. `decodeImage()`
  gives its pixels, and cuts a sprite out of its texture or atlas. `imageInfo(asset)` gives the
  size, format and mip count without decoding.
- **64-bit integers**, such as path ids, are always `bigint`. `JSON.stringify` refuses those, so it
  needs the replacer.

One file that cannot be read, or one damaged texture, ends this script. Pass `{ onError: "skip" }`
to `loadPath()` to leave such files out, and put `decodeImage()` in a `try` too. For files you do
not trust, also
[limit what they may unpack to](packages/core/README.md#limit-what-a-file-may-unpack-to).

Without Node.js file access (a server that received an upload, say), call `load()` directly,
or `open()` to fetch the file first:

```js
import { load, open } from "unity-asset-reader";

const env = load(bytes); // bytes: Uint8Array or ArrayBuffer
const env2 = await open("https://cdn.example.com/a.bundle");
```

## 3. Browser

The parser is synchronous, so run it in a Web Worker. A big bundle then does not freeze the
page.

- **No bundler:** [`examples/cdn.html`](examples/cdn.html) is a complete page: pick a bundle, list
  its objects, draw a texture. It loads everything from jsDelivr.
- **Vite, Next.js:** see the [Bundler Guide](BUNDLER_GUIDE.md).

The core of it, in a module Worker:

```js
import { load } from "unity-asset-reader";
import { images } from "unity-asset-reader-texture";

// The folder with the texture decoder's WASM files. Copy them there with
// `npx texture2ddecoder-copy-wasm public/wasm`, or use a CDN.
const wasmPath = new URL("/wasm/", self.location.href).href;

self.onmessage = async ({ data: { file, bytes } }) => {
  const env = load({ name: file, data: bytes }); // bytes: the ArrayBuffer the page transferred
  // Every texture and sprite; one that fails to decode is left out.
  for await (const { name, rgba, width, height } of images(env, { wasmPath, onError: "skip" })) {
    self.postMessage({ name, width, height, rgba: rgba.buffer }, [rgba.buffer]);
  }
};
```

On the page, wrap the pixels in `new ImageData(new Uint8ClampedArray(rgba), width, height)` and
draw it onto a canvas with `putImageData()`.

## Next steps

- [`unity-asset-reader`](packages/core/README.md): common tasks, the API, the supported files and
  classes, and errors.
- [`unity-asset-reader-texture`](packages/texture/README.md): texture formats, sprites, WASM setup.
- [`unity-asset-reader-node`](packages/node/README.md): what `loadPath()` reads.
- [Bundler Guide](BUNDLER_GUIDE.md): Vite, Next.js, CDN, Node.js ESM and CommonJS.
