# Changelog

This repo publishes its npm packages from `packages/`. Each package has its own section below,
newest version first. How to release is in [RELEASING.md](RELEASING.md).

Upgrading? Go to your package's section and read the versions between yours and the new one.
Entries marked **Behavior change** or **Type change** can affect code that already works; the
versioning policy below explains when they ship in a minor version.

## Versioning policy

- **Every package versions on its own.** `unity-asset-reader`, `unity-asset-reader-texture`,
  `unity-asset-reader-node`, `unity-asset-reader-mesh`, `unity-asset-reader-audio`,
  `unity-asset-reader-spine`, `unity-asset-reader-shader`, `unity-asset-reader-animation` and
  `texture2ddecoder-wasm` each have their own version.
  - A package is published only when its version changes.
  - Changing the `version` in a package's `package.json` on `main` is the release.
- **Each package follows [semver](https://semver.org/).** For the reader packages, the public API
  is what the package's `dist/index.d.ts` exports, except what it marks `@internal` (core's README
  [lists those](packages/core/README.md#internal-exports)). Two maintainer decisions add exceptions that
  ship as a minor version:
  - **Type change** (core 1.1.0, #232): an exported type that narrows only for input earlier
    versions refused, such as a field made optional because a newly supported layout lacks it.
    Its entry has a **Type change** note.
  - **Behavior change** (core 1.2.0, #235, #237): registering a hand-written reader for a class
    that was read through its type tree (`type: "Other"`). Its entry has a **Behavior change**
    note listing what changes for that class: its `type`, the shape of its `data` and
    `obj.read()`, and every input that now throws.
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

### 2.1.0 - Unreleased

- **`open()` keeps `AbortError` and `TimeoutError`** (#375): a fetch `TypeError` is wrapped as a new
  `TypeError` with the URL prefix and the original error as `cause`, instead of assigning to the
  original error's `message`. A `DOMException` has a getter-only `message`, so the prefix threw
  `TypeError` in strict mode (the built ESM and CJS entries) and was silently lost under sloppy
  CommonJS. Aborts, timeouts and callers' own error classes are rethrown untouched.
- **`open()` names the URL when a download fails mid-body** (#405): a dropped connection rejected
  with a bare `TypeError: terminated`. It is now wrapped like a failed `fetch`.
- **`decodeMesh(reader, { onError })`** (#399) reads a `Mesh` as `obj.read()` does, but can leave
  out a submesh it cannot decode (lines, points, indices out of range) instead of failing the
  whole mesh. The submesh left out is empty in `indices`, which stays aligned with `m_SubMeshes`.
  `obj.read()` and `asset.data` still throw.
- **`OnError`, `Failure`, `FailureWhere`** (#399): the types of the `onError` option every API with
  partial results takes: `"throw"` (the default), `"skip"`, or a function called with
  `{ where, error }` for each item left out.
- **`load()` and `open()` take `maxDecompressedBytes`** (#374), the most bytes one input may unpack
  to, over all its gzip layers and nested bundles. Pass a low one for files you do not trust. An
  input over it throws an `UnsupportedError` (`kind` `"decompressed size"`) before the bytes are
  allocated.
  - The default is 2147483647 bytes, which was the limit of each single bundle. An input that
    unpacks to more than that in total, in one gzip layer or over all its layers and bundles, used
    to load and now needs a higher `maxDecompressedBytes`.
  - An input's `unpackedBytes` (#428) counts what the caller unpacked before `load()`, as
    `unity-asset-reader-node` does with gzip.
- **`load()` and `open()` take `onError`** (#383): `"skip"` or a function leaves out a file that
  cannot be read, instead of failing every file loaded with it. `env.errors` lists the files left
  out, each with its name, the containers it came out of and the error. The default is still
  `"throw"`.
  - An `AssetBundle` object that cannot be read is left out too (#433), instead of making
    `env.get()` and `asset.path` throw for the assets of every file. They work without the paths it
    lists, and `env.errors` lists the object with its `pathId`.
- **`open()` takes `signal` and `onProgress`** (#400).
  - `signal` is an `AbortSignal`. When it aborts, `open()` rejects with its reason, an `AbortError`
    by default, whatever `onError` is. It is passed to `fetch` with a URL: a `fetch` of your own gets
    `{ signal }` as a second argument, and one that takes only the first still works. Parsing is
    synchronous, so an abort takes effect before it, not during it.
  - `onProgress` is called with the bytes fetched and with the storage blocks unpacked
    (`OpenProgress`). What it throws ends the call.
- **`open()` and `load()` edge cases** (#488).
  - Input in shared memory (a `Uint8Array` over a `SharedArrayBuffer`) is copied once when it comes
    in, by `gunzip()` and `unzlib()` too. Browsers refused it with a `TypeError`, or with a
    `CorruptError` for an intact gzip file.
  - `signal`: a response that arrives after the abort is cancelled also when its status is not OK.
  - Under Jest, whose tests run in another realm than `fetch`, `open()` names the URL of a failed
    download, and a `CorruptError` for gzip gives the platform's reason.
  - Documented: `total` in `onProgress` can be the compressed size for a compressed download from
    another origin.
- **`GltfWriter` writes textures and materials** (#402): `addTexture()` embeds a PNG file and
  `addMaterial()` takes a `GltfMaterial`, which a `GltfPrimitive`'s `material` refers to. Both are
  [internal exports](packages/core/README.md#internal-exports), for the feature packages.
- **A `.resS` or `.resource` input that starts like a gzip or zip file loads** (#383). `load()` and
  `open()` refused it because of two or four bytes that are asset data. So `open()` no longer
  unwraps gzip from a file with such a name; one named `.resS.gz` still is unwrapped.
- **`isResourceFileName(name)`** (#383) tells whether a name marks a resource file.
- **LZ4 and LZMA sizes no real block has are refused** (#374): an LZ4 block declaring more than 255
  times its compressed size (`CorruptError`), and an LZMA dictionary above 2147483647 bytes
  (`UnsupportedError`). A smaller LZMA dictionary is no longer allocated beyond the output's size.
- **`Mesh`: a damaged file no longer hangs or exhausts memory** (#373). `obj.read()` throws a
  `CorruptError` instead, without a large allocation, for:
  - a packed vector of more than 1,048,576 items of 0 bits, which take no bytes of the file;
  - packed bone weights that do not cover exactly the vertices;
  - submeshes that together read over 4,194,304 indices more than the index buffer holds;
  - more than 32 vertex channels.
- **`Mesh`: an index past the vertices throws a `CorruptError`** (#373), also in a submesh whose
  `baseVertex` is 0. Such an index was returned as it was, as AssetStudio does.
- **`readTypeTree()` ends in a `CorruptError` on three crafted inputs** (#372) that used to hang,
  run out of memory or overflow the call stack: a version 1 `[SerializeReference]` registry whose
  entries take no bytes, vectors of 0-byte elements with many fields, and values nested more than
  256 deep. An object may hold 4 values per byte of its data, plus one per type tree node, plus
  1024.
- **`MonoBehaviour`: a script field named like an editor-only header field stays in
  `asset.data.fields`** (#382). In a player build a field such as `m_PrefabAsset` or
  `m_EditorHideFlags` was removed from `fields` and returned as `data.prefabAsset` or
  `data.editorHideFlags`. In an editor file only the names its Unity version writes are header.
- **`GltfWriter.toGlb()` throws an `UnsupportedError` for invalid files it used to write** (#391):
  - `POSITION` without `bounds`, attributes or morph targets of a primitive with unequal counts,
    vertex attribute elements that are not a multiple of 4 bytes when `target` was left out;
  - indices that are not unsigned integers, `JOINTS_n` that is not VEC4 of unsigned bytes or
    shorts;
  - a node with two parents or below itself, a joint twice in a skin;
  - keyframe times that do not strictly increase, two channels of an animation with one target;
  - empty `children`, `targets`, `attributes` and `weights`.

  `addAccessor()` copies the data in bulk, 3 to 5 times as fast on a large array.
- **`GltfWriter.toGlb()` throws an `UnsupportedError` for more invalid files** (#421):
  - an attribute whose name glTF does not define and that does not start with `_`, or whose type or
    component type glTF does not give it (`POSITION` of VEC2);
  - an index past the vertices, a `JOINTS_n` value past the skin's joints;
  - vertex attributes with `target: "ELEMENT_ARRAY_BUFFER"`, indices with `"ARRAY_BUFFER"`;
  - a skin on a node whose mesh has no `JOINTS_0`, inverse bind matrices that are not MAT4 of
    floats, a scene root that is another node's child.

  Negative keyframe times and node rotations that are not unit quaternions are still written:
  `sceneToGltf()` passes on the ones a Unity file holds.
- **`diff(oldEnv, newEnv, { onError })`** (#381) can leave out an asset it cannot compare (its
  `.resS` was not loaded, its data is damaged) instead of failing the whole comparison. Pass a
  function to learn which assets were left out: an unchanged asset is in no entry either. Without
  the option `diff()` still throws, and the message now names the asset's file, class and path id.
- **`diff()` lists a field named like an `Object.prototype` member** (#381), such as `constructor`
  or `toString`, in `fields` when only one build has it.
- **`diff()` compares bytes by content, whatever class holds them** (#487). An unchanged asset with
  streamed data was listed as modified when one build was loaded from a `Buffer`, as
  `readFileSync()` gives it, and the other from a plain `Uint8Array`, as `loadPath()` reads it.
- **ESM consumers under `node16` / `nodenext` resolution get ESM types** (#393). `import`
  resolves to `dist/index.d.mts` and `require()` to `dist/index.d.cts`; both were given one CommonJS
  `index.d.ts`. The exported types are the same.
- **`ResourceNotFoundError` takes an optional `message`** (#449), its third constructor argument.
  `resolveOrThrow()` passes the message for a SerializedFile that is not loaded, so the error's
  `stack` shows it too, instead of one about a resource file. `message`, `path` and `fileName` are
  unchanged.
- **Behavior change: a string with an impossible length throws** (#395). A negative length, or one
  past the end of the data, is now a `CorruptError`. AssetStudio and UnityPy read it as `""` and go
  on from the wrong bytes, and so did this package. A length of 0 is still `""`. It affects:
  - `BinaryReader.readAlignedString()`;
  - `readTypeTree()` and `obj.readTypeTree()`;
  - `asset.name`, `asset.data` and `obj.read()` of an object read through its type tree.
- **Loading is faster and takes less memory** (#395):
  - LZ4 blocks made of short matches decode 2 to 4 times as fast;
  - a bundle of one compressed block, the usual LZMA shape, is no longer copied after decoding,
    which saves its unpacked size in peak memory;
  - type trees, and the objects of files before Unity 5.5, take less time to read;
  - an `Asset` is built when it is first asked for: `env.assets("Texture2D")`, `env.get()` and
    `asset.path` no longer build one for every object.
- **`asset.release()`** (#395) drops the `data` an asset keeps, so that going through many assets
  does not hold the data of all of them. The next `asset.data` reads the object again, into a new
  object; without a release it is still the same one. Code that builds an `Asset` itself, such as a
  test double, needs the new member.
- **Behavior change: `env.objects` is an array of its own** (#392). Reordering or emptying it used
  to change what `env.assets()` yields, and which dependencies `resolveOrThrow()` names. It is
  still the same array on every access.
- **Behavior change: reading `asset.name` leaves `asset.reader.position` where it was** (#392). It
  used to move it to where the name ended.
- **Exports that exist only for the feature packages are marked `@internal`** (#392): `crc32`,
  `formatSingle`, `formatSingleInvariant`, `GltfWriter` and the `Gltf*` types. They are still
  exported and work as before, but are no longer API to build an application on. The README lists
  them under "Internal exports".
- **`asset.data` is documented as read-only** (#392): it is one object, shared by every access until
  `asset.release()`.
- The `CorruptError` for a negative or impossibly large offset in a SerializedFile says "byte count"
  instead of "byte offset", as the one for a bundle does (#392).
- **`load()` and `open()` accept a `Uint8Array` from another realm** (#462): one made in a Node `vm`
  context or an iframe was refused as if it were not bytes, while an `ArrayBuffer` from there was
  accepted. It is viewed through this realm's `Uint8Array`, over the same bytes. Other typed arrays
  and `DataView` are still refused with a `TypeError`.
- **`sceneRoots(env)` and `walk(env, root)`** (#403) go through the GameObject hierarchies of the
  loaded scenes and prefabs: the root GameObjects, then each GameObject below one with its
  Transform, components and parent. A cycle, a child listed twice or a hierarchy over 1024 levels
  deep throws a `CorruptError`.
- **Two kinds of small crafted file no longer hang `load()` or exhaust the memory** (#486), whatever
  `maxDecompressedBytes` is. Files that Unity writes load as before.
  - A `UnityWebData` container or a bundle whose files overlap throws a `CorruptError`. Nested, a
    thousand bytes of them made 16 million files. Empty files may still lie anywhere.
  - Type tree nodes that name the same string share it, and a type tree whose strings together take
    more than 8 times their string buffer throws a `CorruptError`. A bundle of 8 kB ended the
    process with an out of memory error.
- **Objects that share bytes are limited** (#496): a SerializedFile whose objects together take more
  than 8 times the file throws a `CorruptError`. Reading the names of 10,000 objects on the same
  bytes, in a file of 400 kB, ended the process with an out of memory error. Objects that share
  fewer bytes are still read, and so is every file Unity writes.
- **Empty objects that share one large type tree are limited** (#510): the objects of a
  SerializedFile may together hold 4 values per byte of the file beyond the 4 per byte of their
  own; reading one past that by its type tree throws a `CorruptError`. The data of 10,000 objects of
  0 bytes, in a file of 373 kB, ended the process with an out of memory error. Every fixture reads
  as before: none of its objects holds any value beyond 4 per byte of its own.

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

### 2.1.0 - Unreleased

- **`DXT3` (BC2) and `BGR24` textures decode** (#333), every mip level included; they used to throw
  `UnsupportedError`. `convertPlain` takes `BGR24` too. `DXT3` is still refused in an Xbox 360 or
  a swizzled Switch texture. AssetStudio decodes neither format; the pixels match UnityPy's.
- **Mip levels past the first of Crunch textures decode** (#347), with `texture2ddecoder-wasm` 1.3.0
  or later; they used to throw `UnsupportedError`. An older decoder unpacks level 0 for every level,
  which throws an `Error` that says so.
- **A Crunch file of another size or format than its texture throws a `CorruptError`** (#489) that
  names both, at every mip level. It used to decode to a scrambled image.
- **Damaged Crunch data throws a `CorruptError`** (#480), with `texture2ddecoder-wasm` 1.3.0 or
  later; it could reject with a `RuntimeError` and make later textures decode wrongly.
- **Dark pixels of `BC6H` textures no longer turn white** (#490), with `texture2ddecoder-wasm` 1.3.0
  or later. This differs from AssetStudio, which has the same defect.
- **`disposeTexture()` releases the WASM decoder and its memory** (#475). It calls the decoder's
  `dispose()`, so this version needs `texture2ddecoder-wasm` 1.3.0 or later. Afterwards
  `decodeImage` and `images` load the decoder again, and the low-level functions need
  `initTexture()` again.
- **A `decodeImage` or `images` with the right `wasmPath` no longer fails with another call's load**
  (#475). When the load it waits for fails, it tries with its own `wasmPath`.
- **The plain formats (RGBA32, RGB565, RHalf, ...) decode without the WASM decoder** (#389).
  `decodeTexture2D`, `decodeSprite`, `decodeCubemap`, `decodeTexture2DArray` and
  `decodeTexture3D` need `initTexture()` only for block-compressed and Crunch formats.
  `decodeImage` and `images` load the WASM at the first texture that needs it, so a browser that
  reads only plain textures does not have to host it. Calling `initTexture()` first still works.
- **PVRTC textures below 2 x 2 blocks (16x8 pixels at 2 bpp, 8x8 at 4 bpp) decode to the right
  pixels** (#441). They are now read as at least 2 x 2 blocks and cropped, as later mip levels
  already were; the pixels match Imagination's own decoder, and differ from AssetStudio's. Image
  data too short for 2 x 2 blocks still decodes as before.
- **`images(env, { onError })` takes a function** (#427), called with the `where` and the `error`
  of each image left out. The default is still `"throw"`.
- **`images()` decodes an atlas once for the sprites that share it** (#389), and merges its alpha
  texture once. It keeps the textures it used last, up to 128 MiB of pixels, until the iteration
  ends. With `decodedTextures` it keeps none itself, as before.
- **`images()` gives the event loop a turn every 8 ms of work** (#389), not before every image,
  which cost a timer's delay per image.
- **`decodeCubemap` finds the mip levels of a Cubemap from before Unity 5.2** (#389), which has
  `m_MipMap` and no `m_MipCount`.
- Needs `unity-asset-reader` 2.1.0 (`OnError`): the peer range is now `^2.1.0`.
- **Three crafted inputs throw `CorruptError` instead of running out of memory** (#376):
  - `decodeTexture2DArray` with a depth the image data cannot hold. An array or Cubemap whose
    slices or faces have no bytes or no pixels is refused too; one of 0 x 0 pixels used to decode
    to empty images.
  - `decodeSprite`'s `tightMesh` with a vertex count past the mesh's data, or a position channel
    of dimension 0.
  - A sprite whose `downscaleMultiplier` makes it larger than 128 times its texture's pixels, or
    gives it a side over 16384 pixels and over the texture's. `decodeSprite`, `decodeImage` and
    `imageInfo` refuse it.
- **`decodeSprite`'s `tightMesh` no longer multiplies a mesh's data by its sub-meshes** (#409):
  sub-meshes with more indices in all than `m_IndexBuffer` holds throw `CorruptError` instead of
  running out of memory, and only the vertices the indices name are read. Sub-meshes may still
  share vertices.
- **ESM consumers under `node16` / `nodenext` resolution get ESM types** (#393). `import`
  resolves to `dist/index.d.mts` and `require()` to `dist/index.d.cts`; both were given one CommonJS
  `index.d.ts`. The exported types are the same.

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

### 2.1.0 - Unreleased

- **New: `readPath(fileOrDir)`** returns the files `loadPath()` would load, as `PathInput[]` (name,
  bytes with split parts merged and gzip unwrapped, number of split parts), without loading them
  (#385). `loadPath(path)` is now `load(readPath(path))` and behaves as before.
- **`loadPath(fileOrDir, { onError })`** (#384): `"skip"` or a function leaves out a file or
  subfolder that cannot be read, instead of failing the whole call. `env.errors` lists what was left
  out, each with its path on disk and the error. The default is still `"throw"`. An `AssetBundle`
  object that cannot be read is left out too, as with `load()` (#433).
- **`loadPath()` and `readPath()` take `maxDecompressedBytes`** (#428), the most bytes one file may
  unpack to, over all its gzip layers and everything `load()` unpacks from it. Pass a low one for
  files you do not trust. A file over it throws an `UnsupportedError` (`kind`
  `"decompressed size"`) that names it, and inflating stops there. gzip had no limit before.
  - The default is 2147483647 bytes, as in core. A file that unpacks to more than that in total, in
    one gzip layer or over all its layers and bundles, used to load and now needs a higher
    `maxDecompressedBytes`.
  - `PathInput` has a new field, `unpackedBytes`: the size of the gzip layers inflated.
- **`readPath()` takes `onError`** (#435), as `loadPath()` does: `"skip"` or a function leaves out a
  file or subfolder that cannot be read. The default is still `"throw"`.
- **A `.resS` or `.resource` file that starts like a gzip file loads** (#384). `loadPath()` tried to
  unwrap it because of two bytes that are asset data. One named `.resS.gz` is still unwrapped.
- **A file of 2 GiB or more throws an `UnsupportedError`** (`kind` `"file size"`) that names the file
  and the limit (#384), instead of Node's error without the name. Every other error names its file
  too.
- **A folder with more than about 120,000 files no longer overflows the stack** (#384).
- **Under Jest, errors keep Node's `code` and `path`** (#488). Its tests run in another realm than
  Node's own errors, so `loadPath()` and `readPath()` replaced those with a plain `Error`.
- Needs `unity-asset-reader` 2.1.0 (`onError`, `isResourceFileName()`, `unpackedBytes`).
- **ESM consumers under `node16` / `nodenext` resolution get ESM types** (#393). `import`
  resolves to `dist/index.d.mts` and `require()` to `dist/index.d.cts`; both were given one CommonJS
  `index.d.ts`. The exported types are the same.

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

### 2.1.0 - Unreleased

- **`meshToGltf(mesh, { materials })`** (#402) gives each submesh a material with a base color
  texture, passed as the bytes of a PNG file (`encodePng()` of `unity-asset-reader-texture` writes
  one) and embedded in the `.glb`.
- **`meshToGltf(mesh, { allUvChannels: true })`** (#402) writes the UV channels past the first too,
  channel `n` as `TEXCOORD_n`.
- Without these options the output is unchanged, byte for byte. `meshToObj()` is unchanged.
- Needs `unity-asset-reader` 2.1.0 (textures and materials in `GltfWriter`): the peer range is now
  `^2.1.0`.
- **`meshToObj()` writes a mesh with a submesh left out** by core's `decodeMesh` (#399): that
  submesh is an empty `g` group and the others keep their own faces. The output for every other
  mesh is unchanged.
- **ESM consumers under `node16` / `nodenext` resolution get ESM types** (#393). `import`
  resolves to `dist/index.d.mts` and `require()` to `dist/index.d.cts`; both were given one CommonJS
  `index.d.ts`. The exported types are the same.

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

### 2.0.1 - Unreleased

- No behavior change: the FSB5 frequency ids are checked against FMOD itself and cite their
  sources (#397). Id 3 stays 12000 Hz.
- **ESM consumers under `node16` / `nodenext` resolution get ESM types** (#393). `import`
  resolves to `dist/index.d.mts` and `require()` to `dist/index.d.cts`; both were given one CommonJS
  `index.d.ts`. The exported types are the same.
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

### 2.1.0 - Unreleased

- **`spineSkeletons(env, { onError })`** (#396): `"skip"` or a function leaves out a skeleton that
  cannot be grouped, instead of failing the whole call. The function gets the error and the file
  and path id of the `SkeletonDataAsset`. The default is still `"throw"`. The option's types come
  from core 2.1.0.
- **New: `SpineAtlas.namedPages`** (#396): the pages the atlas text names, in the text's order,
  each with the texture of that name (without folder and extension, in any case). `pages` is
  unchanged.
  - The atlas text and the names of the page textures are now read during the call, so one that
    cannot be read throws there and not when you first use it.
- **ESM consumers under `node16` / `nodenext` resolution get ESM types** (#393). `import`
  resolves to `dist/index.d.mts` and `require()` to `dist/index.d.cts`; both were given one CommonJS
  `index.d.ts`. The exported types are the same.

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

### 2.1.0 - Unreleased

- **`shaderPrograms(shader)`:** the compiled programs of a shader as data (#390). Per program: its
  sub-shader, pass, stage, platform, tier, type, kind, keywords and bytes, its text (GLSL or Metal
  source, SPIR-V disassembly), the decoded SPIR-V modules, and the `error` of one that has no text,
  such as Direct3D bytecode.
- **`shaderToText(shader, { onError })`** (#390): `"skip"`, or a function called with each failure,
  leaves out only the program or property that cannot be written. The default, `"throw"`, and its
  text do not change. The types are core's `OnError` and `Failure`, new in core 2.1.0.
- **Both take the object's reader** (`asset.reader`) as well as what `read()` returns (#390).
- **A damaged Vulkan program no longer hangs, exhausts memory or throws a `RangeError`** (#377).
  Its text is a `// disassembly error ...` line, as for any program that cannot be disassembled, for:
  - a stage whose SMOL-V header gives a decoded size over 8 times its encoded bytes, more than a
    stage that is not cut off decodes to;
  - types nested more than 1024 deep;
  - instructions that print more than 1,048,576 characters plus 64 per byte of the stage's SPIR-V,
    such as structs that each hold the one before twice, or more than 67,108,864 in any stage.
- **ESM consumers under `node16` / `nodenext` resolution get ESM types** (#393). `import`
  resolves to `dist/index.d.mts` and `require()` to `dist/index.d.cts`; both were given one CommonJS
  `index.d.ts`. The exported types are the same.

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

### 2.0.1 - Unreleased

- **Dense key times and the clip's end past 2^24 frames are AssetStudio's**, in `clipCurves()` and
  `sceneToGltf()`. A frame number was divided by the sample rate in one step. AssetStudio's C# makes
  the `int` a float32 first, which rounds it from 16,777,217 on: a clip of 16,777,221 frames at 24
  per second now ends at 699050.8125 s, not 699050.875 s. Shorter clips are unchanged.
- **`sceneToGltf()` writes a legacy clip's compressed rotation curves** (#484), unpacked as
  AssetStudio's FBX export unpacks them, as `LINEAR` rotation channels. Before, they were left out
  without an error. `clipCurves()` still leaves them out, as AssetStudio's `.anim` does.
- **An unknown binding no longer stops `sceneToGltf()`** (#485): bindings whose curves glTF has no
  channel for are skipped without naming them. Before, one custom property AssetStudio does not know
  threw an `UnsupportedError` and the whole scene was lost. `clipCurves()` still throws it.
- **`sceneToGltf()` writes only the submeshes a statically batched renderer draws** (#482). Before,
  every batched object got the whole combined mesh, moved by its own transform. The mesh is now on a
  node of its own under the static batch root, or at the root of the glTF scene without one. A batch
  root outside the exported hierarchy is an `UnsupportedError`, a submesh the mesh does not have a
  `CorruptError`.
- **`sceneToGltf()` writes the vertices of a mesh once for all renderers that use them alike**
  (#493), with indices of their own. Before, each object of a static batch got a copy of the whole
  combined mesh's vertices.
- **`sceneToGltf()` writes bone weights that sum to 1** (#483), as glTF requires. Weights the Khronos
  validator would refuse are scaled, and a vertex whose weights are all 0 is on its first bone. All
  others are unchanged.
- **`sceneToGltf()` keeps the curves of clips played through an override controller** (#472). Paths
  and blend shapes are now also named from the exported root's own hierarchy, first, as AssetStudio
  does. Before, nodes no loaded `Avatar` names and every blend shape were left out without an error.
  A clip that no loaded `Animator` or `Animation` lists is animated the same way.
  `clipCurves()` is unchanged.
- **Damaged clips and hierarchies end in a typed error** (#378), not in a hang, a `RangeError` or
  curves with missing components:
  - `CorruptError` for a cycle in `m_Father` or `m_Children`, a child listed twice, and a hierarchy
    over 1024 levels deep;
  - `CorruptError` for a key whose time is not finite;
  - `CorruptError` for dense samples or constants that end before their curves do. A Transform curve
    used to lose components without an error;
  - `UnsupportedError` for a humanoid clip of more than 65,536 samples in `sceneToGltf()`.
- **Typed errors instead of a plain `Error`** (#378): `CorruptError` for a curve without a binding,
  a streamed curve without an earlier key, an unknown Transform channel and an object reference
  index outside the clip's table; `UnsupportedError` for a custom property or humanoid muscle number
  AssetStudio does not know (`muscleName()` too).
- Documented: the dense key times leave out `m_DenseClip.m_BeginTime`, as AssetStudio's `.anim`
  does (#378; #412 settles it).
- **Long clips and many clips convert in linear time** (#380), with the same output bit for bit:
  - a glTF channel or humanoid muscle is sampled in one pass over its keys: 20,000 keys take 24 ms
    instead of 2.6 s;
  - streamed curves find their binding and earlier key by index: 120 bones over 1800 frames take
    0.8 s instead of 1.8 s, 4000 bones over 30 frames 0.4 s instead of 16 s;
  - `sceneToGltf()` reads each object once for all its clips, not once per clip.
- **`sceneToGltf()` exports a renderer that lists a bone twice** (#420): entries with equal bind
  poses share one joint, as glTF allows a joint once per skin. Different bind poses throw an
  `UnsupportedError` naming the bone.
- **ESM consumers under `node16` / `nodenext` resolution get ESM types** (#393). `import`
  resolves to `dist/index.d.mts` and `require()` to `dist/index.d.cts`; both were given one CommonJS
  `index.d.ts`. The exported types are the same.
- Internal: the hierarchy walk is core's `walk()` (#403), with the same output and errors, so
  the core peer range rises to the core version that has it.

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

## unity-asset-reader-cli

### 2.0.0 - Unreleased

A major version, because `extract` can now give a script another exit status and other file names:
see the entries marked **Behavior change**.

Needs `unity-asset-reader-node` 2.1.0 (`readPath()`), `unity-asset-reader` 2.1.0
(`sceneRoots()`, `walk()`) and `unity-asset-reader-spine` 2.1.0 (`onError`, `namedPages`).

- **`extract --scene`** (#401) writes each root GameObject as `Scene/<name>.glb`: its hierarchy, its
  meshes and the clips its Animator or legacy Animation plays. A GameObject below it that plays clips
  of its own gets a file too.
- **`extract --spine`** (#401) writes each Spine skeleton to a folder, `Spine/<name>/`: the skeleton
  data, the atlas texts and the pages, under the names the atlas gives them.
- **`extract --type Font,VideoClip` writes the font and video files** (#401), `.ttf` or `.otf` and
  the video's own extension. **Behavior change**: they were written as type tree JSON, which `dump`
  still prints. What `extract` writes without `--type` is the same as before.
- New dependencies (#401): `unity-asset-reader-animation` and `unity-asset-reader-spine`.
- **`--skip-errors`** (#435) makes `ls`, `info`, `extract` and `dump` leave out a file that cannot be
  read, such as a `.zip` in the folder, and go on with the others. Each one is reported on standard
  error with its path and the error, and the exit status is then 1. Without the flag such a file
  still fails the command. `diff` does not take it.
- **A file that unpacks to more than 2147483647 bytes in total is refused** (#428). **Behavior
  change**: gzip had no limit. The error names `maxDecompressedBytes`, an option of `loadPath()`;
  the command line has no flag for it.
- **A closed pipe no longer crashes it** (#385): `ls ... | head -1` stops printing and exits
  quietly, and `diff ... | head` still exits 1 only when the builds differ.
- **`ls` shows a file index and `dump` takes it** (#385): the new last column `FileIndex`
  (`fileIndex` in `--json`) tells files of the same name apart, and `dump --file-index <n>` picks
  one where `--file` cannot.
- **`diff` says where each build holds an asset** (#418), so that rows of same-named files can be
  told apart and passed to `dump`. **Behavior change**: a line has a new column before the fields,
  `old:<file index>/<path id>,new:<file index>/<path id>`, with only the build that has the asset for
  an added or removed one. `--json` has the same as `old` and `new`, `{ fileIndex, pathId }` each.
- **An unknown `--type` class is a usage error** (#385), exit status 2, in `ls` and `extract`. It
  used to match nothing and exit 0.
- **`info` lists the files that were really read** (#385): the whole file for a path to one split
  part, and the sidecars and dependencies found next to a single file. It shows the bundle inside a
  gzip-wrapped file, and counts the objects of two files of the same name separately.
- **`--version` and `help`** (#385).
- **`extract` exits 0 when all it could not write is unsupported** (#386). **Behavior change**: an
  asset the packages refuse by design (`UnsupportedError`: a Direct3D shader, an MPEG clip, a class
  without a converter in a bundle without type trees, a Vorbis clip whose CRC is not in
  `--vorbis-headers`) used to be reported as `failed` with exit status 1. It is now reported as
  `unsupported`, with its own count in the summary line. Any other error still exits 1.
- **`extract` names no longer depend on the order the files are read in** (#386). **Behavior
  change**: every asset of a class that shares its name with another now gets its path id
  (`logo_<path id>.png`), where the first one used to keep `logo.png`. Assets that share the path id
  too get the name of their file as well, before any number.
- **`extract` avoids the device names Windows reserves** (#386). **Behavior change**: an asset named
  `CON` is written as `_CON.txt`, not `CON.txt`.
- **`extract --manifest <file>`** (#386) writes a JSON array with each asset's output file, status,
  class, container path, path id and source file.
- **The help points to `--mesh glb`** (#386) for meshes without UVs or normals, whose `.obj` some
  readers refuse.
- **`extract` shortens a file name over 255 bytes of UTF-8** (#491), such as one of 126 Cyrillic
  letters, which Linux refused, so the asset failed. The file gets the start of the name, the path id
  and the name of its source file. **Behavior change** on a file system that counts characters, not
  bytes, such as NTFS, which took some of these names in full. The new manifest field `name` has the
  asset's full name.
- **A standard output that cannot be written, such as a file on a full disk, is one `error:` line**
  (#491) with exit status 1, or 2 for `diff`. It was a stack trace, or a cut file with exit status 0
  when the disk filled up partway.
- **The tables of `ls` and `diff` escape control characters** (#491): a name with a line break takes
  one row, and terminal sequences are not sent to the terminal. `--json` is unchanged.
- **The reports of `ls`, `extract` and `--skip-errors`, and `info`, escape control characters too**
  (#505), so each report is one line.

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

### 1.3.0 - Unreleased

- **`unpack_crunch` and `unpack_unity_crunch` take a mip level** (#347), by default 0 as before. A
  level the file does not have gives `null`.
- **Damaged Crunch data gives `null` or blocks** (#480). `unpack_crunch` and `unpack_unity_crunch`
  rejected with a `RuntimeError` or a bare number, or logged a line per symbol, for a minute on one
  small file, and good data unpacked wrongly afterwards. A header that does not fit the file is now
  refused before unpacking. If a damaged bit stream stops the unpacker, the module is dropped and
  the next call loads it again, in a browser with the options `initialize()` got. Valid data unpacks
  as before.
- **BC6H endpoints fix** (#490). An endpoint at half its range decoded as the maximum, so dark
  pixels could turn white, and the maximum itself came out slightly low. Other blocks decode as
  before.
- **`dispose()` releases the WASM module and its memory** (#416). The heap one large decode grew
  stayed for the page's lifetime. Calls made before it still finish; afterwards Node.js loads the
  module again at the next decode, and a browser needs `initialize()` again.
- **Data shorter than the image needs decodes to `null`** (#387). The decoders read past its end
  and returned garbage pixels.
- **Concurrent first calls load the module once** (#387). Each one loaded its own copy, and one
  that failed unloaded the module another had loaded.
- **Illegal ASTC blocks decode to magenta**, the format's error colour (#426). The pixels of
  many depended on the blocks decoded before them. A one-colour (void-extent) block with a
  reserved bit clear or invalid extent coordinates used to decode to its colour, and is magenta
  now too. Valid blocks decode as before.
- **A failed `initialize()` no longer ends the Node.js process** (#415). The glue raised an
  unhandled rejection next to the one the caller catches; now the caller can go on and retry.
- **The WASM bindings return their own copy of the output** instead of a view of freed memory, and
  copy input and output in bulk instead of byte by byte (#387).
- **`engines.node` is `^20.19.0 || >=22.12.0`** (#388), the range CI tests. It said `>=14.0.0`,
  but Node.js 18 cannot load the WASM glue, an ES module (`Cannot use 'import.meta' outside a
  module`).
- **The package exports `./wasm/*`** (#388), so a bundler can import `texture2ddecoder.wasm` and
  the glue as URL assets, and `require.resolve()` finds them.
- **Docs:** the snippet `texture2ddecoder-copy-wasm` prints and the `locateFile` example of
  `initialize()` pass the `wasmPath` a browser requires (#388).
- **ESM consumers under `node16` / `nodenext` resolution get ESM types** (#446). `import`
  resolves to `dist/index.d.mts` and `require()` to `dist/index.d.cts`; both were given one CommonJS
  `index.d.ts`, which stays in the package. The exported types are the same.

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
