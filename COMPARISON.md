# Unity library comparison

How this project compares with other JavaScript libraries that read Unity files or decode
Unity textures. The tables show what each library documents, not what we tested.

**How to read the tables:**

- **✓** = documented as supported. **✗** = unsupported, or not mentioned in the sources below. So
  a ✗ does not prove that a feature is absent.
- **Our library** covers all the packages of this project together: `unity-asset-reader` with its
  `-texture`, `-node`, `-mesh`, `-audio`, `-spine`, `-shader`, `-animation` and `-cli` packages, and
  `texture2ddecoder-wasm`.
- **Studio CLI** includes the features of AssetStudioMod, the application it installs and runs.

**Checked on 2026-12-24**, against the latest npm version of each library: `@arkntools/unity-js` 5.3.0,
`unityfs-js` 0.2.9, `node-asset-studio-mod-js` 0.1.7, `node-asset-studio-mod` 1.0.5,
`@tootallnate/unity-asset` 0.1.1, `@cobbfan9/asset-studio-web` 3.4.2 and `texture2ddecoder.js` 1.1.0.

Three libraries say too little in their README for a fair table:

- **unity-asset** has no README, and **Studio Web**'s lists no features. For these two we also used
  the type declarations in their packages.
- **Studio CLI** installs AssetStudioMod 0.19.0. Where its documentation is silent, we checked the
  source of that version: UnityWeb, UnityRaw, `UnityWebData` and gzip input, external dependencies,
  and the texture formats.

## Libraries and sources

| Column | Library | Documentation |
|---|---|---|
| Our library | `unity-asset-reader` | [Core](packages/core/README.md), [textures](packages/texture/README.md), [Node.js](packages/node/README.md), [meshes](packages/mesh/README.md), [audio](packages/audio/README.md), [Spine](packages/spine/README.md), [shaders](packages/shader/README.md), [animation](packages/animation/README.md), [command line](packages/cli/README.md), [decoder](packages/decoder/README.md) |
| unity-js | `@arkntools/unity-js` | [npm README](https://www.npmjs.com/package/@arkntools/unity-js), [tools README](https://www.npmjs.com/package/@arkntools/unity-js-tools) |
| unityfs-js | `unityfs-js` | [npm README](https://www.npmjs.com/package/unityfs-js) |
| Studio JS | `node-asset-studio-mod-js` | [npm README](https://www.npmjs.com/package/node-asset-studio-mod-js) |
| Studio CLI | `node-asset-studio-mod` | [npm README](https://www.npmjs.com/package/node-asset-studio-mod), [AssetStudioMod 0.19.0](https://github.com/aelurum/AssetStudio/tree/v0.19.0) |
| unity-asset | `@tootallnate/unity-asset` | [Changelog](https://github.com/TooTallNate/switch-tools/blob/main/packages/unity-asset/CHANGELOG.md), and its type declarations |
| Studio Web | `@cobbfan9/asset-studio-web` | [npm README](https://www.npmjs.com/package/@cobbfan9/asset-studio-web), and its type declarations |
| decoder.js | `texture2ddecoder.js` | [npm README](https://www.npmjs.com/package/texture2ddecoder.js) |

Related packages without a column:

- `@cobbfan9/asset-studio-web` was published as `@lego-fan9/asset-studio-web` before.
- `@dnaroma/unity-parser` 0.1.0 reads UnityFS bundles (uncompressed or LZ4), SerializedFiles and type
  trees in browsers. It fetches only the byte ranges it needs, which ours does not do. It does not
  decode assets.
- `node-asset-studio-mod-bridge` 0.1.1 drives the same AssetStudioMod libraries as Studio CLI from a
  long-running .NET process.
- `@chargeuk/unity-asset-reader` 1.1.0 is a fork of our core.

## Runtime and requirements

| Feature | Our library | unity-js | unityfs-js | Studio JS | Studio CLI | unity-asset | Studio Web | decoder.js |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| Browser support | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ | ✓ | ✗ |
| Node.js support | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✓ | ✗ |
| Synchronous Unity parsing | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ | ✗ |
| Uses WebAssembly | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ | ✓ |
| Requires .NET | ✗ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ |
| Requires a browser Buffer polyfill | ✗ | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Command line tool | ✓ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ |

- Our library uses WebAssembly only to decode compressed textures, not to parse Unity files.
- Our command line tool is `unity-asset-reader-cli`, run with `npx`. Studio CLI's is
  AssetStudioMod's own, which `node-asset-studio-mod` wraps.
- unityfs-js needs three.js, which you pass in, to export `.glb` files.
- Studio Web parses synchronously through its `AssetsManagerRaw`. Its other two managers use a Worker.

## Containers and compression

| Format | Our library | unity-js | unityfs-js | Studio JS | Studio CLI | unity-asset | Studio Web | decoder.js |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| UnityFS | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✓ | ✗ |
| UnityWeb | ✓ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ |
| UnityRaw | ✓ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ |
| WebGL UnityWebData | ✓ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ |
| Loose SerializedFiles (.assets) | ✓ | ✗ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ |
| Resource sidecars (.resS / .resource) | ✓ | ✗ | ✓ | ✓ | ✓ | ✗ | ✓ | ✗ |
| LZ4 / LZ4HC bundles | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| LZMA bundles | ✓ | ✗ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Zstd / Oodle bundles | ✗ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ |
| Gzip-wrapped input | ✓ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ |
| SerializedFile format 23 (Unity 6000.6) | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |

- unity-js and Studio Web document that they read AssetBundles, without naming the format. We count
  that as UnityFS, the format since Unity 5.3.
- unity-asset reads the SerializedFiles inside a bundle, not the bundle itself.

## Asset features

| Feature | Our library | unity-js | unityfs-js | Studio JS | Studio CLI | unity-asset | Studio Web | decoder.js |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| Read objects through type trees | ✓ | ✗ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ |
| Hand-written readers for objects without type trees | ✓ | ✗ | ✗ | ✗ | ✓ | ✓ | ✗ | ✗ |
| Unity version override for version-stripped files | ✓ | ✗ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Load a loose file's external dependencies from disk | ✓ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ |
| Read TextAsset | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ |
| Read MonoBehaviour data through type trees | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ |
| Read MonoBehaviour data through the game's assemblies | ✗ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ |
| Decode Texture2D | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ |
| Decode mip levels past the first | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Decode Texture2DArray slices | ✓ | ✗ | ✗ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Decode Cubemap faces and Texture3D slices | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Extract Sprite images | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Merge separate sprite alpha textures | ✓ | ✓ | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ |
| Extract sprites of a variant (scaled) SpriteAtlas | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Extract sprites packed in a Unity 6000.6 SpriteAtlas | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Encode PNG images | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Decode audio to WAV / OGG / MP3 | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Export meshes or models | ✓ | ✗ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Export skinned models (bones and skin weights) | ✓ | ✗ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Read AnimationClip curves as data | ✓ | ✗ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ |
| Export models with their animation clips | ✓ | ✗ | ✗ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Export FBX | ✗ | ✗ | ✗ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Convert humanoid (muscle) clips to bone rotations | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Export Live2D | ✗ | ✗ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Export Spine | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Export shader inspection text | ✓ | ✗ | ✗ | ✓ | ✓ | ✗ | ✗ | ✗ |
| Edit assets and repack bundles | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Compare two builds (added, removed and changed assets) | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Decode raw compressed texture blocks | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ |

Notes on these rows:

- **Mip levels** are the smaller copies stored with a texture. Ours decodes them for a `Texture2D`
  (except on Switch and Xbox 360) and for every face or slice of a `Cubemap`, `Texture2DArray` or
  `Texture3D`. It does not read `CubemapArray`. Studio JS exports "the base mip of each layer" of a
  `Texture2DArray`, hence its ✗ for later mip levels.
- **Build comparison:** `diff(oldEnv, newEnv)` in our core lists the assets added, removed or
  changed between two builds, with the fields that differ. `diffTexture()` compares the pixels of a
  changed texture, and `unity-asset-reader-cli diff` prints the list.
- **Audio:** ours converts PCM and ADPCM clips to WAV, and Vorbis clips to Ogg if you supply the
  Vorbis setup headers, which do not come with the package. It converts no other codec. Studio JS
  documents more: MP3, VAG and HEVAG too, and Vorbis with setup headers it brings along.
- **Video and fonts:** ours returns the video and font files as stored. It does not decode video.
- **Meshes:** ours exports Wavefront OBJ, as AssetStudio writes it, and binary glTF 2.0 (`.glb`).
  It writes no FBX, which Studio JS and Studio CLI do.
- **Skinned and animated models:**
  - Ours exports a GameObject's hierarchy with its skinned meshes, blend shapes and clips as
    glTF 2.0. It also returns a clip's keyframes, paths and events as data. It writes no `.anim`
    files.
  - Ours converts humanoid clips to bone rotations, fingers included, but not their body position,
    root motion or IK goals. Studio JS lists humanoid conversion as unsupported, and AssetStudioMod
    does not document it.
  - Studio JS and Studio CLI export animated models as FBX.
    Studio CLI's ✓ for skinned models rests on AssetStudioMod's Animator FBX export and its bone
    options (`--fbx-bone-size`); its documentation does not say "skin weights".
  - unityfs-js exports a `SkinnedMeshRenderer` as `.glb`. Its README names no animation clips.
  - `@tootallnate/unity-asset` decodes clips (`decodeUnityAnimationClip`) and returns mesh data with
    skin weights (`extractUnityMesh`), but writes no files. The STL and 3MF export belongs to its
    nx-archive application.
- **MonoBehaviours without type trees:** Studio CLI reads their fields with the game's assemblies
  (`--assembly-folder`). Ours needs
  [a type tree you supply](packages/core/README.md#scripts-in-files-built-without-type-trees).
- **Spine:** exporting Spine means collecting each skeleton's data, atlas text and page textures.
  Ours needs files built with type trees (the field layouts Unity can store in a file).
- **Shaders:** ours writes the inspection text AssetStudio writes: OpenGL and Metal source, and
  disassembled Vulkan (SPIR-V) programs. It also reads two things AssetStudio's converter does not:
  the variant lists of builds from Unity 2021.3.10, 2022.1.13 and 2022.2 on, and the newer
  encoding of Vulkan programs from Unity 2020.3 on. It refuses Direct3D programs.
  - Studio JS documents the same variant lists and Vulkan encodings.
  - AssetStudioMod documents shaders for Unity before 2021 only.
- **Unity 6000.6:** AssetStudioMod 0.19.0, the version Studio CLI installs, documents Unity 1.7 to
  6000.2. The newer 0.20.0 documents support up to 7000.0. None of the others names 6000.6.
- **External dependencies** are the other files a loose SerializedFile points into. Our `loadPath()`
  finds them in the same folder, and AssetStudioMod in subfolders too. Resource sidecars have their
  own row under containers.
- **Version override:** documented in Studio JS's `COMPATIBILITY.md`, and in AssetStudioMod's CLI
  README (`--unity-version`).

## Texture formats

Formats each library documents that it decodes. Studio JS inherits those of unityfs-js.

- unity-js names only ETC2 among its formats, in the README of its tools package. That package builds
  on texture2ddecoder, which decodes more.
- unity-asset decodes uncompressed 8-bit formats only: `Alpha8`, `R8`, `RGB24`, `RGBA32`, `ARGB32` and
  `BGRA32`.
- Studio Web does not say which formats it decodes, so its column shows no ✓.
- AssetStudioMod recognizes `DXT3` but does not decode it.

| Format | Our library | unity-js | unityfs-js | Studio JS | Studio CLI | unity-asset | Studio Web | decoder.js |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| BC1 / DXT1 | ✓ | ✗ | ✓ | ✓ | ✓ | ✗ | ✗ | ✓ |
| BC2 / DXT3 | ✓ | ✗ | ✓ | ✓ | ✗ | ✗ | ✗ | ✓ |
| BC3 / DXT5 | ✓ | ✗ | ✓ | ✓ | ✓ | ✗ | ✗ | ✓ |
| BC4 / BC5 | ✓ | ✗ | ✗ | ✓ | ✓ | ✗ | ✗ | ✓ |
| BC6H | ✓ | ✗ | ✗ | ✓ | ✓ | ✗ | ✗ | ✓ |
| BC7 | ✓ | ✗ | ✓ | ✓ | ✓ | ✗ | ✗ | ✓ |
| ETC1 / ETC2 | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✓ |
| EAC | ✓ | ✗ | ✓ | ✓ | ✓ | ✗ | ✗ | ✓ |
| PVRTC | ✓ | ✗ | ✗ | ✓ | ✓ | ✗ | ✗ | ✓ |
| ASTC | ✓ | ✗ | ✗ | ✓ | ✓ | ✗ | ✗ | ✓ |
| ATC | ✓ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | ✓ |
| Crunch | ✓ | ✗ | ✓ | ✓ | ✓ | ✗ | ✗ | ✓ |
| 16-bit unsigned (R16, RG32, RGB48, RGBA64) | ✓ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ |

The [texture README](packages/texture/README.md) has our exact formats and platforms, and the
[core README](packages/core/README.md) the tested Unity versions.

## Licenses

Our packages and the other listed libraries declare MIT, with these exceptions:

- `@arkntools/unity-js`: AGPL-3.0.
- Studio Web: BSD-3-Clause.
- Our texture package: MIT AND Apache-2.0.
- Our shader package: MIT AND BSD-2-Clause.

See each package's license and notices for its included components.

This repository does not copy, import or test against `@arkntools/unity-js`. Its comparison
entries use only package metadata and documentation.
