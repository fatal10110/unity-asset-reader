# Changelog

This repo publishes its npm packages from `packages/`. Each package has its own section below,
newest version first. How to release is in [RELEASING.md](RELEASING.md).

Upgrading? Go to your package's section and read the versions between yours and the new one.
Entries marked **Behavior change** or **Type change** can affect code that already works; the
versioning policy below explains when they ship in a minor version.

## Versioning policy

- **Every package versions on its own.** `unity-asset-reader`, `unity-asset-reader-texture`,
  `unity-asset-reader-node`, `unity-asset-reader-mesh`, `unity-asset-reader-audio`,
  `unity-asset-reader-spine`, `unity-asset-reader-shader`, `unity-asset-reader-animation`,
  `unity-asset-reader-write`, `unity-asset-reader-encode`, `unity-asset-reader-cli` and
  `texture2ddecoder-wasm` each have their own version.
  - A package is published only when its version changes.
  - Changing the `version` in a package's `package.json` on `main` is the release.
- **Each package follows [semver](https://semver.org/).** For the reader packages, the public API
  is what the package's `dist/index.d.ts` exports, except what it marks `@internal` (core's README
  [lists those](packages/core/README.md#internal-exports)). Three maintainer decisions add exceptions
  that ship as a minor version:
  - **Type change** (core 1.1.0, #232): an exported type that narrows only for input earlier
    versions refused, such as a field made optional because a newly supported layout lacks it.
    Its entry has a **Type change** note.
  - **Behavior change** (core 1.2.0, #235, #237): registering a hand-written reader for a class
    that was read through its type tree (`type: "Other"`). Its entry has a **Behavior change**
    note listing what changes for that class: its `type`, the shape of its `data` and
    `obj.read()`, and every input that now throws.
  - **Behavior change** (core, texture, node and spine 2.1.0; #374, #392, #395, #396, #428, #489):
    damaged or crafted input now throws, or throws earlier, instead of giving wrong data; a new
    limit has an option that raises it; or a side effect of reading a value, or of changing a
    returned array, is gone.
- **Ranges between packages of this repo say what goes together.**
  - A feature package's `peerDependency` on `unity-asset-reader` is `^<major>` (for 1.x: `^1`)
    when any core of that major works with it. Otherwise it is `^<major>.<minor>.<patch>`,
    naming the oldest core it works with (for example `^1.2.0`).
  - A breaking core release moves the feature packages' peer range with it.
  - The texture package's `^` range on `texture2ddecoder-wasm` names the oldest decoder it works
    with.
  - A package is never published before a version its ranges need is on npm.
- **Changes that are not on npm yet** collect under a `### <next version> - Unreleased` heading
  in the package's section. The release replaces `Unreleased` with the publish date.

## unity-asset-reader

### 2.2.0 - Unreleased

- **Reads Unity 6000.7 bundles** (#558): UnityFS format 9 and SerializedFile format 26. Before, they
  failed with a misleading `CorruptError`.
  - `[SerializeReference]` data comes back as `references: { version: 3, RefIds }`, in the shape
    registry version 2 has.
  - `Shader`: `m_SpecializationConstantParams` and `m_SerializedDynamicBranchKeywordMask` are new.
    `m_VectorParams` and `m_MatrixParams` of a program are empty, as Unity dropped them.
  - A UnityFS format above 9 throws an `UnsupportedError`.
- **Crafted files whose objects share bytes no longer fill the memory** (#519). `asset.data`,
  `readTypeTree()` and `obj.readTypeTree()` throw a `CorruptError` for an object that would bring
  the values the objects of its file hold, read by their type trees, to more than 8 per byte of the
  file. Objects that share no bytes cannot reach that; Unity does not write objects that do.
- **Documentation: the paths in `env.files` come from the file** (#529). A crafted one can hold
  `../` and lead outside the folder you write to. The JSDoc and the README now say so, with an
  example that writes the files safely.
- **`ObjectInfo` has a new member, `byteStartPosition`** (#539): where the object table stores the
  object's `byteStart` and `byteSize`, for `unity-asset-reader-write`. `readSerializedFile()` sets it.
  Code that builds an `ObjectInfo` itself needs it too.
- **`sourceFileOf(env, object)`** (#542), an internal export for `unity-asset-reader-write`: the file an
  object is in, and where `load()` found it.
- **New reader for `CubemapArray`** (#357), Unity 2019.1 and later: `readCubemapArray`, and the
  friendly shape `CubemapArrayFields` (`toCubemapArrayFields`). `diff()` now compares its streamed
  data in builds without type trees. **Behavior change** for the class:
  - It was `"Other"` in `env.assets()`, with `asset.data` and `obj.read()` the type tree's result.
  - Now `asset.type` is `"CubemapArray"`, and `asset.data` its friendly shape.
  - `obj.read()` gives the type tree's fields as before, plus `imageData` (inline or read from the
    `.resS`) and `platform`; `m_StreamData.offset` is a `number`. It now also reads a file without
    type trees (it threw `UnsupportedError`).
  - It throws `UnsupportedError` for a Unity version before 2019.1 (use `readTypeTree()`) and for an
    editor file, `ResourceNotFoundError` when the `.resS` is not loaded, and `CorruptError` when the
    object has no image data at all.
- **The error for a brotli-compressed file says what to do** (#332): read it with
  `unity-asset-reader-node`, or decompress it first.

### 2.1.0 - 2026-12-24

Load only the files that can be read, limit what an untrusted file may unpack to, cancel a download,
and free the memory of assets you are done with. Loading is faster too.

#### Check before you upgrade

- **Behavior change: a string with an impossible length throws** (#395). A negative length, or one
  past the end of the data, is a `CorruptError`. It was read as `""`, and everything after it came
  from the wrong bytes. A length of 0 is still `""`. This affects
  `BinaryReader.readAlignedString()`, `readTypeTree()` and `obj.readTypeTree()`, and `asset.name`,
  `asset.data` and `obj.read()` of an object read through its type tree.
- **Behavior change: one input may unpack to 2147483647 bytes in total** (#374). That was the limit
  of each single bundle; it now covers all gzip layers and nested bundles of the input together. For
  a larger input, pass a higher `maxDecompressedBytes`.
- **Behavior change: `env.objects` is an array of its own** (#392). Reordering or emptying it no
  longer changes what `env.assets()` yields.
- **Behavior change: reading `asset.name` leaves `asset.reader.position` where it was** (#392). It
  used to move it to the end of the name.
- **`Asset` has a new member, `release()`** (#395). Code that builds an `Asset` itself, such as a
  test double, needs it too.
- **Some exports are now marked `@internal`** (#392): `crc32`, `formatSingle`,
  `formatSingleInvariant`, `GltfWriter` and the `Gltf*` types. They still work, but they exist for
  the feature packages and may change in a minor version. The README
  [lists them](packages/core/README.md#internal-exports).

#### New

- **Go on past files that cannot be read** (#383): `load()` and `open()` take `onError`. `"skip"`,
  or a function called with `{ where, error }`, leaves such a file out instead of failing the whole
  call. `env.errors` lists what was left out. The default is still `"throw"`.
  - An `AssetBundle` object that cannot be read is left out the same way (#433). `env.get()` and
    `asset.path` then work without the paths it lists.
  - `diff()` takes `onError` for assets it cannot compare (#381). Without it, the error now names
    the asset's file, class and path id.
  - `decodeMesh(reader, { onError })` reads a `Mesh` and can leave out a submesh it cannot decode
    (#399). `obj.read()` and `asset.data` still throw.
  - The types are `OnError`, `Failure` and `FailureWhere` (#399).
- **Limit what a file may unpack to** (#374): `load()` and `open()` take `maxDecompressedBytes`.
  Pass a low one for files you do not trust. An input over it throws an `UnsupportedError` with
  `kind` `"decompressed size"`. If you unpacked the input yourself, its `unpackedBytes` counts that
  too (#428).
- **Cancel and follow `open()`** (#400): `signal` takes an `AbortSignal`, and `onProgress` is called
  with the bytes fetched and the storage blocks unpacked. Parsing is synchronous, so an abort takes
  effect before it, not during it. A `fetch` of your own gets `{ signal }` as a second argument, and
  an error your `onProgress` throws ends the call.
- **Free the data of an asset** (#395): `asset.release()` drops the `data` the asset keeps. The next
  `asset.data` reads the object again.
- **Walk scenes and prefabs** (#403): `sceneRoots(env)` gives the root GameObjects, and
  `walk(env, root)` each GameObject below one, with its Transform, components and parent.
- **`isResourceFileName(name)`** (#383) tells whether a name marks a `.resS` or `.resource` file.
- **`ResourceNotFoundError` takes a `message`** as its third constructor argument (#449).
- **`GltfWriter` writes textures and materials** (#402), with `addTexture()` and `addMaterial()`
  (internal, for the feature packages).

#### Fixed

- **`open()`:**
  - An abort or a timeout rejects with its own `AbortError` or `TimeoutError` (#375). It could end
    in an unrelated `TypeError`.
  - A download that fails partway names its URL, as a failed `fetch` does (#405). Both are a
    `TypeError` with the original error as `cause`.
  - Input in shared memory (over a `SharedArrayBuffer`) works in browsers (#488). It is copied once.
- **`load()` and `open()`:**
  - A `.resS` or `.resource` file whose first bytes look like gzip or zip loads (#383). One named
    `.resS.gz` is still unwrapped by `open()`.
  - A `Uint8Array` from another realm, such as an iframe or a Node.js `vm` context, is accepted
    (#462).
- **`MonoBehaviour`:** in a player build, a script field named like an editor-only header field,
  such as `m_PrefabAsset`, stays in `asset.data.fields` (#382).
- **`diff()`:**
  - An unchanged asset with streamed data is no longer listed as modified when one build was loaded
    from a `Buffer` and the other from a plain `Uint8Array` (#487).
  - A field named like an `Object.prototype` member, such as `constructor`, is listed (#381).
- **TypeScript:** under `node16` and `nodenext` resolution, `import` gets ES module types and
  `require()` CommonJS types (#393). Both got CommonJS types before.
- **`GltfWriter.toGlb()` refuses more invalid files** with an `UnsupportedError` instead of writing
  them (#391, #421).

#### Damaged and crafted files

**Behavior change** for damaged and crafted files: these used to hang, exhaust the memory or give
wrong data, and now throw. Files that Unity writes are not affected.

- **`Mesh`** (#373): a `CorruptError` for an index past the vertices, bone weights that do not cover
  exactly the vertices, more than 32 vertex channels, a packed vector of more than 1,048,576 items
  of 0 bits, and submeshes that together read over 4,194,304 indices more than the index buffer
  holds.
- **Type trees** (#372, #486, #510): a `CorruptError` for values nested more than 256 deep, for
  strings that together take more than 8 times their string buffer, and for objects that hold far
  more values than their bytes or their file can account for.
- **Containers and files** (#486, #496): a `CorruptError` when files of one bundle or `UnityWebData`
  container overlap, and when the objects of one SerializedFile together take more than 8 times the
  file.
- **Compressed blocks** (#374): a `CorruptError` for an LZ4 block that declares more than 255 times
  its compressed size, and an `UnsupportedError` for an LZMA dictionary above 2147483647 bytes.

A crafted file can still take far more memory than its size (#519). The README says
[how to read files you do not trust](packages/core/README.md#limit-what-a-file-may-unpack-to).

#### Faster

- LZ4 blocks made of short matches decode 2 to 4 times as fast (#395).
- A bundle of one compressed block, the usual LZMA shape, needs less peak memory: its unpacked data
  is no longer copied (#395).
- `env.assets("Texture2D")`, `env.get()` and `asset.path` no longer build an `Asset` for every
  object (#395).
- Type trees, and the objects of files before Unity 5.5, take less time to read (#395).

### 2.0.0 - 2026-11-26

**Breaking:** `gunzip()` and `unzlib()` are async, and `load()` refuses a gzip-wrapped file;
`open()` unwraps it instead (#348).

- **New `crc32(bytes, start?, end?)` export** (#350): the CRC-32 of PNG, gzip and zip (reflected
  polynomial `0xEDB88320`) over `bytes[start..end)`, unsigned. The texture and animation packages
  use it instead of their own copies.
- **gzip and zlib through the platform's `DecompressionStream`** (#348, plan revision 2026-11-26a).
  `fflate` is no longer a dependency; `lzma1` is the only one left. The stream checks the CRC32,
  ISIZE and Adler-32 trailers itself, and a damaged or truncated stream rejects with a
  `CorruptError`, never partial output. Bytes after a gzip stream reject too; bytes after a zlib
  stream reject or are dropped, depending on the runtime.
  - `gunzip(bytes)` and `unzlib(bytes)` return a promise of the bytes.
  - `open()` unwraps a gzip-wrapped file, as often as it is wrapped, before calling `load()`. The
    file keeps its name, so a wrapped bundle's files carry their own names, as before.
  - `load()` throws an `UnsupportedError` (`found` `"gzip"`) for a gzip-wrapped input, naming
    `open()` and `gunzip()`. Migrate with `await open(bytes)`, or `load(await gunzip(bytes))`.
  - Browsers need `DecompressionStream` for gzip and zlib; every current one has it, as do
    Node.js 18+ and Deno.

- **`BundleFile.blocks`**: a UnityFS bundle's storage blocks (`compressedSize`,
  `uncompressedSize`, `flags`, exported type `StorageBlock`), `[]` for a legacy UnityWeb or
  UnityRaw bundle. `flags & 0x3f` is a data block's codec; the header's compression bits name only
  the blocks info's, which is LZ4HC in an LZMA or an uncompressed 2020.3 build too (#355).
- **Compare two builds.** `diff(oldEnv, newEnv)` lists the assets added, removed or modified
  between two loaded builds. It matches them by container path, then by path id within the same
  bundle name, so a changed CAB name still matches. It compares object bytes and the streamed
  `.resS` data, and for a modified asset gives the top-level type-tree fields that differ and the
  size delta (#342).
- **`resolveOrThrow` names the declared dependencies.** When a pointer leads into a
  SerializedFile that is not loaded, the `ResourceNotFoundError` message now ends with the
  dependencies the `AssetBundle` object of the pointing bundle declares (`m_Dependencies`, Unity
  5.0+), as `(this bundle declares dependencies: a, b)`. They are bundle names, not file names.
  No hint without an `AssetBundle`, with an empty list, or when it cannot be read (#330).
- **Read scripts of builds without type trees.** `load()` and `open()` take
  `typeTrees`: type trees for the `MonoBehaviour`s of files built without them, keyed by the
  MonoScript's `"<assembly>:<namespace>.<class>"` or by the script id. `asset.data.fields`,
  `obj.read()` and `obj.readTypeTree()` then read the script's fields. A tree that does not fit
  throws `CorruptError` naming the script; `[SerializeReference]` data throws
  `UnsupportedError`. New type `TypeTreeNodeData`, the plain-JSON node format (#339).
- **New readers for `Cubemap`, `Texture2DArray` and `Texture3D`** (#331), Unity 2019.1 and
  later: `readCubemap`, `readTexture2DArray`, `readTexture3D`, the friendly shapes
  `CubemapFields`, `Texture2DArrayFields`, `Texture3DFields` (`toCubemapFields`, ...), and
  `GraphicsFormat` with `textureFormatOfGraphicsFormat`, which maps the `m_Format` of an array or
  3D texture to the `TextureFormat` it decodes as (the values a fixture checks; any other is an
  `UnsupportedError`). `diff()` now compares their streamed data in builds without type trees.
  **Behavior change** for the three classes:
  - They were `"Other"` in `env.assets()`, with `asset.data` and `obj.read()` the type tree's
    result.
  - Now `asset.type` is `"Cubemap"`, `"Texture2DArray"` or `"Texture3D"`, and `asset.data` their
    friendly shape.
  - `obj.read()` gives the type tree's fields as before, plus `imageData` (inline or read from
    the `.resS`) and `platform`; `m_StreamData.offset` is a `number`. It now also reads a file
    without type trees (it threw `UnsupportedError`).
  - It throws `UnsupportedError` for a Unity version before 2019.1 (use `readTypeTree()`) and for
    an editor file, `ResourceNotFoundError` when the `.resS` is not loaded, and `CorruptError`
    when the object has no image data at all.

### 1.3.0 - 2026-11-09

- **New `Animation` reader.** `readAnimation` reads the legacy `Animation` component, Unity
  2019.1 to 6000.6 (#314). Its `asset.data` shape is `AnimationFields` (`toAnimationFields`).
  - AssetStudio reads `m_Animation` and `m_Animations` only.
  - The rest comes from Unity's own type trees: `m_WrapMode`, `m_PlayAutomatically`,
    `m_AnimatePhysics`, `m_CullingType` and, from 2023.1, `m_UpdateMode`.
- **New `RectTransform` reader.** `readRectTransform` reads `RectTransform`, Unity 2019.1 to
  6000.6 (#315). Its `asset.data` shape is `RectTransformFields` (`toRectTransformFields`).
  - AssetStudio reads only the `Transform` fields.
  - `m_AnchorMin`, `m_AnchorMax`, `m_AnchoredPosition`, `m_SizeDelta` and `m_Pivot` come from
    Unity's own type trees.

  **Behavior change** for `RectTransform`:
  - It was `"Other"` in `env.assets()`, with `asset.data` and `obj.read()` the type tree's
    result.
  - Now `asset.type` is `"RectTransform"` and `asset.data` its friendly shape.
  - `obj.read()` gives the same object as before for a file with type trees, and now also reads
    one without (it threw `UnsupportedError`).
  - It throws `UnsupportedError` for a Unity version before 2019.1 (use `readTypeTree()`) and for
    an editor file.
- **New `GltfWriter`**: a sync, dependency-free writer of binary glTF 2.0 files (`.glb`). It
  moved here from `unity-asset-reader-mesh` and was extended (#317). It knows nothing about
  Unity.
  - It writes accessors, meshes, and nodes with translation, rotation and scale.
  - It writes skins (joints, inverse bind matrices, `JOINTS_0` / `WEIGHTS_0`) and morph targets
    (`POSITION`, `NORMAL`, `TANGENT` deltas, default weights).
  - It writes animations with `LINEAR`, `STEP` and `CUBICSPLINE` samplers.
  - It checks the references and the spec's counting rules (`UnsupportedError`).
  - Types: `GltfAccessor`, `GltfAccessorType`, `GltfComponentArray`, `GltfMesh`,
    `GltfPrimitive`, `GltfNode`, `GltfSkin`, `GltfAnimation`, `GltfAnimationChannel`,
    `GltfAnimationSampler`.
- **GameObject names in bundles without type trees.** `asset.name` of a GameObject in a bundle
  built without type trees is now its `m_Name` (#308). It was `""`.
  - The name is read from the GameObject header (components, layer, name), as upstream reads it.
  - It stays `""` for a GameObject the GameObject reader refuses: before Unity 2019.1, an unknown
    version it cannot fit, an editor file.
- **`EntityId` values (Unity 6000.2 and later).** `readTypeTree()` reads a childless `EntityId`
  node by its `byteSize` (#307):
  - 4 bytes (6000.2 to 6000.4): an `Int32` (`number`).
  - 8 bytes (6000.5 on): a `UInt64` (`bigint`).
  - Any other size: refused with `UnsupportedError`, kind `"EntityId size"`.

  It read as `{}` of 0 bytes, as UnityPy reads it, so a non-empty `vector<EntityId>` failed the
  end-of-object check.
- **Animator controllers with `EntityId` values.** `readAnimatorController()` reads a
  controller's `m_EntityIdValues` the same way, instead of refusing a non-empty one (#307).
  - The `UnsupportedError` kind `"EntityId values"` is gone.
  - `m_EntityIdValues` / `entityIdValues` are typed `number[] | bigint[]`.
- **New `AnimationClip` reader.** `readAnimationClip`, hand-written, reads Unity 2019.1 to 6000.6
  (#302). Its `asset.data` shape is `AnimationClipFields` (`toAnimationClipFields`).
  - It returns the curves raw and decodes no curve: a legacy clip's curve arrays; a Mecanim
    clip's streamed words, dense samples and constants; its bindings and its events.
  - Beyond AssetStudio, it reads what Unity's own type trees add: `GenericBinding`'s
    `isSerializeReferenceCurve` (2022.2) and `metaData` (6000.5), and `StreamedClip`'s
    `curveCount` split into two `UInt16`s with `discreteCurveCount` (2022.3.19, 2023.2.8 and
    2023.3 on, not 2023.1).
  - New fixtures (`animation/`) for 2019.4, 2020.3, 6000.3 and 6000.6.
- **Submesh `baseVertex` applied.** `MeshData.indices` adds each submesh's `baseVertex` to its
  indices, so they point into `vertices` as Unity draws them (#257).
  - AssetStudio and UnityPy leave it out.
  - Every fixture mesh but the new `basevertex` one has a `baseVertex` of 0 and decodes as
    before.
  - An index the offset takes past the vertex count throws `CorruptError`.
- **New `formatSingle(value)` and `formatSingleInvariant(value)`.** They write a float32 as
  .NET 8's `float.ToString()` does, under en-US and invariant culture. They moved here from the
  mesh and shader packages, which both need them (#261).
- **`formatSingle` and `formatSingleInvariant` are about ten times faster** (#252).
  - Most floats are settled with doubles. Only the rare float on an end of its interval, or
    halfway between two decimals, takes the exact search.
  - The output is unchanged, checked against .NET 8 on 2.7 million floats.
- **New `resolveOrThrow(env, pptr, from, what, classId?)`.** It follows a pointer that must lead
  somewhere (#255). The texture and spine packages had a copy each. It returns the object,
  checked to be of class `classId` when given, or throws an error naming the field:
  - `ResourceNotFoundError` for a file that is not loaded.
  - `CorruptError` for a null or dangling pointer, or the wrong class.
- **Skinned meshes checked; no code change** (#285). `obj.read()` of a `Mesh` is checked against
  editor-built skinned meshes from 2019.4, 2020.3, 6000.3 and 6000.6, plain and compressed.
  - `skin` is checked against UnityPy's and AssetStudio's decoding, and `m_Shapes` (two blend
    shapes) against `readTypeTree()`.
  - For a compressed vertex whose fourth weight Unity leaves out, the reader agrees with
    AssetStudio, `(31 - sum) / 31`; UnityPy gets it wrong.
- **New readers for `Avatar`, `AnimatorController`, `Animator` and
  `AnimatorOverrideController`.** `readAvatar`, `readAnimatorController`, `readAnimator` and
  `readAnimatorOverrideController`, hand-written, read Unity 2019.1 to 6000.6 (#303). Their
  `asset.data` shapes include `AvatarFields`.
  - They read every field Unity writes, as `readTypeTree()` gives it.
  - Checked on editor-built bundles from 2019.4, 2020.3, 6000.3 and 6000.6, built with and
    without type trees, and at every layout change from 2019.1 through UnityPy's TPK type trees.
  - Past AssetStudio: the avatar's `m_HumanDescription`, the controller's behaviours and its
    6000.2 and 6000.4 fields, and the Animator's fields of 2023.1 with their patch-release
    backports (2020.3.43, 2021.3.16, 2022.1.24, 2022.2.9).
  - Curves and muscle values are returned raw, not decoded.
  - The structs the animation classes share (`HumanPose`, `ValueArrayConstant`, `OffsetPtr`,
    ...) are exported, with `readHumanPose` and `readValueArrayConstant`.

  **Behavior change** for these four classes:
  - They were `"Other"` in `env.assets()`, with `asset.data` and `obj.read()` the type tree's
    result.
  - Now `asset.type` is their class name and `asset.data` their friendly shape.
  - `obj.read()` gives the same object as before for a file with type trees, and now also reads
    one without (it threw `UnsupportedError`).
  - It throws `UnsupportedError` for a Unity version before 2019.1 (use `readTypeTree()`), and
    for a 6000.2+ controller with entity id parameter defaults, which no Unity version writes.
- **New readers for `GameObject`, `Transform`, `MeshFilter`, `MeshRenderer` and
  `SkinnedMeshRenderer`.** `readGameObject`, `readTransform`, `readMeshFilter`,
  `readMeshRenderer` and `readSkinnedMeshRenderer`, hand-written, read Unity 2019.1 to 6000.6
  (#305). Their `asset.data` shapes are `GameObjectFields`, `TransformFields`,
  `MeshFilterFields`, `MeshRendererFields`, `SkinnedMeshRendererFields` and the shared
  `RendererFields`.
  - They read every field Unity writes, as `readTypeTree()` gives it.
  - Checked on editor-built bundles from 2019.4, 2020.3, 6000.3 and 6000.6, built with and
    without type trees: new `scene/` fixtures (which also hold the clips and avatars #304
    needs) and the animator fixtures' GameObjects and Transforms.
  - Also checked at every layout change from 2019.1 through UnityPy's TPK type trees.
  - Past AssetStudio: a GameObject's `m_Tag` and `m_IsActive`; a renderer's `m_SortingLayer`,
    and its ray tracing, small mesh culling, mesh LOD and mask interaction fields (2023.2 to
    6000.3); a `MeshRenderer`'s `m_EnlightenVertexStream` (2020.1); a `SkinnedMeshRenderer`'s
    `m_RootBone`, `m_AABB` and `m_DirtyAABB`.

  **Behavior change** for these five classes:
  - They were `"Other"` in `env.assets()`, with `asset.data` and `obj.read()` the type tree's
    result.
  - Now `asset.type` is their class name and `asset.data` their friendly shape.
  - `obj.read()` gives the same object as before for a file with type trees, and now also reads
    one without (it threw `UnsupportedError`).
  - It throws `UnsupportedError` for a Unity version before 2019.1 (use `readTypeTree()`) and for
    an editor file.
  - `RectTransform` stayed `"Other"`, and `asset.name` of a `GameObject` in a bundle without type
    trees stayed `""`, in this change. Both are addressed in this release, by #315 and #308.

### 1.2.0 - 2026-10-29

- **New `Mesh` reader.** `readMesh`, hand-written, reads Unity 2019.1 to 6000.6 (#235), the
  supported floor (plan revision 2026-10-16).
  - Its fields equal `readTypeTree()` on the 12 fixture meshes. Through UnityPy's TPK type trees
    (`fixtures/tpk-trees.json`), they also equal it on hand-built meshes at every layout change
    from 2019.1.
  - Bundles built without type trees read their meshes too.
  - `obj.read()` also decodes the vertices and triangles as AssetStudio does (`MeshData`:
    `vertexCount`, `vertices`, `normals`, `tangents`, `colors`, `uv`, `skin`, `indices`). They
    come from `m_VertexData`, the `.resS` `m_StreamData` names, or `m_CompressedMesh`.

  **Behavior change** for `Mesh` (in 1.1.0 it was read through its type tree):
  - `asset.type` is `"Mesh"`, not `"Other"`, so `env.assets("Other")` no longer yields meshes.
  - `asset.data` is a `MeshFields` (camelCase names, plus the decoded vertices and triangles),
    not the type tree.
  - `obj.read()` gives `MeshData`: the type tree's fields, with `m_StreamData.offset` a `number`
    (the type tree gives a `bigint` from 2020.1), plus the decoded vertices and triangles.
  - `obj.read()` and `asset.data` now throw where 1.1.0 returned the type tree:
    - `UnsupportedError` for a mesh from Unity before 2019.1; a version-stripped file outside
      formats 18 to 21 (so every stripped file from Unity 2020.1 on); an editor file
      (`BuildTarget.NoTarget`); a submesh of lines or points; a vertex format Unity does not
      define; bone weights in an integer format; bone indices in a float one; or more than four
      bones per vertex.
    - `CorruptError` for a layout the reader does not know (bytes left over or missing, such as
      a pre-release build), and for vertex data, indices or packed vectors that run past their
      bytes.
    - `ResourceNotFoundError` for vertex data in a `.resS` that is not loaded, or read through a
      reader not built by `load()`.

  `obj.readTypeTree()` still reads every one of these, a mesh from before 2019.1 included.

- **New `Shader` reader.** `readShader`, hand-written, reads Unity 2019.1 to 6000.6 (#237):
  - the parsed ShaderLab (`m_ParsedForm`: properties, sub-shaders, passes, render state,
    keywords, each variant's parameters);
  - the compiled programs of every platform (`compressedBlob`, still LZ4-compressed).

  How it is checked:
  - Its fields equal `readTypeTree()` on the fixture shaders: 2019.4.41f2, 2020.3.30f1,
    6000.3.26f1 and 6000.6.4f1, built for DX11, GLES3 and Vulkan, and for Metal by 2020.3 and
    6000.3.
  - They also equal UnityPy's read of a synthetic object of every Shader layout of Unity's type
    trees from 2019.1 (`fixtures/shader-layouts.json`).
  - Bundles built without type trees read their shaders too.
  - Unity 2023.1 and later, Unity 6 included, have no `m_EditorDataHash` or `m_Platforms` in a
    pass (#52).

  **Behavior change** for `Shader` (in 1.1.0 it was read through its type tree):
  - `asset.type` is `"Shader"`, not `"Other"`, so `env.assets("Other")` no longer yields shaders.
  - `asset.name` is the parsed form's name (`m_ParsedForm.m_Name`, `"UAR/ShaderFixture"`), not
    the empty `m_Name` (#244). This is AssetStudio's `Shader.Name` formula; AssetStudio `c37af7d`
    applies it only before Unity 6000, whose shaders it does not parse. It reads the whole
    shader. A shader the reader refuses or cannot fit keeps its `m_Name`, usually `""`.
  - `asset.data` is a `ShaderFields` (camelCase names at every level), not the type tree.
  - `obj.read()` gives `Shader`: the type tree's fields, keys and values as `readTypeTree()` gives
    them.
  - `obj.read()` and `asset.data` now throw where 1.1.0 returned the type tree:
    - `UnsupportedError` for a shader from Unity before 2019.1, the supported floor (plan
      revision 2026-10-16, §4 M2); a version-stripped file outside format 21 (so every stripped
      file from Unity 2020.1 on); and an editor file (`BuildTarget.NoTarget`).
    - `CorruptError` for a layout the reader does not know (bytes left over or missing, such as
      a pre-release build or a 6000.7 alpha).

  `obj.readTypeTree()` still reads every one of these, a shader from before 2019.1 included.

### 1.1.0 - 2026-10-16

- **Unity 6000.6 sprite atlases.** `readSpriteAtlas` reads Unity 6000.6's layout instead of
  refusing it (#155).
  - The layout has no `m_PackedSprites` or `m_PackedSpriteNamesToIndex`.
  - Every `m_RenderDataMap` entry holds its sprite as `*spriteInstanceData`
    (`SpriteInstanceData`; `spriteInstanceData` in `SpriteAtlasFields`).
  - Tested with `readSprite` on four Unity 6000.6.4f1 fixtures against UnityPy 1.25.4.

  **Type change (breaks type-checked code that reads these fields unchecked):**
  - `SpriteAtlas.m_PackedSprites` / `m_PackedSpriteNamesToIndex` and
    `SpriteAtlasFields.packedSprites` / `packedSpriteNamesToIndex` are optional (absent from
    6000.6).
  - `SpriteAtlasFields.renderDataMap` entries are `SpriteAtlasDataFields`.
  - Released as a minor: the data read from atlases before 6000.6 is unchanged, and 6000.6
    atlases were refused.

- **SerializedFile format 23.** Reads format 23 metadata and generic type-tree dumps, tested
  against five Unity 6000.6.4f1 fixtures (#223).
  - Validates the bounded `mhtt` type-tree blobs.
  - Keeps support for zero-length and disabled trees.
  - Format 24 remains unsupported.

- **Repository rename.** Repository metadata and documentation links point to the renamed GitHub
  repository, `fatal10110/unity-asset-reader` (#199).

- **New `unityVersion` option.** `load()` and `open()` accept a `unityVersion` fallback for
  version-stripped files and files below SerializedFile format 7 (#105).
  - Recorded versions and usable enclosing-bundle revisions take precedence.
  - Without the option, unknown versions stay `[0, 0, 0, 0]`.

### 1.0.1 - 2026-09-28

- **Needs Node.js 20.19.0+ or 22.12.0+.** `engines` is `^20.19.0 || >=22.12.0`, was `>=18.0.0`
  (#172).
  - `require("unity-asset-reader")` needs a Node.js that can `require()` an ES module, because
    the LZMA decoder `lzma1` is published as ES modules only.
  - Node.js 18 is end-of-life.
  - CI tests on 20.19.0 and 22.12.0.

### 1.0.0 - 2026-09-28

First release. The core: isomorphic (the same code runs in browsers and Node.js), synchronous, no
WASM.

- **Containers:** UnityFS bundles (LZ4/LZ4HC, LZMA, uncompressed blocks), legacy
  UnityWeb/UnityRaw, `UnityWebData` files, gzip-wrapped inputs, loose SerializedFiles, and
  `.resS`/`.resource` sidecars.
  - `detectFileType()` and `detectContainer()` tell them apart.
  - Brotli, zip and UnityArchive are detected and refused with `UnsupportedError`.
- **`load()`** returns an `Env` over every file given. It takes one input or an array, each as
  bytes or `{ name, data }`.
  - `env.files` lists every unpacked file.
  - `env.objects` lists every object as an `ObjectReader`.
  - `env.resolve()` follows a PPtr across files.
  - `env.readResource()` reads a `.resS`/`.resource` range.
- **High-level API:**
  - `open()` fetches URLs or reads `Blob`/`File`/`Response` input, then calls `load()`.
  - `env.assets(...types)` yields every object as an `Asset`: plain data with a `type` that
    narrows its lazily read `data`, plus its `name` and container `path`.
  - `env.get(path)` finds an asset by container path (#183).
- **Friendly field names:** `asset.data` has TypeScript-style field names for every class with a
  hardcoded reader (#184).
  - camelCase without Unity's `m_` (`Texture2DFields.format`, `.width`, `.mipCount`), with
    `TextAsset`'s `text` and `bytes`, and `MonoBehaviour`'s `script` and `fields`.
  - Each field's JSDoc names its Unity field.
  - `obj.read()` keeps Unity's names; `toXFields()` maps its result.
- **SerializedFile parsing:** header, metadata, type trees and object table. Fixtures cover Unity
  2019.4, 2020.3 and 6000.3 builds. `readTypeTree()` turns any object with a type tree into a
  plain JS object.
- **Hardcoded readers for typetree-stripped files:** `Object`, `EditorExtension`, `NamedObject`,
  `AssetBundle` (container map), `TextAsset` (with `textAssetString()` for its text),
  `MonoScript`, `MonoBehaviour` (header), `Material`, `Texture`, `Texture2D` (+ `StreamingInfo`),
  `Sprite`, `SpriteAtlas`, `AudioClip`, `Font`, `VideoClip` and `MovieTexture` (metadata and raw
  bytes out).
- **Low-level building blocks:**
  - `readBundle()`, `readWebFile()` and `readSerializedFile()` for one container or file.
  - `ObjectReader` and `BinaryReader`.
  - The codecs: `decompressLz4()`, `lzmaDecompress()`, `gunzip()`, `unzlib()`.
  - The value tables `ClassID` (with `classIdName()`), `TextureFormat`, `BuildTarget`,
    `SerializedFileFormatVersion`, `NodeFlags` and `SpritePackingRotation`.
- **Types and errors:** 64-bit fields and path IDs are `bigint`. Unsupported input throws
  `UnsupportedError`, damaged input `CorruptError`, a missing sidecar `ResourceNotFoundError`.

## unity-asset-reader-texture

### 2.2.0 - Unreleased

Needs `unity-asset-reader` 2.2.0 or later.

- **New `decodeCubemapArray`** (#357): the six faces of every cube of a `CubemapArray`, at the mip
  level `options.mip` names (default 0), as one flat `RgbaImage[]`: face `f` of cube `c` is
  `images[c * 6 + f]`. It takes the formats `decodeTexture2DArray` takes. Checked against the Unity
  editor's pixels of every level and face: equal, except `ASTC_4x4`, which is within 1 of them, as
  for a cubemap.

### 2.1.0 - 2026-12-24

More formats and Crunch mip levels decode, and plain formats no longer need the WASM decoder.

Needs `unity-asset-reader` 2.1.0 and `texture2ddecoder-wasm` 1.3.0 or later.

#### New

- **`DXT3` (BC2) and `BGR24` textures decode** (#333), every mip level included. `DXT3` is still
  refused in an Xbox 360 or a swizzled Switch texture.
- **Every mip level of a Crunch texture decodes** (#347), not only the first.
- **Plain formats (RGBA32, RGB565, RHalf, ...) decode without the WASM decoder** (#389). Only
  block-compressed and Crunch formats need `initTexture()`. `decodeImage` and `images` load the WASM
  at the first texture that needs it.
- **`disposeTexture()` releases the WASM decoder and its memory** (#475). `decodeImage` and `images`
  load it again by themselves; the other functions need `initTexture()` again.
- **`images(env, { onError })` takes a function** (#427), called with `{ where, error }` for each
  image left out. The default is still `"throw"`.

#### Fixed

- **Dark pixels of `BC6H` textures no longer turn white** (#490). AssetStudio has the same defect,
  so the output differs from its.
- **Very small PVRTC textures decode to the right pixels** (#441): those below 16x8 pixels at 2 bpp
  or 8x8 at 4 bpp. The pixels match Imagination's own decoder, and differ from AssetStudio's.
- **Behavior change: a Crunch file whose size or format does not match its texture throws a
  `CorruptError`** (#489). It decoded to a scrambled image.
- **Damaged Crunch data throws a `CorruptError`** (#480). It could make later textures decode
  wrongly.
- **`decodeImage` and `images` with the right `wasmPath` work** when another call is loading the
  decoder from a wrong one (#475).
- **`decodeCubemap` finds the mip levels of a Cubemap from before Unity 5.2** (#389).
- **Behavior change: crafted files throw a `CorruptError`** instead of running out of memory (#376,
  #409):
  - an array or Cubemap with more slices than its data holds, or with empty ones (one of 0 x 0
    pixels used to decode to empty images);
  - a tight sprite mesh with more vertices or indices than its data holds;
  - a sprite whose `downscaleMultiplier` makes it larger than 128 times its texture's pixels, or
    gives it a side over both 16384 pixels and the texture's.
- **TypeScript:** under `node16` and `nodenext` resolution, `import` gets ES module types and
  `require()` CommonJS types (#393). Both got CommonJS types before.

#### Faster

- **`images()` decodes an atlas once for the sprites that share it** (#389). It keeps the textures
  it used last, up to 128 MiB of pixels, until the iteration ends. With `decodedTextures` it keeps
  none itself, as before.
- **`images()` lets other work run every 8 ms** (#389), instead of waiting for a timer before every
  image.

### 2.0.0 - 2026-11-26

- **Breaking: peer** `unity-asset-reader@^2`: this version uses core's `crc32`, `diff()` entries
  and the Cubemap, Texture2DArray and Texture3D readers, all new in core 2.0.0. Core 2.0.0 is a
  breaking release, so the packages move with it (versioning policy); for core 1.x, stay on 1.x
  of this package.
- **New `encodePngCompressed(image)`** (#337, plan revision 2026-11-26b): an async PNG encoder
  that filters each row (None, Sub or Up) and deflates it with the platform's
  `CompressionStream("deflate")`, for a much smaller file of the same pixels as `encodePng`.
  `encodePng` is unchanged: sync, uncompressed. `CompressionStream` is in Chrome 80+,
  Firefox 113+, Safari 16.4+, Workers, Deno and Node.js 18+.
- **`decodeTexture2D` takes a Texture2D built by hand** (#335), such as raw texture data from
  outside a bundle. Only `m_Width`, `m_Height`, `m_TextureFormat` and `imageData` are required;
  before, TypeScript asked for every Texture2D field, so such input needed a cast.
  `decodeTexture2D(obj.read())` compiles as before.
- Internal: PNG chunk CRCs use core's `crc32` instead of a copy of it (#350).
- **New `crunch` option for `decodeTexture2D`** (#335): `"unity"` or `"original"` names the
  Crunch variant of DXT1 and DXT5 Crunch data, and wins over the Unity 2017.3 fields that decide
  it otherwise. `"original"` on an ETC Crunch format is an `UnsupportedError`. New exported type
  `DecodeTexture2DOptions`.
- **New `mip` option for `decodeTexture2D`** (#331): decodes mip level `n`, not only the first,
  for every plain and block format; checked against the Unity editor's pixels of every level. A
  level past the mip count is a `RangeError`; past level 0, Crunch, Switch and Xbox 360 textures
  are an `UnsupportedError`.
- **New `decodeCubemap`, `decodeTexture2DArray` and `decodeTexture3D`** (#331): the six faces of
  a cubemap, the slices of a texture array or the depth slices of a 3D texture, at the mip level
  `options.mip` names (default 0), as `RgbaImage[]`. Checked against the Unity editor's pixels of
  every level, face and slice. Crunch cubemaps, console builds of the three classes and a
  `GraphicsFormat` no fixture checks are an `UnsupportedError`. New exported type
  `DecodeLayersOptions`.
- **New `diffTexture`** (#352): compares a modified Texture2D of core's `diff()`, or its two
  sides, pixel by pixel after decoding: the changed pixels, their share and an RGBA image marking
  them. A width or height change is reported with both sizes, without a comparison. New exported
  types `TextureDiff`, `TexturePixelDiff` and `TextureSizeChange`.

### 1.3.0 - 2026-11-09

- **Peer:** `unity-asset-reader@^1.3.0`, the first core with `resolveOrThrow`.
- **New `preferMasterAtlas` option for `decodeSprite`** (#294). It cuts a sprite of a variant
  `SpriteAtlas` from its master atlas: the loaded atlas AssetStudio's loader moves it to. The
  result then equals AssetStudio's `ExportSprite` PNG.
  - Off by default: without it the sprite is cut from its own variant atlas, as before.
  - `decodeImage` and `imageInfo` do not take it.

- **Sprites use core's `resolveOrThrow`** to follow their texture and atlas pointers (#255). The
  errors and their messages are unchanged. Needs `unity-asset-reader` 1.3.0.
- **Tests only, no code change:** every 2019.4 and 6000.3 fixture Sprite is compared with
  AssetStudio's executed `ExportSprite` PNG (#275).
  - Two kinds are compared through `cutSprite`, with the difference recorded as a verdict next
    to the golden: split-alpha sprites (whose alpha texture `decodeSprite` merges and
    AssetStudio ignores) and variant-atlas sprites (which AssetStudio moves to their master
    atlas).
- **Tests only, no code change:** `EAC_R_SIGNED` and `EAC_RG_SIGNED` are decoded from
  editor-built fixtures (2019.4, 2020.3, 6000.3, 6000.6) and compared with UnityPy's RGBA and
  AssetStudio's `ExportTexture2D` PNG (#288). An editor script made the fixtures from etc2comp's
  blocks.

### 1.2.0 - 2026-10-29

- **New `encodePng(image)`** (#233, #234). It turns an `RgbaImage` into a PNG file, 8-bit RGBA,
  filter type 0.
  - The input is RGBA8, top row first, as `decodeTexture2D` and `decodeSprite` return it. Pass a
    `decodeImage` result as `{ data: rgba, width, height }`.
  - Sync, browser-safe and without a dependency. The zlib stream holds stored (uncompressed)
    deflate blocks, so the file is about as large as the pixels.
  - A 0x0 image, such as a dynamic font's "Font Texture", has no PNG and is refused with
    `RangeError`, as is data that is not `width * height * 4` bytes.
  - Tested on every fixture Texture2D AssetStudio exports (88): the PNG's pixels equal
    AssetStudio c37af7d's PNG export's.

### 1.1.0 - 2026-10-16

- **Sprites packed in a Unity 6000.6 `SpriteAtlas`.** The package decodes the sprites a 6000.6
  atlas holds itself (`SpriteAtlasFields.renderDataMap[i][1].spriteInstanceData`). 6000.6
  bundles have no `Sprite` objects for them (#229).
  - New `packedSprites(atlas)` lists them as `PackedSprite`s (`[]` before 6000.6).
  - `imageInfo`, `decodeImage` and `decodeSprite` take one where they take a Sprite, and
    `images` yields them at their atlas' place.
  - They are cut from the atlas entry (flip, split alpha and variant resize as for any atlas
    entry), with `tightMesh` masked by the instance data's mesh.
  - A mesh whose indices are not 16-bit is refused with `UnsupportedError` (kind
    `"sprite index format"`).
  - Tested on four Unity 6000.6.4f1 fixtures against UnityPy 1.25.4's crop, the fixtures'
    position-encoding pixels, and AssetStudio's masks of the same sprites built by 6000.3.
  - No 6000.6 fixture has an alpha texture: split alpha takes the same path as any atlas entry
    and is tested on a patched entry only.
  - A `Sprite` object that points at a 6000.6 atlas, which no fixture has, is still refused with
    `UnsupportedError` (kind `"Unity version"`) (#155, #229).
- **Split-alpha sprites.** `decodeSprite`, `decodeImage` and `images` decode a sprite with an
  alpha texture (Android ETC1 split alpha); such sprites were refused (#152).
  - The alpha texture's red channel becomes the sprite's alpha, as UnityPy does.
  - An alpha texture of another size than its texture is refused with `UnsupportedError` (kind
    `"sprite alpha texture size"`).
  - Tested on a 2019.4.41f2 Android fixture.
- **`R8`, `RG16`, `RG32`, `RGB48` and `RGBA64` decode to RGBA**, with AssetStudio's rounded
  16-bit channel conversion. Tested on the existing 2019.4 and 6000.6 fixtures (#108).
- **New caller-owned `decodedTextures` map** for `decodeSprite`, `decodeImage` and `images`, so
  sequential sprite decodes reuse their atlas pixels. The demo retains textures for its "Decode
  all images" batch only (#154).
- **Variant `SpriteAtlas` sprites.** `decodeSprite` decodes sprites of a variant SpriteAtlas
  (`downscaleMultiplier` other than 1) instead of refusing them with
  `UnsupportedError("sprite downscale")` (#153).
  - As AssetStudio does, the texture (with its alpha texture merged in) is resized by the
    multiplier with ImageSharp 2.1.3's bicubic resampling before the sprite is cut.
  - This matches AssetStudio's image to the byte on the 2019.4 half-scale fixture.
  - `imageInfo` reports such a sprite's resized size.
  - A `decodedTextures` map keeps the texture as decoded.
- **Repository rename.** Repository metadata and documentation links point to the renamed GitHub
  repository, `fatal10110/unity-asset-reader` (#199).

### 1.0.1 - 2026-09-28

- **Needs Node.js 20.19.0+ or 22.12.0+.** `engines` is `^20.19.0 || >=22.12.0`, was `>=18.0.0`
  (#172).
  - In Node.js, `initTexture()` loads `texture2ddecoder-wasm`'s ES-module glue code, which
    Node.js below 20.19 refuses (`Cannot use 'import.meta' outside a module`).
  - `require()` needs the same Node.js as `unity-asset-reader`.
  - CI tests on 20.19.0 and 22.12.0.

### 1.0.0 - 2026-09-28

First release. Peer: `unity-asset-reader@^1`; depends on `texture2ddecoder-wasm@^1.2.3`.

- **`initTexture()` and `decodeTexture2D()`:** Texture2D to RGBA, with platform byte swaps and the
  vertical flip. The plain formats are decoded in TypeScript, the block and Crunch formats
  through `texture2ddecoder-wasm`.
- **`decodeSprite()`:** crops a Sprite out of its texture or atlas, with optional tight-mesh
  masking.
- **`convertPlain()`** for the uncompressed formats, without the decoder.
- **Image API over `env.assets()`** (#185):
  - `isImage()` narrows an asset to a Texture2D or Sprite.
  - `imageInfo()` describes one without decoding it: size, format name and compression family,
    mips, colour space, filter and wrap modes, platform, whether its data is streamed, and for a
    Sprite its rects, pivot, border, packing, atlas and texture.
  - `decodeImage()` decodes one to RGBA with that info. It loads the WASM on first use, so
    `initTexture()` is optional.
  - `images()` is an async iterator decoding every image of an env. With `onError: "skip"` it
    leaves out the ones that fail instead of stopping.

## unity-asset-reader-node

### 2.2.0 - Unreleased

- **`loadPath()` takes `unityVersion`** (#528), as `load()` does: the Unity version of files that do
  not record one, such as bundles built with `AssetBundleStripUnityVersion`. A version a file or its
  bundle records still wins.
- **`loadPath()` and `readPath()` unwrap brotli** (#332), so a WebGL build's `.data.br` loads as it
  is on disk. Unity's marker at the start of the file tells it, not the `.br` name.
  `maxDecompressedBytes` and `onError` work as for gzip. `load()` and `open()` still refuse brotli.

### 2.1.0 - 2026-12-24

Needs `unity-asset-reader` 2.1.0 or later.

#### Check before you upgrade

- **Behavior change: one file may unpack to 2147483647 bytes in total** (#428), over all its gzip
  layers and bundles. gzip had no limit before. For a larger file, pass a higher
  `maxDecompressedBytes`.

#### New

- **Go on past files that cannot be read** (#384): `loadPath()` takes `onError`. `"skip"`, or a
  function called with `{ where, error }`, leaves out a file or subfolder instead of failing the
  whole call. `env.errors` lists what was left out, with its path on disk. The default is still
  `"throw"`.
- **`readPath(fileOrDir)`** (#385) returns the files `loadPath()` would load, without loading them,
  as `PathInput[]`: each file's name, bytes, number of split parts and unpacked gzip size. It takes
  `onError` too (#435).
- **Limit what a file may unpack to** (#428): `loadPath()` and `readPath()` take
  `maxDecompressedBytes`. Pass a low one for files you do not trust. A file over it throws an
  `UnsupportedError` with `kind` `"decompressed size"` that names the file.

#### Fixed

- A `.resS` or `.resource` file whose first bytes look like gzip loads (#384). One named `.resS.gz`
  is still unwrapped.
- A file of 2 GiB or more throws an `UnsupportedError` with `kind` `"file size"` that names the
  file, and every other error names its file too (#384).
- A folder with more than about 120,000 files no longer overflows the stack (#384).
- Under Jest, errors keep Node.js's `code` and `path` (#488).
- **TypeScript:** under `node16` and `nodenext` resolution, `import` gets ES module types and
  `require()` CommonJS types (#393). Both got CommonJS types before.

### 2.0.0 - 2026-11-26

- **Breaking: peer** `unity-asset-reader@^2`. Core 2.0.0 is a breaking release, so the
  packages move with it (versioning policy); for core 1.x, stay on 1.x of this package.
- **`loadPath()` unwraps gzip itself**, sync, with `node:zlib` (#348). Core's `load()` refuses gzip
  from 2.0.0 on, because the platform inflate is async; `loadPath()` stays sync and reads a
  gzip-wrapped file as before. A file that does not inflate throws a
  `CorruptError` naming it. A gzip-wrapped loose SerializedFile now loads its externals too.

### 1.1.0 - 2026-10-16

- **`loadPath(file)` loads a loose serialized file's external dependencies** from the same
  directory, transitively, with their sidecars and split parts (#165).
  - Missing externals are skipped; unreadable files throw Node's error.
  - Metadata is parsed during the call to find externals.

- **Repository rename.** Repository metadata and documentation links point to the renamed GitHub
  repository, `fatal10110/unity-asset-reader` (#199).

### 1.0.1 - 2026-09-28

- **Needs Node.js 20.19.0+ or 22.12.0+.** `engines` is `^20.19.0 || >=22.12.0`, was `>=18.0.0`,
  the same as `unity-asset-reader`, which `require()` needs. CI tests on 20.19.0 and 22.12.0
  (#172).

### 1.0.0 - 2026-09-28

First release. Peer: `unity-asset-reader@^1`.

- **`loadPath(fileOrDir)`:** loads a file or a directory tree from disk, merges `.split0..n`
  parts and picks up `.resS`/`.resource` sidecars.

## unity-asset-reader-mesh

### 2.1.0 - 2026-12-24

Needs `unity-asset-reader` 2.1.0 or later. Without the new options, the output for every mesh that
was written before is the same, byte for byte.

- **Textured meshes: `meshToGltf(mesh, { materials })`** (#402) gives each submesh a base color
  texture. Pass it as the bytes of a PNG file, for example from `encodePng()` of
  `unity-asset-reader-texture`.
- **`meshToGltf(mesh, { allUvChannels: true })`** (#402) writes every UV channel, channel `n` as
  `TEXCOORD_n`, not only the first.
- **`meshToObj()` writes a mesh with a submesh left out** by core's `decodeMesh()` (#399): that
  submesh is an empty group, and the others keep their faces.
- **TypeScript:** under `node16` and `nodenext` resolution, `import` gets ES module types and
  `require()` CommonJS types (#393). Both got CommonJS types before.

### 2.0.0 - 2026-11-26

- **Breaking: peer** `unity-asset-reader@^2`. Core 2.0.0 is a breaking release, so the
  packages move with it (versioning policy); for core 1.x, stay on 1.x of this package.
- No other change.

### 1.0.1 - 2026-11-09

- **Peer:** `unity-asset-reader@^1.3.0`, the first core with `formatSingle` and `GltfWriter`.
- **`meshToGltf` uses core's new `GltfWriter`** instead of the package's own glTF code (#317).
  Its output is unchanged byte for byte on every fixture mesh. Needs core 1.3.0; the peer range
  is now `^1.3.0`.
- **Submeshes with a `baseVertex`.** `meshToObj` and `meshToGltf` draw such a submesh on the
  vertices it offsets its indices to, through core's `MeshData.indices` (#257).
  - A 16-bit mesh that this offset takes to index 65535 or above is written with 32-bit glTF
    indices.
  - The OBJ equals AssetStudio's for the new fixture meshes with UV0, normals,
    scientific-notation floats, two submeshes and mesh compression (#253).
- **Floats are written through core's `formatSingle`** instead of the package's own copy; the
  output is unchanged. Needs core 1.3.0; the peer range is now `^1.3.0` (#261).
- **`meshToObj` writes floats about seven times faster** through core 1.3.0's `formatSingle`: a
  100k-vertex mesh with UV0 and normals takes 0.5 s instead of 3.5 s. The output is unchanged
  (#252).
- **Tests only, no code change:** the OBJ equals AssetStudio's for skinned fixture meshes with two
  blend shapes, tangents, colours, UV0 and UV1 and 32-bit indices, plain and compressed (#285).

### 1.0.0 - 2026-10-29

First release. Peer: `unity-asset-reader@^1.2.0`, the first core that decodes `MeshData`.

- **`meshToObj(mesh)`:** a decoded mesh as Wavefront OBJ text, byte for byte what AssetStudio's
  `ExportMesh` writes, with floats written as .NET writes them under en-US. Equal to
  AssetStudio's OBJ for the 12 fixture meshes (#239).
- **`meshToGltf(mesh)`:** a decoded mesh as a binary glTF 2.0 file (`.glb`) (#240).
  - It holds positions, normals, tangents, UV0 and colours, a triangle primitive per submesh,
    and 16- or 32-bit indices.
  - Its positions, normals and indices are the OBJ's.
  - The Khronos glTF validator accepts it for the 12 fixture meshes and for meshes built in the
    tests.
  - An attribute holding values glTF forbids is left out for the whole mesh: `NORMAL` with a
    non-unit normal; `TANGENT` with a non-unit tangent, a w other than ±1 or no normals;
    `COLOR_0` with a component outside 0 to 1.

## unity-asset-reader-audio

### 2.0.1 - 2026-12-24

The converted files do not change.

- **TypeScript:** under `node16` and `nodenext` resolution, `import` gets ES module types and
  `require()` CommonJS types (#393). Both got CommonJS types before.
- The FSB5 sample rates were checked against FMOD itself; none was wrong (#397).
- The npm description and keywords name the Ogg Vorbis output (#393).

### 2.0.0 - 2026-11-26

- **Breaking: peer** `unity-asset-reader@^2`. Core 2.0.0 is a breaking release, so the
  packages move with it (versioning policy); for core 1.x, stay on 1.x of this package.
- No other change.

### 1.1.0 - 2026-11-09

- **New `fsb5ToOgg(bytes, headers)`** rebuilds an FSB5 Vorbis sample as an Ogg Vorbis file, as
  Fmod5Sharp's `FmodVorbisRebuilder` does (#241).
  - FMOD leaves the Vorbis setup header out of its banks, and no table of them ships with the
    package (they are bytes of FMOD's library).
  - You pass the table: a `Map` from CRC-32 to `{ headerBytes, seekBit }`, the shape of
    Fmod5Sharp's `vorbis_headers_converted.json`.
  - Without it, or without the sample's CRC, `UnsupportedError` names the CRC.
  - `readFsb5()` gives the CRC from the `VORBISDATA` chunk as `Fsb5Sample.vorbisCrc`.
  - `fsb5ToWav()`'s Vorbis refusal points to `fsb5ToOgg()`.
  - Checked locally only, with the table: the tone-vorbis clip of the 2019.4.41f2, 2020.3.30f1
    and 6000.3.25f1 bundles decodes (ffmpeg, CRC checks on) to its frame count and within 2 LSB
    of AssetStudio's WAV.

- **IMAADPCM checked against editor-built clips:** a mono and a stereo clip of 2019.4.41f2,
  2020.3.30f1 and 6000.3.26f1 bundles convert to AssetStudio's WAV byte for byte (#251).
- **IMAADPCM with more than two channels** converts to WAV instead of throwing
  `UnsupportedError` (#289).
  - It uses FMOD's layout for it: first samples, then step indices, then 2-byte nibble groups
    per channel in turn. Fmod5Sharp does not decode it.
  - Checked with editor-built clips of 2019.4.41f2, 2020.3.30f1 and 6000.3.26f1 that reach the
    FSB5 header paths Unity writes besides the plain one: a 37800 Hz clip (frequency chunk),
    4-channel (channels chunk) and 5.1 clips, PCM16 and IMAADPCM. Each converts to
    AssetStudio's WAV byte for byte.
- **README: which PCM formats Unity writes** (#296). Unity writes `PCM16` for 8-bit, 24-bit,
  32-bit integer and 32-bit float source WAVs alike (probed on 2019.4.41f2, 2020.3.30f1 and
  6000.3.26f1). So `PCM8` and `PCM32` stay tested on hand-built banks, and `PCM24` and
  `PCMFLOAT` stay unsupported.

### 1.0.0 - 2026-10-29

First release. Peer: `unity-asset-reader@^1`.

- **`fsb5ToWav()`** converts an `AudioClip`'s FSB5 sound bank (FMOD's format) to WAV, as
  AssetStudio's `AudioClipConverter.ConvertToWav()` does (#236). `readFsb5()` parses the bank.
  - Codecs: PCM8, PCM16, PCM32, IMAADPCM (mono, stereo), FADPCM and GCADPCM (mono).
  - Pure TypeScript, sync, browser-safe.
  - The PCM clips of the 2019.4.41f2, 2020.3.30f1 and 6000.3.25f1 fixture bundles convert to
    AssetStudio's WAV byte for byte.
  - Vorbis and the other codecs throw `UnsupportedError`.

## unity-asset-reader-spine

### 2.1.0 - 2026-12-24

Needs `unity-asset-reader` 2.1.0 or later.

- **Go on past a skeleton that cannot be grouped** (#396): `spineSkeletons()` takes `onError`.
  `"skip"`, or a function called with `{ where, error }`, leaves it out instead of failing the whole
  call. The default is still `"throw"`.
- **`SpineAtlas.namedPages`** (#396) lists the pages the atlas text names, in the text's order, each
  with the texture of that name. `pages` is unchanged.
- **Behavior change: `spineSkeletons()` reads the atlas text and the names of the page textures
  during the call** (#396). One that cannot be read throws there, not when you first use it.
- **TypeScript:** under `node16` and `nodenext` resolution, `import` gets ES module types and
  `require()` CommonJS types (#393). Both got CommonJS types before.

### 2.0.0 - 2026-11-26

- **Breaking: peer** `unity-asset-reader@^2`. Core 2.0.0 is a breaking release, so the
  packages move with it (versioning policy); for core 1.x, stay on 1.x of this package.
- No other change.

### 1.0.1 - 2026-11-09

- **Peer:** `unity-asset-reader@^1.3.0`, the first core with `resolveOrThrow`.
- **Tests only, no code change:** a split build (atlas asset, Material and page in a second
  bundle) and an atlas asset of another type (#254).
- **Skeleton data uses core's `resolveOrThrow`** to follow its pointers (#255). The errors and
  their messages are unchanged. Needs `unity-asset-reader` 1.3.0.

### 1.0.0 - 2026-10-29

First release. Peer: `unity-asset-reader@^1`.

- **`spineSkeletons(env)`:** every Spine skeleton spine-unity (3.8 to 4.2) stores in the env
  (#238). For each skeleton:
  - its skeleton data TextAsset (`skeletonJSON`);
  - per atlas (`atlasAssets`), the atlas text TextAsset (`atlasFile`) and the page Texture2Ds
    (each material's `_MainTex`).

  Skeletons are found by field names, through type trees. These throw `UnsupportedError`: a
  skeleton in a file without type trees, an atlas that loads its textures on demand (4.1+), and
  an atlas type without `atlasFile`.

## unity-asset-reader-shader

### 2.1.0 - 2026-12-24

Needs `unity-asset-reader` 2.1.0 or later.

- **`shaderPrograms(shader)`** (#390) returns the compiled programs of a shader as data: where each
  one belongs (sub-shader, pass, stage, platform, tier, keywords), its bytes, and its text (GLSL or
  Metal source, or SPIR-V disassembly). A program that has no text, such as Direct3D bytecode, has
  an `error` instead.
- **Go on past a program that cannot be written** (#390): `shaderToText()` takes `onError`.
  `"skip"`, or a function called with each failure, leaves out only that program or property. The
  default is still `"throw"`.
- **Both take the object's reader** (`asset.reader`) as well as what `read()` returns (#390).
- **A damaged Vulkan program no longer hangs, exhausts the memory or throws a `RangeError`** (#377).
  Its text is a `// disassembly error ...` line.
- **TypeScript:** under `node16` and `nodenext` resolution, `import` gets ES module types and
  `require()` CommonJS types (#393). Both got CommonJS types before.

### 2.0.0 - 2026-11-26

- **Breaking: peer** `unity-asset-reader@^2`. Core 2.0.0 is a breaking release, so the
  packages move with it (versioning policy); for core 1.x, stay on 1.x of this package.
- No other change.

### 1.1.0 - 2026-11-09

- **Peer:** `unity-asset-reader@^1.3.0`, the first core with `formatSingle`.
- **Floats are written through core's `formatSingle`** instead of the package's own copy; the
  output is unchanged. Needs core 1.3.0; the peer range is now `^1.3.0` (#261).
- **Writing floats is faster** through core 1.3.0's `formatSingle`; the output is unchanged
  (#252).
- **Vulkan programs of Unity 2020.3 and later are disassembled** (#260). They are stored in
  SMOL-V (a compact encoding of SPIR-V), encoding version 1, and are now decoded as
  aras-p/smol-v decodes them.
  - The text used to read `// disassembly error Unable to decode SMOL-V shader`.
  - The text of such shaders changes; Unity 2019.4 text is unchanged.
- **Shaders that list their variants in `m_PlayerSubPrograms` are written** instead of refused
  with `UnsupportedError("shader variant list")` (#259). These are shaders of Unity 2021.3.10,
  2022.1.13, 2022.2 and later, so every Unity 6 build.
  - One `SubProgram` per distinct blob index and program type, without `hw_tierNN`.
  - Checked against a composite oracle: UnityPy's type tree in AssetStudio's converter (plan
    section 5 revision 2026-11-08a).
  - Older shaders are unchanged.
- **Tests:** the composite oracle now also checks stages with several keyword variants, repeated
  across `m_PlayerSubPrograms` groups, byte for byte, on new Unity 6000.3 and 6000.6 fixture
  bundles (`shader-variants`); the output is unchanged (#283).

### 1.0.0 - 2026-10-29

First release. Peer: `unity-asset-reader@^1.2.0`, the first core with a `Shader` reader.
License: MIT AND BSD-2-Clause (the SPIR-V disassembler is ported from CSspv).

- **`shaderToText()`** turns a `Shader` into the inspection text AssetStudio's
  `ShaderConverter.Convert()` writes (#242).
  - The output is the ShaderLab with each pass's programs.
  - OpenGL and Metal programs appear as their stored source.
  - Vulkan programs are decoded from SMOL-V and disassembled to SPIR-V as CSspv prints them.
  - Pure TypeScript, sync, browser-safe.
  - The OpenGL ES, Vulkan and Metal shaders of the 2019.4.41f2 and 2020.3.30f1 fixture bundles
    convert to AssetStudio's `.shader` file byte for byte.
  - These throw `UnsupportedError`: Direct3D programs, variants listed in `m_PlayerSubPrograms`
    (2021.3.10+, 2022.2+, Unity 6), and `Int` properties.

## unity-asset-reader-animation

### 2.0.2 - Unreleased

- **Exported animations no longer slow down at every key** (#379). `sceneToGltf()` gave the blend
  shape weights and humanoid muscles of a Mecanim clip, and every curve stored as one value per
  frame, slopes of 0. They now move between the keys as Unity plays them. The values at the keys do
  not change, and neither does `clipCurves()`. Humanoid bones are still sampled at the clip's frame
  rate, so they are approximate between two frames.
- **Clips whose first key is not at 0 have the right times** (#412) when Unity stores them as one
  value per frame. Their curves started at 0, in `clipCurves()` and `sceneToGltf()`; they now start
  at `m_DenseClip.m_BeginTime`, as Unity plays them.
- **Clips with keys before 0 export to a valid glTF** (#412). The negative times broke the file. An
  `Animator` starts such a clip at its start time, or at 0, and so does the export.

### 2.0.1 - 2026-12-24

Fixes for `sceneToGltf()`, and typed errors for damaged clips. Needs `unity-asset-reader` 2.1.0 or
later.

#### `sceneToGltf()`

- **Statically batched objects** get only the submeshes they draw (#482). Each of them got the whole
  combined mesh, moved by its own transform. The mesh now has a node of its own under the static
  batch root, or at the root of the glTF scene without one. A batch root outside the exported
  hierarchy throws an `UnsupportedError`, and a submesh the mesh does not have a `CorruptError`.
- **Smaller files**: renderers that use a mesh's vertices alike share them (#493). Each object of a
  static batch got a copy of all of them.
- **Legacy clips' compressed rotation curves are written** (#484). They were left out without an
  error. `clipCurves()` still leaves them out, as AssetStudio's `.anim` export does.
- **Clips played through an override controller keep their curves** (#472), and so does a clip that
  no loaded `Animator` or `Animation` lists. Curves of nodes that no loaded `Avatar` names, and of
  blend shapes, were left out without an error.
- **A property AssetStudio does not know no longer stops the export** (#485). Its curve is skipped.
  `clipCurves()` still throws an `UnsupportedError` for it.
- **Bone weights sum to 1** (#483), as glTF requires. Only weights the Khronos validator would
  refuse are changed.
- **A renderer that lists a bone twice is exported** (#420) when both entries have the same bind
  pose. Different ones throw an `UnsupportedError` that names the bone.

#### Errors and precision

- **Damaged clips and hierarchies throw a `CorruptError`** (#378) instead of hanging, throwing a
  `RangeError` or losing curve components: a cycle in the hierarchy, a child listed twice
  or more than 1024 levels, a key whose time is not finite, a curve without a binding, and data
  that ends before its curves do.
- **`UnsupportedError` instead of a plain `Error`** (#378) for a custom property or a humanoid
  muscle number AssetStudio does not know, `muscleName()` included. `sceneToGltf()` also throws it
  for a humanoid clip of more than 65,536 samples.
- **Key times past 16,777,216 frames match AssetStudio's**, which rounds the frame number to a
  32-bit float. Shorter clips are unchanged.
- **TypeScript:** under `node16` and `nodenext` resolution, `import` gets ES module types and
  `require()` CommonJS types (#393). Both got CommonJS types before.

#### Faster

- Long clips and many clips convert in linear time, with the same output (#380). A curve of 20,000
  keys is sampled in 24 ms instead of 2.6 s, and a streamed clip of 4000 bones over 30 frames
  decodes in 0.4 s instead of 16 s.

### 2.0.0 - 2026-11-26

- **Breaking: peer** `unity-asset-reader@^2`: this version uses core's `crc32`, new in core
  2.0.0. Core 2.0.0 is a breaking release, so the packages move with it (versioning policy); for
  core 1.x, stay on 1.x of this package.
- Internal: `crc32` encodes names with `TextEncoder` instead of a hand-written UTF-8
  encoder (#349). Same hashes, a lone surrogate still as U+FFFD.
- Internal: `crc32` hashes the UTF-8 bytes with core's `crc32` instead of its own table (#350).
- **Humanoid clips: the fingers are converted, and the UpperChest fold follows the Avatar**
  (#325). Checked against Unity's poses of two new fixture rigs in all four fixture editors
  (`fixtures/humanoid2-unity-goldens.json`, `fixtures/BUILDING.md` section 31).
  - The finger muscles now turn the finger bones, as the body's muscles turn theirs. Before, the
    fingers kept their skeleton pose.
  - Fix: on an Avatar without an UpperChest, the UpperChest muscles turn the Chest over half the
    Chest's own limit on each side, not over a fixed ±20°. The two agree only on Unity's default
    Chest limits.
  - The new rigs have a rotated bind pose, a rotated `Armature` above the Hips, a non-human bone
    between the Spine and the Chest, an UpperChest, eyes, jaw and fingers, twist shares other
    than 0.5 and custom limits. Every bone's rotation is within 8e-7 rad of Unity's, the Hips'
    within 7.1e-5 rad (tolerance 1e-3 rad).
  - Still not converted: the body position (`RootT`).

### 1.0.0 - 2026-11-09

First release (version 0.0.0 until then: plan revision 2026-11-08c). Peer:
`unity-asset-reader@^1.3.0`, the first core with the `AnimationClip`, `Avatar`, `Animator` and
scene readers.

- **`clipCurves(env, clip)`** decodes an `AnimationClip` into the curves AssetStudio's `.anim`
  export holds (#304).
  - Curve kinds: rotation, euler, position, scale, float and object reference curves. Each has
    its path (and attribute and class id) and keyframes (time, value, in and out slope).
  - The clip's events are included.
  - A Mecanim clip's streamed, dense and constant data is decoded as AssetStudio's
    `AnimationClipConverter` does.
  - Its path hashes are named from the loaded Avatars, Animators and legacy Animation
    components (#314), through `RectTransform` hierarchies too (#315).
  - Humanoid curves come out as muscle attributes.
  - Legacy curves are merged as `Convert()` merges them.
  - Pure TypeScript, sync, browser-safe, no dependencies.
  - Every fixture clip of Unity 2019.4, 2020.3 and 6000.3 matches AssetStudio's curves float32
    bit for bit.
  - The dense and constant curves of a clip with discrete curves (Unity 2022.3.19+, 2023.2.8+,
    6000) follow all of the streamed ones, where AssetStudio's single `curveCount` would put
    them past the bindings.
- **`sceneToGltf(env, root, { clips })`** writes a GameObject's scene as a binary glTF 2.0 file,
  with core's `GltfWriter` (#306). The file holds:
  - its Transform hierarchy as nodes;
  - each SkinnedMeshRenderer's mesh with a skin (joints from `m_Bones`, inverse bind matrices
    from the bind poses) and its blend shapes as morph targets;
  - MeshRenderer meshes;
  - the clips' curves (`clipCurves()`) as `CUBICSPLINE` translation, rotation, scale and weights
    channels from Unity's Hermite keys (stepped keys held, weighted tangents as plain Hermite).

  How it matches AssetStudio:
  - It converts to glTF's right-handed space as AssetStudio's `ModelConverter` converts it.
  - The nodes and the values at the keys match its output float32 bit for bit on the Unity
    2019.4, 2020.3 and 6000.3 scene fixtures.
  - The skin and morph targets match on 2019.4 and 2020.3 (AssetStudio reads no Unity 6000
    renderer).
  - Every editor up to 6000.6 exports the same file.
  - `m_IsActive` is skipped; humanoid muscle curves are converted by #319 (below).
- **Oracle for the humanoid muscle-to-bone conversion of #319** (#318, no API change): Unity's
  own `HumanPoseHandler.SetHumanPose` poses for the fixture humanoid.
  - Every muscle is driven, at each clip key and midpoint, in all four fixture editors.
  - Recorded by `scripts/make-humanoid-goldens.py` in `fixtures/humanoid-unity-goldens.json`
    (plan revision 2026-11-08e).
- **`sceneToGltf()` converts humanoid clips** (#319). With a humanoid Avatar on the root's
  Animator, the muscle curves and `RootQ` become `LINEAR` rotation channels on the human bones,
  sampled at the clip's sample rate and every key.
  - The conversion is derived from the Avatar's limits, swing-twist axes and twist shares and
    Unity's documentation.
  - Every bone's rotation is within 7e-7 rad of Unity's poses, the Hips' within 2.3e-5 rad, in
    all four fixture editors (tolerance 1e-3 rad).
  - Not converted: the body position (`RootT`), finger muscles, root motion and IK goals. The
    Hips keep their skeleton position.

## unity-asset-reader-write

### 1.0.0 - Unreleased

Needs `unity-asset-reader` 2.2.0 or later.

- **`edit(env)`** (#542) changes objects of what `load()` returned, and `save()` gives back every input
  file that changed. `setTextAsset()` sets the text or bytes of a `TextAsset`, also without a type tree.
  `setTexture2D()` sets the size, format, mip count and encoded data of a `Texture2D`. `setValue()` and
  `setBytes()` replace any object.
- **`writeSerializedFile(data, changes)`** (#539) writes a SerializedFile back with the bytes of some
  objects replaced. Everything else stays as it was: the other objects, the types, the path ids, the
  script types and the external files.
- **`writeBundle(header, files)`** (#540) writes an uncompressed UnityFS bundle, formats 6 to 8, from
  the header and files that `readBundle()` returns. The output is larger than a compressed bundle.
- **`writeTypeTree(nodes, value, file)`** (#541) turns what `readTypeTree()` returns back into the
  object's bytes, so an object can be changed by field name. It covers `[SerializeReference]` data. A
  value that does not fit its field throws an error with the field's path.

## unity-asset-reader-encode

### 1.0.0 - Unreleased

- **`encodeTexture(image, format)`** (#543) encodes RGBA pixels as the image data of a Texture2D, which
  `decodeTexture2D()` of `unity-asset-reader-texture` reads back:
  - the uncompressed formats with 8 bits a channel or fewer: `RGBA32`, `ARGB32`, `BGRA32`, `RGB24`,
    `BGR24`, `RG16`, `R8`, `Alpha8`, `RGB565`, `ARGB4444`, `RGBA4444` and `YUY2`;
  - `ETC_RGB4`, `ETC2_RGB` and `ETC2_RGBA8`, with etcpak 2.1 compiled to WASM.
- **`DXT1`, `DXT5` and `BC7`** (#544) in `encodeTexture()`, through the same WASM. `DXT1` drops alpha:
  every pixel becomes opaque. BC7 is slower than the others, and has a third argument for that:
  `{ quality: "fast" | "normal" | "best" }`.
- **The LDR ASTC formats** (#545), 4x4 to 12x12, in `encodeTexture()`, with astc-encoder 5.7.1. The
  `ASTC_RGB_*` and `ASTC_RGBA_*` names write the same bytes and both keep alpha. `quality` works here
  too. ASTC has a second WASM file, which the other formats do not load: browsers call
  `initAstcEncoder({ wasmPath })` before the first ASTC picture.
- **`initEncoder({ wasmPath })`** (#543) loads the ETC and BC WASM. Browsers need it before the first ETC or BC
  picture.

## unity-asset-reader-cli

### 2.1.0 - Unreleased

Needs `unity-asset-reader-node` 2.2.0 or later: an older one ignores `--unity-version` and refuses
brotli.

- **`--unity-version <version>` for files that do not record theirs** (#528), such as bundles built
  with `AssetBundleStripUnityVersion`. Every command takes it. Without it, `extract` reports the
  textures of such a file as `unsupported`; the message now names the option. A version a file
  records still wins. `diff` uses the one version for both builds.
- **Control characters in the `error:` lines are escaped** (#517), as in the reports, so a name in a
  file cannot break the line or send a sequence to your terminal. The list of files `extract` wrote
  still has the paths as they are, for scripts to read.
- **Brotli-compressed files are unwrapped** (#332), such as a WebGL build's `.data.br`.

### 2.0.0 - 2026-12-24

`extract` writes scenes, Spine skeletons, fonts and videos, and a manifest of what it wrote. This is
a major version because scripts may see other exit statuses, file names and columns.

#### Breaking changes

- **`extract` exits 0 when the only assets it could not write are unsupported ones** (#386), such as
  a Direct3D shader or an MPEG clip. They are reported as `unsupported`, with their own count in the
  summary line. They were reported as `failed`, with exit status 1. Any other error still exits 1.
- **`extract` file names no longer depend on the order the files are read in** (#386). Every asset
  of a class that shares its name with another gets its path id, such as `logo_<path id>.png`. The
  first one used to keep `logo.png`.
- **`extract` changes names a file system may refuse:**
  - An asset with a device name Windows reserves gets an underscore: `CON` is written as `_CON.txt`
    (#386).
  - A name over 255 bytes of UTF-8 is shortened, with the path id and the source file's name at the
    end (#491).
- **`extract --type Font,VideoClip` writes the font and video files** (#401). It wrote type tree
  JSON, which `dump` still prints.
- **`diff` has a new column before the fields** (#418):
  `old:<file index>/<path id>,new:<file index>/<path id>` says where each build holds the asset.
  `--json` has the same as `old` and `new`.
- **`ls` has a new last column, `FileIndex`** (#385), which tells files of the same name apart.
- **An unknown `--type` class is a usage error** (#385), exit status 2. It matched nothing and
  exited 0.
- **A file that unpacks to more than 2147483647 bytes in total is refused** (#428). No option raises
  this limit.

#### New

- **`extract --scene`** (#401) writes each root GameObject as `Scene/<name>.glb`, with its hierarchy,
  its meshes and the clips it plays. A GameObject below it that plays clips of its own gets a file
  of its own too.
- **`extract --spine`** (#401) writes each Spine skeleton to `Spine/<name>/`: the skeleton data, the
  atlas texts and the pages. Without `--type`, `--scene` or `--spine`, `extract` writes the same
  classes as before.
- **`extract --manifest <file>`** (#386) writes a JSON array with each asset's name, output file,
  status, class, container path, path id and source file.
- **`--skip-errors`** (#435) makes `ls`, `info`, `extract` and `dump` go on past a file that cannot
  be read. Each one is reported on standard error, and the exit status is then 1.
- **`dump --file-index <n>`** (#385) picks a file by its index, where `--file` cannot tell two
  apart.
- **`--version` and `help`** (#385).

#### Fixed

- **`info` lists the files that were really read** (#385): the whole file for a path to one split
  part, and the sidecars and dependencies found next to a single file. It also shows the bundle
  inside a gzip-wrapped file.
- **Piping into `head` no longer crashes it** (#385).
- **A full disk or another output that cannot be written is one `error:` line** (#491) with exit
  status 1, or 2 for `diff`.
- **Control characters in names are escaped** in the tables, the reports and `info` (#491, #505), so
  a name cannot break a line or send a sequence to your terminal. `--json` is unchanged. The
  `error:` lines still print them as they are (#517).

Needs version 2.1.0 of `unity-asset-reader` and of its `-node`, `-texture`, `-mesh`, `-shader` and
`-spine` packages, and 2.0.1 of `-audio` and `-animation`. npm installs them with it.

### 1.0.0 - 2026-11-26

First release (version 0.0.0 until then: plan revision 2026-11-10b). An application, run with
`npx unity-asset-reader-cli`: it takes core, `unity-asset-reader-node`, `-texture`, `-audio`,
`-mesh` and `-shader` as regular dependencies.

- **A command line tool** for one Unity file or one directory, loaded with `loadPath()` (#338):
  - `ls` lists the objects (class, name, container path, path id, size, file), `--type` to
    filter, `--json` for a JSON array.
  - `info` prints each input's container, format and Unity version, the unpacked files, the Unity
    versions and platforms, and the object count per class, and the compression: the codec of a
    UnityFS bundle's data blocks (#355), LZMA or uncompressed for a legacy UnityWeb or UnityRaw
    file.
  - `extract -o <dir>` writes textures and sprites as PNG, TextAssets as their bytes, AudioClips
    as WAV (and Vorbis as Ogg with `--vorbis-headers`), meshes as OBJ or glTF (`--mesh`),
    shaders as text, and any other class named with `--type` as type tree JSON. It goes on past
    an asset that fails, reports it, and exits 1 at the end.
  - `dump --path-id <n>` prints one object's type tree as JSON.
  - `diff <old> <new>` lists the assets added, removed and modified between two builds with
    core's `diff()`, one line each (change, class, container path or file/path id, size change,
    fields), `--json` for a JSON array. It exits 0 when the builds do not differ, 1 when they
    do, 2 on an error (#353).
  - A gzip-wrapped input (a web server's `.gz`) is read as the file inside, as `loadPath()`
    unwraps it (#348).

## texture2ddecoder-wasm

### 1.3.0 - 2026-12-24

If you host the WASM files yourself, copy them again to get these fixes:
`npx texture2ddecoder-copy-wasm <folder>`.

#### New

- **`dispose()` releases the WASM module and its memory** (#416). Calls made before it still finish.
  Afterwards Node.js loads the module again at the next decode, and a browser needs `initialize()`
  again.
- **`unpack_crunch` and `unpack_unity_crunch` take a mip level** (#347), 0 by default. A level the
  file does not have gives `null`.
- **The package exports `./wasm/*`** (#388), so a bundler can import `texture2ddecoder.wasm` and its
  glue code as URL assets.

#### Changed

- **`engines.node` is `^20.19.0 || >=22.12.0`** (#388), the range CI tests. It said `>=14.0.0`, but
  Node.js 18 could not load the WASM.
- **Data shorter than the image needs decodes to `null`** (#387). It gave garbage pixels.
- **Illegal ASTC blocks decode to magenta**, the format's error color (#426). The pixels of many
  depended on the blocks before them, and some invalid one-color blocks decoded to their color.
  Valid blocks decode as before.

#### Fixed

- **Dark pixels of BC6H images no longer turn white** (#490).
- **Damaged Crunch data gives `null` or wrong blocks, and nothing worse** (#480). It could reject
  with a `RuntimeError`, run for a minute, or make good data unpack wrongly afterwards.
- **Several first calls at once load the module only once** (#387).
- **A failed `initialize()` no longer ends the Node.js process** (#415). You can catch the error and
  try again.
- **The output is always a copy** (#387), no longer a view of freed WASM memory.
- **TypeScript:** under `node16` and `nodenext` resolution, `import` gets ES module types and
  `require()` CommonJS types (#446). Both got CommonJS types before.
- **Docs:** the examples of `texture2ddecoder-copy-wasm` and `locateFile` pass the `wasmPath` a
  browser requires (#388).

### 1.2.6 - 2026-10-16

- **Repository rename.** Repository metadata and documentation links point to the renamed GitHub
  repository, `fatal10110/unity-asset-reader` (#199). The npm package name stays
  `texture2ddecoder-wasm`.
- **README:** a table of the decode function per format, a live demo link, and acknowledgements
  (#207, #208, #209).

### 1.2.5 - 2026-09-29

- **`initialize()` works in Node.js code that webpack bundles**, such as a Next.js route handler
  built with `next build --webpack` (#202).
  - It failed with `TypeError: a is not a function`: webpack's wrapper around the `module`
    built-in has no `createRequire`.
  - The glue now also looks for it on the default export.

### 1.2.4 - 2026-09-28

- **Bundlers leave the browser `initialize({ wasmPath })` import alone** (#171). It loads the
  glue from `wasmPath` at run time instead of failing with `Cannot find module ...` (webpack,
  Turbopack).
  - The `browser` field of `package.json` keeps the Node.js glue out of browser bundles; its
    `import("module")` failed the build with `Can't resolve 'module'`.
  - Next.js (Turbopack and webpack) bundles the package with no config.
- **A root-relative `wasmPath` (`"/wasm"`) works.** It is resolved against the page's or the
  Worker's location before the import. The Vite dev server failed to load it (#171).

### 1.2.3 - 2026-09-28

- **BC3 (DXT5) colour fix.** Colour blocks decode in 4-colour mode, as the S3TC spec requires.
  Before, blocks with `c0 <= c1` came out with index 3 black (#137).
- **`initialize()` works inside a Web Worker.** It used to throw "Unsupported environment" there
  (#149).
- **Reproducible WASM build.** `build:wasm` uses `emscripten/emsdk:4.0.7` pinned by digest, the
  toolchain of 1.2.2 (#57).

### 1.2.2 and earlier

See the [GitHub releases](https://github.com/fatal10110/unity-asset-reader/releases).
