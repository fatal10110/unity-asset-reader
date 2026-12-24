# Examples

Browser pages that use the reader packages together, and their tests. Nothing here is published
to npm.

- **[`cdn.html`](cdn.html)** is the smallest complete example: open the sample or your own
  bundle, list its objects, show an object's fields, draw a texture or sprite to a `<canvas>`. It
  needs no bundler and no install.
- **The GitHub Pages demo**, [`docs/index.html`](../docs/index.html), is a fuller page
  ([see it live](https://fatal10110.github.io/unity-asset-reader/)). Its test lives here too.

## Try it

`cdn.html` loads the published packages from jsDelivr (a CDN for npm packages), so nothing has to be
built. Serve it over HTTP with any static server (opening the file as `file://` does not work), for
example this repo's own:

```bash
npm ci
node examples/serve.mjs              # then open http://127.0.0.1:8080/examples/cdn.html
```

The links the server prints end in `?local`: they run the pages on this repo's own builds, which you
have to [build first](#run-it-on-this-repos-builds).

## Files

| File | What |
|---|---|
| [`cdn.html`](cdn.html) | Open the sample or your own bundle, list its objects, show their fields, draw an image to a `<canvas>`. No bundler, no install. |
| [`cdn-worker.js`](cdn-worker.js) | The Worker `cdn.html` runs the reader in, made to be copied: answers `load`, `list`, `get` and `decode` messages. |
| [`serve.mjs`](serve.mjs) | Static server with a local stand-in for jsDelivr, for trying the pages on this repo's builds. |
| [`tests/cdn.spec.mts`](tests/cdn.spec.mts) | The browser test of `cdn.html` and its Worker. |
| [`tests/demo.spec.mts`](tests/demo.spec.mts) | The browser test of the GitHub Pages demo. |
| [`tests/shared-memory.spec.mts`](tests/shared-memory.spec.mts) | The browser test of input in shared memory (`SharedArrayBuffer`), which browsers, unlike Node.js, do not decompress directly. |

## How `cdn.html` works

The page runs the reader in a module Worker. Parsing is synchronous, so on the main thread a big
bundle would freeze the page. The Worker imports the packages from jsDelivr, and sends the page
plain data: the object list, and RGBA pixels that go straight into `ImageData`. The page itself
imports nothing.

The page and the Worker talk in messages `{ id, type, ...args }`, each answered by
`{ id, ok: true, result }` or `{ id, ok: false, error }`:

| `type` | Arguments | `result` |
|---|---|---|
| `load` | `files`: `[{ name, data: ArrayBuffer }]` | `{ count }` |
| `list` | | `{ assets }`: `index`, `type`, `name`, `path`, `pathId`, `size` and `isImage` of each |
| `get` | `index`, or `path` (the path in the Unity project) | `{ type, name, data }`: the asset's fields |
| `decode` | `index` or `path` of a Texture2D or Sprite | `{ name, width, height, rgba }`, top row first |

- **Buffers are moved, not copied.** The page transfers the files' buffers to the Worker, and the
  Worker transfers the pixels back.
- **`get` copies each byte array first.** In `asset.data` it is a view into the unpacked bundle, and
  posting a view sends everything behind it.
- **No progress and no cancel here.** The
  [core README](../packages/core/README.md#run-it-in-a-worker) shows a Worker with both.
- **No import map.** Import maps do not apply inside Workers. So the Worker imports jsDelivr's
  `/+esm` builds, in which the packages' own imports (`lzma1`, `unity-asset-reader`,
  `texture2ddecoder-wasm`) are rewritten to CDN URLs.
- **No special headers.** Everything is single-threaded, so the page works from any static host.
- **One exact version per package**, in the constants at the top of `cdn-worker.js`. The `/+esm`
  build of the texture package imports one exact version of the other two. The Worker names those
  same versions, so that the parser is loaded once, and the WASM files fit the code that loads them.
  When you change one, check all three.

### Run it on this repo's builds

Open a page with `?local`, and it takes the packages from `serve.mjs` instead of jsDelivr. Build
them first:

```bash
npm ci
npm run build                        # dist/ of every package
npm run build:wasm                   # needs Docker, see CONTRIBUTING.md
node examples/serve.mjs              # then open http://127.0.0.1:8080/
```

`http://127.0.0.1:8080/` opens `cdn.html?local`; the demo is at `/docs/?local`.

`serve.mjs` listens on `127.0.0.1` only (set `PORT` for another port). It serves the local build of
a package for any version in the URL, and rewrites imports as jsDelivr does. It serves only this
folder, `docs/`, `fixtures/bundles/`, and the packages the pages load with their dependencies;
anything else is a 404.

## Smoke test

```bash
npx playwright install chromium      # once
npm run test:smoke
```

This runs the three browser tests in Chromium, on this repo's builds, so build them and the WASM
first, as above. In CI it is part of the `decoder` job.

### `cdn.html`

[`tests/cdn.spec.mts`](tests/cdn.spec.mts) checks that:

- The page works without special headers (COOP/COEP).
- It lists and draws an LZ4 bundle with an `RGBA32` texture, then an uncompressed bundle whose
  `DXT1` and Crunch textures need the WASM.
- The "Try a sample" button loads its bundle and draws an image.
- The Worker answers `list`, `get` and `decode` by index and by path. The byte arrays it posts have
  buffers of their own, and the file's buffer was moved to it, not copied.
- The pixels match the goldens in `fixtures/goldens.json`. Those hash Unity's rows, bottom first,
  while `decodeTexture2D` returns the top row first, so the test reverses the rows.
- The reader loads in the Worker only, never on the page, and `unity-asset-reader` loads once.

### The demo page

[`tests/demo.spec.mts`](tests/demo.spec.mts) opens the demo's samples and checks:

- the asset table and its filters;
- image previews, their metadata, resizing and "decode all images";
- a text asset, a script's fields (64-bit values exact), and raw audio, video and font bytes;
- the error message for a file that cannot be read;
- the layout on a phone screen;
- that the Worker loads one copy of `unity-asset-reader`.

Every expected value comes from `fixtures/goldens.json`.

### After a release

Run the same tests on the published packages on jsDelivr. This needs the network. Of the builds, only
the shared memory test needs one, `unity-asset-reader`'s, because it always reads the local copy.

```bash
CDN_LIVE=1 npm run test:smoke        # the pages without ?local
```

- If `unity-asset-reader` is loaded twice, `CORE_VERSION` in `cdn-worker.js` is not the version the
  texture package's `/+esm` build imports.
- The demo imports the `@2` versions and reads the exact ones from jsDelivr's headers, so a release
  within that major version needs no edit. Its samples come from jsDelivr's copy of `main`.
