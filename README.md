# unity-asset-reader

[![unity-asset-reader on npm](https://img.shields.io/npm/v/unity-asset-reader?logo=npm&label=unity-asset-reader)](https://www.npmjs.com/package/unity-asset-reader)
[![unity-asset-reader-texture on npm](https://img.shields.io/npm/v/unity-asset-reader-texture?logo=npm&label=unity-asset-reader-texture)](https://www.npmjs.com/package/unity-asset-reader-texture)
[![unity-asset-reader-node on npm](https://img.shields.io/npm/v/unity-asset-reader-node?logo=npm&label=unity-asset-reader-node)](https://www.npmjs.com/package/unity-asset-reader-node)
[![unity-asset-reader-mesh on npm](https://img.shields.io/npm/v/unity-asset-reader-mesh?logo=npm&label=unity-asset-reader-mesh)](https://www.npmjs.com/package/unity-asset-reader-mesh)
[![unity-asset-reader-audio on npm](https://img.shields.io/npm/v/unity-asset-reader-audio?logo=npm&label=unity-asset-reader-audio)](https://www.npmjs.com/package/unity-asset-reader-audio)
[![unity-asset-reader-spine on npm](https://img.shields.io/npm/v/unity-asset-reader-spine?logo=npm&label=unity-asset-reader-spine)](https://www.npmjs.com/package/unity-asset-reader-spine)
[![unity-asset-reader-shader on npm](https://img.shields.io/npm/v/unity-asset-reader-shader?logo=npm&label=unity-asset-reader-shader)](https://www.npmjs.com/package/unity-asset-reader-shader)
[![unity-asset-reader-animation on npm](https://img.shields.io/npm/v/unity-asset-reader-animation?logo=npm&label=unity-asset-reader-animation)](https://www.npmjs.com/package/unity-asset-reader-animation)
[![unity-asset-reader-cli on npm](https://img.shields.io/npm/v/unity-asset-reader-cli?logo=npm&label=unity-asset-reader-cli)](https://www.npmjs.com/package/unity-asset-reader-cli)
[![texture2ddecoder-wasm on npm](https://img.shields.io/npm/v/texture2ddecoder-wasm?logo=npm&label=texture2ddecoder-wasm)](https://www.npmjs.com/package/texture2ddecoder-wasm)

Read Unity AssetBundles in JavaScript, in your browser or in Node.js. An AssetBundle is the file
format Unity games ship their assets in. This project lists the assets in a bundle, reads text and
script data, turns textures and sprites into RGBA pixels, and exports audio, meshes, shaders and
animated models.

**[Try the live demo](https://fatal10110.github.io/unity-asset-reader/)**: open a bundle, browse
its contents, and preview its textures and sprites.

- You do not need Unity, .NET or a native application installed.
- The parser is plain TypeScript. Only compressed textures need WebAssembly.
- It comes as small packages, so you install only what you use.
- To look inside a bundle without writing code, use the command line tool.

## Quick start

### Command line

```bash
npx unity-asset-reader-cli ls ui.bundle               # list the assets
npx unity-asset-reader-cli extract ui.bundle -o out/  # save them as PNG, WAV, OBJ, text, ...
```

The [CLI README](packages/cli/README.md) has every command.

### Node.js

Install the parser, the texture decoder and the file loader:

```bash
npm install unity-asset-reader unity-asset-reader-texture unity-asset-reader-node
```

This script saves every texture and sprite of a bundle as a PNG file. Save it as `extract.mjs`, and
run `node extract.mjs ui.bundle`:

```js
import { mkdirSync, writeFileSync } from "node:fs";
import { loadPath } from "unity-asset-reader-node";
import { encodePng, images } from "unity-asset-reader-texture";

const env = loadPath(process.argv[2]); // a file, or a folder with everything below it
mkdirSync("out", { recursive: true });

let count = 0;
for await (const { rgba, width, height, name } of images(env)) { // RGBA pixels, top row first
  const file = `out/${count++}-${name.replace(/[^\w.-]/g, "_")}.png`;
  writeFileSync(file, encodePng({ data: rgba, width, height }));
  console.log(file, width, height); // out/0-icon.png 256 256
}
```

Other assets work the same way. This prints the text files in the bundle:

```js
for (const asset of env.assets("TextAsset")) {
  console.log(asset.path, asset.data.text); // `path` is where it was in the Unity project
}
```

The [Quick Start](QUICK_START.md) has a longer script that saves every asset.

- **Bytes that are not on disk** (an upload, a download): skip `unity-asset-reader-node` and call
  `load(bytes)` from `unity-asset-reader`, with a `Uint8Array`, `Buffer` or `ArrayBuffer`. Or call
  `await open(url)` to fetch the file.
- **Smaller PNG files:** `encodePng()` does not compress. `await encodePngCompressed(...)` does.
- **Files you do not trust:** pass `maxDecompressedBytes` to limit what one file may unpack to, and
  `onError: "skip"` to go on past files that cannot be read. `load()`, `open()` and `loadPath()`
  take both.

### Browser

```bash
npm install unity-asset-reader unity-asset-reader-texture
```

This draws one image of a bundle on the page's `<canvas>`:

```js
import { open } from "unity-asset-reader";
import { decodeImage, initTexture, isImage } from "unity-asset-reader-texture";

// Tell the browser where the two WASM files of the texture decoder are: a CDN, as here,
// or your own static folder (`npx texture2ddecoder-copy-wasm public/wasm`).
await initTexture({ wasmPath: "https://cdn.jsdelivr.net/npm/texture2ddecoder-wasm@1/wasm" });

const env = await open("/ui.bundle"); // fetches it; a File from an <input> works too
const image = [...env.assets()].find(isImage); // the first texture or sprite
if (image) {
  const { rgba, width, height } = await decodeImage(image);
  const canvas = document.querySelector("canvas");
  canvas.width = width;
  canvas.height = height;
  const pixels = new ImageData(new Uint8ClampedArray(rgba), width, height);
  canvas.getContext("2d").putImageData(pixels, 0, 0);
}
```

To get one asset by its path in the Unity project, use `env.get("Assets/UI/Icon.png")`.

Parsing is synchronous, so a big bundle blocks the page while it loads. Run it in a Web Worker:
[`examples/cdn.html`](examples/cdn.html) does that with a small Worker you can copy, and the
[Bundler Guide](BUNDLER_GUIDE.md) has the Vite and Next.js setups.

## Choose your packages

| What you need | Packages |
|---|---|
| Read bundles and their assets | `unity-asset-reader` |
| Compare two builds: the assets added, removed or changed | `unity-asset-reader` |
| Decode textures and sprites | Add `unity-asset-reader-texture` |
| Load files or folders from disk | Add `unity-asset-reader-node` |
| Export meshes as OBJ or glTF | Add `unity-asset-reader-mesh` |
| Convert audio clips to WAV or Ogg | Add `unity-asset-reader-audio` |
| Export Spine skeletons (2D animation) with their atlases and page textures | Add `unity-asset-reader-spine` |
| Write shaders as readable text | Add `unity-asset-reader-shader` |
| Read animation curves, or export an animated scene as glTF | Add `unity-asset-reader-animation` |
| Change assets, such as texts and textures, and save the files | Add `unity-asset-reader-write` (not on npm yet) |
| Encode pictures as texture data | Add `unity-asset-reader-encode` (not on npm yet) |
| List, inspect, extract or compare bundles without writing code | `npx unity-asset-reader-cli` |
| Decode raw texture blocks without reading Unity files | `texture2ddecoder-wasm` |

The packages you add have `unity-asset-reader` as a peer dependency: install it next to them. The
texture package installs `texture2ddecoder-wasm` by itself, and the command line tool brings
everything it uses. Each package has its own version.

What each package does, and what it leaves out:

- **[Core](packages/core/README.md)** (`unity-asset-reader`): unpacks bundles, lists assets, reads
  their data and follows the pointers between them. `walk()` goes through the objects of a scene
  or prefab, and `diff(oldEnv, newEnv)` compares two builds.
  It does not decode textures or audio, export meshes, or read from disk.
- **[Textures](packages/texture/README.md)** (`unity-asset-reader-texture`): turns textures and
  sprites into RGBA pixels, any mip level (the smaller copies stored with a texture) included. It
  also decodes cubemaps, texture arrays and 3D textures, writes PNG files, and compares the pixels
  of a texture across two builds.
  It does not decode [a few formats](packages/texture/README.md#not-supported), such as
  `ARGBFloat`.
- **[Node.js](packages/node/README.md)** (`unity-asset-reader-node`): `loadPath()` loads a file or
  folder, joins split files, and finds the resource files that belong to a bundle.
  It does not run in browsers, and does not stream: each file is read whole.
- **[Meshes](packages/mesh/README.md)** (`unity-asset-reader-mesh`): `meshToObj()` writes a mesh as
  Wavefront OBJ, `meshToGltf()` as binary glTF 2.0 (`.glb`), with a base color texture if you pass
  one.
  It does not export bones or blend shapes; the animation package does.
- **[Audio](packages/audio/README.md)** (`unity-asset-reader-audio`): converts PCM and ADPCM clips
  to WAV, and Vorbis clips to Ogg if you supply their setup headers.
  It does not convert MPEG or the console codecs (ATRAC9, XMA, ...), or clips from before Unity 5.
- **[Spine](packages/spine/README.md)** (`unity-asset-reader-spine`): finds each Spine skeleton with
  its atlas texts and page textures.
  It does not parse the skeleton or atlas, and does not read bundles built without type trees.
- **[Shaders](packages/shader/README.md)** (`unity-asset-reader-shader`): writes a shader as the
  text AssetStudio exports, with OpenGL and Metal source and disassembled Vulkan programs, or lists
  its compiled programs as data.
  It does not convert Direct3D programs, and Unity cannot compile the text.
- **[Animation](packages/animation/README.md)** (`unity-asset-reader-animation`): `clipCurves()`
  decodes a clip into curves and keyframes. `sceneToGltf()` exports a hierarchy with its skinned
  meshes, blend shapes and clips as `.glb`; humanoid clips become bone rotations.
  It does not write `.anim` files, or export root motion and the body position of humanoid clips.
- **[Writing](packages/write/README.md)** (`unity-asset-reader-write`, not on npm yet):
  `edit()` changes assets of loaded files, such as the text of a `TextAsset` or the image of a
  `Texture2D`, and returns the changed files. Below it, `writeTypeTree()` turns the values
  `readTypeTree()` returned back into an object's bytes, `writeSerializedFile()` writes a
  SerializedFile back with the bytes of some objects replaced, and `writeBundle()` puts files into an
  uncompressed UnityFS bundle.
  It does not compress bundles, or add and remove objects.
- **[Texture encoding](packages/encode/README.md)** (`unity-asset-reader-encode`, not on npm yet):
  `encodeTexture()` turns RGBA pixels into the data of a texture, in ETC1, ETC2, BC1, BC3 (DXT1,
  DXT5), BC7, ASTC (LDR) or an uncompressed format.
  It does not make mip levels, or put the data into a bundle.
- **[Command line](packages/cli/README.md)** (`unity-asset-reader-cli`): `ls`, `info`, `extract`,
  `dump` and `diff` for one file or folder.
  It does not export what the packages above do not.
- **[Standalone decoder](packages/decoder/README.md)** (`texture2ddecoder-wasm`): decodes
  compressed texture blocks to **BGRA**.
  It does not read Unity files.

## Documentation

- [Quick Start](QUICK_START.md): extract a bundle in Node.js, draw a texture in a browser.
- [Bundler Guide](BUNDLER_GUIDE.md): Vite, Next.js, a CDN without a bundler, Node.js ESM and
  CommonJS, Workers.
- The package READMEs linked above: the API reference, common tasks, and what is supported.
- [`examples/`](examples/README.md): a page that reads a bundle in a Worker and draws its textures,
  with no build step.
- [Changelog](CHANGELOG.md): what changed in each package, and what to check when you upgrade.
- [Comparison](COMPARISON.md) with other JavaScript libraries that read Unity files.

## Supported formats and Unity versions

This is the short answer. The package READMEs have the full tables, with what each claim is tested
on: [containers, classes and Unity versions](packages/core/README.md#supported),
[texture formats, platforms and sprites](packages/texture/README.md#texture-formats).

Three terms used below:

- A **SerializedFile** is the file inside a bundle that holds the assets. Games also ship loose
  ones, outside any bundle (`.assets`, `level0`, ...).
- A **type tree** is a description of an asset's fields that Unity can store in the file. With it,
  any class can be read. Without it, only the classes listed below can.
- A **version-stripped** file does not say which Unity version wrote it (it was built with
  `AssetBundleStripUnityVersion`).

### What it reads

- **Containers:**
  - UnityFS, the current bundle format.
  - UnityWeb and UnityRaw, the bundles of the old web player.
  - `UnityWebData1.0`, a WebGL build's `.data` file.
  - Loose SerializedFiles (`.assets`, `level0`, `globalgamemanagers`).
  - `.resS` and `.resource` files, which hold pixels, audio and video next to a bundle or
    SerializedFile.
  - Gzip-wrapped files, through `open()` or `unity-asset-reader-node`.
  - Brotli-compressed files (a WebGL build's `.data.br`), through `unity-asset-reader-node`.
  - Split files (`.split0`, `.split1`, ...), through `unity-asset-reader-node`.
- **Bundle compression:** none, LZ4, LZ4HC, LZMA.
- **SerializedFile formats:** 2 to 23, little- and big-endian.
- **Classes:** any class, when the file has type trees. These also without:
  - images: `Texture2D`, `Cubemap`, `CubemapArray`, `Texture2DArray`, `Texture3D`, `Sprite`,
    `SpriteAtlas`;
  - media: `AudioClip`, `VideoClip`, `MovieTexture`, `Font`;
  - data: `TextAsset`, `AssetBundle`, `MonoScript`, and `MonoBehaviour` (its script's own fields
    need [a type tree you supply](packages/core/README.md#scripts-in-files-built-without-type-trees));
  - rendering: `Mesh`, `Material`, `Shader`, `MeshFilter`, `MeshRenderer`, `SkinnedMeshRenderer`;
  - animation: `AnimationClip`, `Animation`, `Animator`, `AnimatorController`,
    `AnimatorOverrideController`, `Avatar`;
  - scenes: `GameObject`, `Transform`, `RectTransform`.
- **Texture formats:**
  - uncompressed: 23 formats (`RGBA32`, `RGB565`, `RHalf`, `RGB9e5Float`, `YUY2`, `RGBA64`, ...);
  - BC1 to BC7 (`DXT1`, `DXT3` and `DXT5` are BC1 to BC3);
  - ETC1, ETC2 and EAC; PVRTC; ATC; ASTC, HDR included;
  - Crunch (`DXT1Crunched`, `DXT5Crunched`, `ETC_RGB4Crunched`, `ETC2_RGBA8Crunched`).
- **Sprites:** cut out of their texture or `SpriteAtlas`, with the packer's flips and rotations
  undone.
- **Audio:** FSB5 banks, the FMOD format Unity stores clips in, of PCM (8, 16, 32 bit), IMA ADPCM,
  FADPCM, GCADPCM or Vorbis sound.
- **Platforms:** textures of every build target except PS4 and PS5. Xbox 360 and Switch textures
  are converted from their console layout.
- **Runtimes:**
  - Node.js `^20.19.0 || >=22.12.0`, with `import` and `require`.
  - Browsers and Web Workers with ES2020, WebAssembly (for compressed textures) and
    `DecompressionStream` (for gzip).

### Unity versions

The class readers know the layouts of Unity 2019.1 to 6000.7. They read a newer version with the
newest layout they know. Many also read older versions, some back to Unity 3.4.

- **Tested on bundles the Unity editor built:** 2019.4, 2020.3, 2022.3, 6000.3, 6000.6 and 6000.7.
  Not every class and format is tested in each of the six; the
  [core README](packages/core/README.md#how-it-is-tested) lists which.
- **Tested on generated or hand-written data at most:** every other version, UnityFS format 6,
  UnityWeb, UnityRaw, `UnityWebData` and gzip.

With type trees, `asset.reader.readTypeTree()` reads any object, whatever Unity version wrote it.

**Version-stripped files:** `asset.data` throws `UnsupportedError` for most classes, because their
layout depends on the Unity version. If you know the editor that built the file, pass its version:
`load(bytes, { unityVersion: "2022.3.10f1" })`. The
[core README](packages/core/README.md#version-stripped-files) has the table per class.

### Not supported

Each of these throws `UnsupportedError`, naming what it found:

- **Compression:** LZHAM, zstd, and brotli (a WebGL build's `.br` files) outside
  `unity-asset-reader-node`.
- **Containers:** `UnityArchive`, zip archives, encrypted bundles (UnityCN and other game-specific
  encryption).
- **Texture formats:** `ARGBFloat`, `RGBFloat`, and the signed uncompressed formats.
- **Textures:**
  - those built for PS4 or PS5
    ([#130](https://github.com/fatal10110/unity-asset-reader/issues/130));
  - mip levels past the first of Switch and Xbox 360 textures, and those consoles' cubemaps,
    texture arrays and 3D textures;
  - Crunch cubemaps.
- **Sprites:** those whose separate alpha texture has another size than their texture, and a
  `Sprite` object that points at a Unity 6000.6 `SpriteAtlas` (the sprites the atlas holds itself
  are read).
- **Meshes:** submeshes of lines or points.
- **Audio:** Vorbis without its setup headers, MPEG, ATRAC9, XMA and other codecs, multichannel
  GCADPCM, and clips from before Unity 5.0, which are not FSB5 banks.
- **Shader text:** Direct3D programs and `Int` properties. AssetStudio needs Windows libraries for
  the first and fails on the second.

Not provided at all: decoding video, FBX export, JPEG encoding, and writing compressed bundles
(`unity-asset-reader-write` writes uncompressed ones).

## Development

```bash
git clone --recurse-submodules https://github.com/fatal10110/unity-asset-reader.git
cd unity-asset-reader
npm ci
npm run verify   # lint, build, test and the browser, types and no-C# checks
```

[CONTRIBUTING.md](CONTRIBUTING.md) has the setup and conventions. The design is in
[docs/unity-asset-reader-plan.md](docs/unity-asset-reader-plan.md), the rules for changes in
[docs/unity-asset-reader-rules.md](docs/unity-asset-reader-rules.md).

## Acknowledgements

This project stands on the work below. The reader packages are a derivative port, not a
clean-room rewrite:

- Every ported file starts with a line naming the file it came from.
- The copyright notices are kept in [`NOTICE`](NOTICE) and in each package's `NOTICE` or
  `LICENSE`.

| Project | License | What it is used for |
|---|---|---|
| [AssetStudio](https://github.com/Razviar/assetstudio), Razviar's fork of [Perfare's AssetStudio](https://github.com/Perfare/AssetStudio) (© Perfare, RazTools, Razviar) | MIT | The source of truth for behaviour. The bundle, SerializedFile and type tree readers, the class readers, the plain texture conversion, the Xbox 360 byte swap, sprite cropping and the tight-mesh mask, `loadPath()`'s file handling, the WAV header and the shader text are hand-ported from it. Also the oracle for the export goldens: `scripts/make-export-goldens.py` runs its exporters, outside the repo. |
| [UnityPy](https://github.com/K0lb3/UnityPy) (© K0lb3) | MIT | The oracle that generates the parsing goldens (`scripts/make-goldens.py`). Also ported where AssetStudio lacks something or disagrees: the UnityFS header version gates, the `[SerializeReference]` registry, the common-string table and the Switch texture deswizzle. |
| [AssetRipper TypeTreeDumps](https://github.com/AssetRipper/TypeTreeDumps) and [Tpk](https://github.com/AssetRipper/Tpk) (ds5678) | TypeTreeDumps: no license stated; Tpk: MIT | Indirectly: the type tree data in UnityPy's TPK table, which the common-string table and several class readers' version gates were taken from. |
| [AssetsTools.NET](https://github.com/nesrak1/AssetsTools.NET) (© nesrak1) | MIT | UnityPy's Switch deswizzle, ported into `unity-asset-reader-texture`, is based on its `SwitchSwizzle.cs`. |
| [ImageSharp.Drawing](https://github.com/SixLabors/ImageSharp.Drawing) (© Six Labors) | Apache-2.0 | The sprite tight-mesh triangle fill in `unity-asset-reader-texture` is a modified TypeScript translation of parts of v1.0.0-beta15, the version AssetStudio uses, so the masks match to the pixel. |
| [ImageSharp](https://github.com/SixLabors/ImageSharp) (© Six Labors) | Apache-2.0 | The sprite variant-atlas resize in `unity-asset-reader-texture` is a modified TypeScript translation of parts of v2.1.3, the version AssetStudio uses, so the resized sprites match to the byte. |
| [Fmod5Sharp](https://github.com/SamboyCoding/Fmod5Sharp) (© 2021 Sam Byass) | MIT | The FSB5 parser, the ADPCM decoders and the Vorbis to Ogg rebuild of `unity-asset-reader-audio` are hand-ported from it. |
| [python-fsb5](https://github.com/HearthSim/python-fsb5) (© 2016 Simon Pinfold) | MIT | Second reference for the FSB5 parser of `unity-asset-reader-audio`. |
| [CSspv](https://github.com/Anteru/csspv) (© 2017 Matthäus G. Chajdas) | BSD-2-Clause | The SPIR-V disassembler of `unity-asset-reader-shader` is hand-ported from it, as AssetStudio vendors it. |
| [smol-v](https://github.com/aras-p/smol-v) (© 2016-2018 Aras Pranckevicius) | MIT or public domain | The SMOL-V format Unity stores Vulkan programs in; the decoder of `unity-asset-reader-shader` is ported from AssetStudio's C# port of its decoder, and the decoder of its newer encoding (Unity 2020.3 and later) from smol-v's `source/smolv.cpp`. |
| [texture2ddecoder](https://github.com/K0lb3/texture2ddecoder) (© K0lb3) | MIT | The C++ block and Crunch decoders that `texture2ddecoder-wasm` compiles to WASM (a git submodule). |
| Codecs inside texture2ddecoder: [Perfare's AssetStudio](https://github.com/Perfare/AssetStudio/tree/master/Texture2DDecoderNative) (ATC, BCn), [mikunyan](https://github.com/Ishotihadus/mikunyan) (ASTC, ETC, PVRTC), [FP16](https://github.com/Maratyszcza/FP16), [BinomialLLC/crunch](https://github.com/BinomialLLC/crunch), [Unity-Technologies/crunch](https://github.com/Unity-Technologies/crunch) | MIT; MIT; MIT; public domain; zlib | The block decoders, half floats, and Crunch and Unity Crunch unpacking. |
| [etcpak](https://github.com/wolfpld/etcpak) (© 2013-2026 Bartosz Taudul) | BSD-3-Clause | The C++ ETC1, ETC2, BC1 and BC3 encoders that `unity-asset-reader-encode` compiles to WASM (a git submodule). |
| [bc7enc](https://github.com/wolfpld/etcpak/blob/7f15da4739cc5f8562311bdbb800436986d268ca/bc7enc.cpp) (© 2020-2021 Richard Geldreich, Jr.) | MIT or public domain | The C++ BC7 encoder in the same WASM: the copy that etcpak contains. |
| [astc-encoder](https://github.com/ARM-software/astc-encoder) (© 2011-2026 Arm Limited) | Apache-2.0 | The C++ ASTC encoder that `unity-asset-reader-encode` compiles to a second WASM (a git submodule). |
| [lzma1](https://github.com/xseman/lzma1) | MIT | Runtime dependency of `unity-asset-reader`: LZMA, synchronously and without WASM. |
| [Emscripten](https://github.com/emscripten-core/emscripten) | MIT or University of Illinois/NCSA | Compiles texture2ddecoder, etcpak and astc-encoder to WASM modules and generates their JavaScript loaders (the pinned `emscripten/emsdk:4.0.7` Docker image). |

Development only, not shipped:

- TypeScript (Apache-2.0), Rollup, esbuild and tsx (MIT) build and test the packages.
- Playwright (Apache-2.0) runs the browser smoke test.
- The test bundles are built with the Unity Editor from our own projects
  ([`fixtures/BUILDING.md`](fixtures/BUILDING.md)).

## License

MIT, with three packages that also include code under another license:

- **`unity-asset-reader-texture`** (`packages/texture`) is `MIT AND Apache-2.0`. Its tight-mesh
  fill and variant-atlas resize are derived from ImageSharp.Drawing and ImageSharp, and are under
  Apache-2.0 (see its `NOTICE` and `LICENSE-APACHE`).
- **`unity-asset-reader-shader`** (`packages/shader`) is `MIT AND BSD-2-Clause`. Its SPIR-V
  disassembler is ported from CSspv, and is under BSD-2-Clause (see its `NOTICE` and
  `LICENSE-BSD`).
- **`unity-asset-reader-encode`** (`packages/encode`) is
  `MIT AND BSD-3-Clause AND Apache-2.0`. Its two WASM files contain etcpak, which is under
  BSD-3-Clause, and astc-encoder, which is under Apache-2.0 (see its `NOTICE`, `LICENSE-ETCPAK` and
  `LICENSE-APACHE`).

The upstreams the repo derives from (AssetStudio, UnityPy and others) are listed in
[`NOTICE`](NOTICE). Each published package ships its own `NOTICE`, which is the authoritative one
for its tarball.
