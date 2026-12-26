# unity-asset-reader

[![npm version](https://img.shields.io/npm/v/unity-asset-reader?logo=npm)](https://www.npmjs.com/package/unity-asset-reader)

Read Unity AssetBundles in JavaScript. An AssetBundle is a file that packs assets of a Unity game:
textures, sounds, meshes, text, script data. Give this package the bytes, and it unpacks the file,
lists every object inside and reads each one into plain JavaScript data.

It is browser-first and runs the same way in browsers, Web Workers and Node.js. It opens these
containers: UnityFS (what current Unity versions write), UnityWeb, UnityRaw, `UnityWebData` and
gzip. It also opens a SerializedFile on its own. That is the file that holds Unity's objects: a
file inside a bundle, or a player build's `.assets` file.

- **Isomorphic: runs anywhere.** It has no `node:*` import and no DOM. Input is a `Uint8Array`,
  or anything `open()` can fetch or read (a URL, a `Response`, a `Blob`).
- **Synchronous parsing.** `load()` returns the unpacked files straight away. Only `open()` is
  `async`, because it fetches or reads the bytes first and unwraps gzip. For big files, see
  [Run it in a Worker](#run-it-in-a-worker).
- **No WASM.** Its only dependency is a small, pure-JS LZMA decompressor,
  [`lzma1`](https://www.npmjs.com/package/lzma1). gzip and zlib use the platform's
  `DecompressionStream`.
- **64-bit values are always `bigint`**, whatever their size (see
  [64-bit values and JSON](#64-bit-values-and-json)).

It is a TypeScript port of [AssetStudio](https://github.com/Razviar/assetstudio), and it is tested
against [UnityPy](https://github.com/K0lb3/UnityPy) on bundles built with our own Unity projects.

| You want to | Install |
|---|---|
| Unpack bundles and read objects: text, scripts' data, raw audio, video and font bytes | `unity-asset-reader` (this package) |
| Get textures and sprites as RGBA pixels, too | add [`unity-asset-reader-texture`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/texture/README.md) |
| Load files and folders from disk in Node.js | add [`unity-asset-reader-node`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/node/README.md) |
| Export meshes as OBJ or glTF | add [`unity-asset-reader-mesh`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/mesh/README.md) |
| Convert audio clips to WAV (or Vorbis clips to Ogg) | add [`unity-asset-reader-audio`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/audio/README.md) |
| Export Spine skeletons (data, atlas, page textures) | add [`unity-asset-reader-spine`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/spine/README.md) |
| Write shaders as AssetStudio's inspection text (GLSL, Metal, SPIR-V) | add [`unity-asset-reader-shader`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/shader/README.md) |
| Decode animation clips into curves, or export an animated scene to glTF (`.glb`) | add [`unity-asset-reader-animation`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/animation/README.md) |

## Install

```bash
npm install unity-asset-reader
```

Types are included. For Node.js versions, CommonJS and bundlers, see
[Requirements](#requirements) and the
[Bundler Guide](https://github.com/fatal10110/unity-asset-reader/blob/main/BUNDLER_GUIDE.md).

## Quick start

Load a bundle, list what is in it, and read the assets you care about:

```ts
import { load, open } from "unity-asset-reader";

const env = load(bundleBytes);                          // a Uint8Array or an ArrayBuffer
const web = await open("https://cdn.example.com/ui.bundle"); // or a URL, Request, Response, Blob / File

for (const asset of env.assets()) {
  console.log(asset.type, asset.name, asset.path); // "TextAsset" "hello" "assets/text/hello.txt"

  switch (asset.type) {
    case "TextAsset":
      console.log(asset.data.text, asset.data.bytes.length); // `data` is a TextAssetFields here
      break;
    case "Texture2D":
      console.log(asset.data.format, asset.data.width, asset.data.mipCount); // a Texture2DFields
      break;
    case "MonoBehaviour":
      console.log(asset.data.script, asset.data.fields); // the MonoScript pointer, the script's fields
      break;
    case "Other":
      console.log(asset.typeName, asset.data); // "Camera" { m_GameObject: {...}, ... } from the type tree
  }
}

const icon = env.get("Assets/UI/Icon.png"); // by the path the asset had in the project
for (const sprite of env.assets("Sprite")) sprite.data.rect; // filtered and typed
```

What the example uses:

- `load()` takes bytes and returns an `Env` at once: the loaded files and their objects. `open()`
  fetches or reads the bytes first, and unwraps a gzip-wrapped file.
- `env.assets()` yields every object as an `Asset`. A `switch (asset.type)` narrows `asset.data`
  to that class's shape.
- A `MonoBehaviour` holds the data of one of the game's own C# scripts. `script` points at the
  `MonoScript` object that names the C# class.
- `"Other"` is every class without a hand-written reader. Its `data` comes from the object's
  **type tree**: a description of each class's fields that Unity stores in the file by default.
- `env.get(path)` finds an asset by the path it had in the Unity project.

## Common tasks

| Task | Section |
|---|---|
| Load | [Load bytes, files or URLs](#load-bytes-files-or-urls), [several files together](#load-several-files-together), [cancel and show progress](#cancel-open-and-show-its-progress) |
| Read | [List and filter assets](#list-and-filter-assets), [read name, path and data](#read-an-assets-name-path-and-data), [find by project path](#find-an-asset-by-its-project-path), [follow a pointer](#follow-a-pointer-to-another-object), [walk a scene or prefab](#walk-a-scene-or-prefab), [write JSON](#64-bit-values-and-json) |
| Handle failures | [Errors](#errors), [skip what cannot be read](#skip-what-cannot-be-read), [limit what a file may unpack to](#limit-what-a-file-may-unpack-to) |
| Work with big files | [Run it in a Worker](#run-it-in-a-worker), [free the data of an asset](#free-the-data-of-an-asset) |
| Go further | [Compare two builds](#compare-two-builds), [read objects at the low level](#read-objects-at-the-low-level) |

### Load bytes, files or URLs

**`load(input, options?)`** takes one file or an array of files. Each file is bytes or
`{ name, data }`.

- A bundle needs no name: its contents carry their own.
- Give loose files (a `.resS`, a `sharedassets0.assets`) their real names, because resources and
  pointers between files are found by name.
- A file without a name is called `input 0`, `input 1`, ... after its place.

**`await open(source, options?)`** gets the bytes first, then calls `load()`. A source, or an array
of them, can be:

- a `string` or `URL`, which is fetched, or a `Request`, which is fetched as it is;
- a `Response`, or a `Blob` / `File`, which is read;
- bytes or `{ name, data }`, which pass through.

A fetched file is named after the last segment of its URL's path (decoded, without the query), and
a `File` keeps its `name`.

To fetch with your own headers or credentials, pass `{ fetch }`:

```js
const env = await open(url, { fetch: (input) => fetch(input, { headers }) });
```

In TypeScript, cast the argument: `fetch(input as string | Request, { headers })`.

**When a download fails**, `open()` rejects with:

| What happened | Error |
|---|---|
| The response is not OK | An `Error` naming the URL and the status |
| The download failed, before or during the body | A `TypeError` naming the URL, with the original error as `cause` |
| An abort or a timeout | Its own `AbortError` or `TimeoutError` |

**gzip files** (a web server's `.gz`) are unwrapped by `open()`, up to 16 layers deep. `load()`
refuses them with an `UnsupportedError`, because the platform inflates gzip asynchronously and
`load()` is synchronous.

- `await gunzip(bytes)` unwraps one yourself.
- The unwrapped file keeps its name. Objects do not find their data in a file still called
  `a.resS.gz`, so pass `{ name: "a.resS", data: await gunzip(bytes) }` instead.
- A file named `.resS` or `.resource` is not unwrapped: it is raw data, whose first bytes can look
  like gzip by chance.

Options of both `load()` and `open()`:

| Option | For |
|---|---|
| `unityVersion` | [Files without a recorded Unity version](#version-stripped-files) |
| `typeTrees` | [Scripts in files built without type trees](#scripts-in-files-built-without-type-trees) |
| `onError` | [Skipping files that cannot be read](#skip-what-cannot-be-read) |
| `maxDecompressedBytes` | [Files you do not trust](#limit-what-a-file-may-unpack-to) |

`open()` also takes `fetch`, `signal` and `onProgress`; the last two are covered
[below](#cancel-open-and-show-its-progress).

### Load several files together

Pass every file in one `load()` call: a bundle and its dependency bundles, or a player build's
`sharedassets0.assets` with its `.resS`. Then pointers between them resolve, and each object
finds its resource files. (A `.resS` or `.resource` file holds bulk data, such as pixels and
sound, for the objects of another file.)

- File names are matched by their last path component, ignoring case, as Unity does.
- To keep two builds apart, load each one with its own `load()`.

In Node.js,
[`unity-asset-reader-node`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/node/README.md)'s
`loadPath()` reads a file with its sidecars, or a whole folder, and calls `load()` for you.

### Cancel `open()` and show its progress

```js
const controller = new AbortController();
cancelButton.onclick = () => controller.abort();

const env = await open(url, {
  signal: controller.signal, // or AbortSignal.timeout(30_000)
  onProgress: ({ step, file, done, total }) => console.log(step, file, done, total),
});
```

**`signal`** ends the call when it aborts. `open()` rejects with the signal's reason, an
`AbortError` by default, whatever [`onError`](#skip-what-cannot-be-read) is.

- It works while files are fetched, read and gzip-inflated. Parsing is synchronous, so it cannot be
  aborted. To stop that too, run `open()` [in a Worker](#run-it-in-a-worker) and terminate the
  Worker.
- Your own `fetch` gets `{ signal }` as a second argument when the source is a URL. Pass it on to
  end the request itself: `(input, init) => fetch(input, { ...init, headers })`. If you do not,
  `open()` still rejects at once and drops the response when it arrives.
- A `Request` is fetched with its own signal, not this one.

**`onProgress`** is called synchronously with one object:

| Field | What |
|---|---|
| `step` | `"fetch"`: bytes of a URL, `Request`, `Response` or `Blob` arrived. `"unpack"`: one of the data blocks a bundle is made of was unpacked |
| `index` | The source's place in the array you passed (0 for a single source) |
| `file` | The file's name |
| `container` | For a nested bundle, the containers it came out of |
| `done`, `total` | Bytes or blocks so far, and in all. `total` is missing while the size of a download is not known: no `Content-Length`, or a compressed response. In a file's last report it equals `done` |

- Bytes you pass in are not reported as fetched, and inflating gzip is not reported.
- A bundle that is one block, as LZMA bundles usually are, is reported once, when it is done.
- Blocks are unpacked in the synchronous part, so a page can only show them when `open()` runs in a
  Worker that posts them.
- If your function throws, `open()` rejects with what it threw, whatever `onError` is.
- For a compressed download from another origin, `total` can be the compressed size, and is then
  missing once `done` is past it. The browser hides `Content-Encoding` from the page, so `open()`
  cannot tell. The server can show it: `Access-Control-Expose-Headers: Content-Encoding`.

### List and filter assets

**`env.assets(...types)`** yields every object as an `Asset`, or only those of the types you name:
`env.assets("Texture2D", "Sprite")`. Listing reads no object data.

| Member | What |
|---|---|
| `type` | The class name, for the classes with a hand-written reader (see [Classes](#classes)), and `"Other"` for the rest. A `switch` on it narrows `data` |
| `typeName`, `classId` | The class name and Unity's number for it, for every class |
| `name`, `path`, `data` | What the asset is called, where it was in the project, and its contents: see [below](#read-an-assets-name-path-and-data) |
| `pathId`, `file` | The object's id (a `bigint`), unique within its file, and the name of that file |
| `byteSize` | The size of the object in its file. Data in a `.resS` is not counted |
| `release()` | [Frees `data`](#free-the-data-of-an-asset) |
| `reader`, `env` | The [low-level reader](#read-objects-at-the-low-level) of the object, and the `env` that loaded it |

To turn an asset into something else, pass it to a function, such as `decodeImage(asset)` of
`unity-asset-reader-texture`.

### Read an asset's name, path and data

`name`, `path` and `data` are read when you first use them, then kept.

- **`name`** is the asset's name (Unity's `m_Name`), or `""` when there is none. Without type trees
  it is also `""` for a class whose name this library cannot locate. A `Shader`'s name is the one in
  its source (`"UAR/ShaderFixture"`); getting it reads the whole shader.
- **`path`** is the asset's path in the Unity project, in lower case, as a loaded bundle lists it
  (the `m_Container` of its `AssetBundle` object). It is `undefined` when no bundle lists the asset.
- **`data`** is the asset's contents. [Classes](#classes) lists the main fields per class. For
  `"Other"`, it is what the type tree holds, under Unity's own field names.

A read that fails throws when you access it, with the file, class and path id in the message. It is
tried again on the next access.

**Treat `data` as read-only.** Every access returns the same object, so a change to it shows in all
of them; [`asset.release()`](#free-the-data-of-an-asset) gives you a fresh one. Its byte arrays are
views into the loaded file. Copy one before writing into it, because `release()` does not undo such
a write.

**Field names** in `data` are camelCase, without Unity's `m_` prefix: `width` for `m_Width`,
`format` for `m_TextureFormat`. Each field's JSDoc names the Unity field it comes from, so the Unity
documentation still applies.

- Pointers keep their raw form, `{ m_FileID, m_PathID }`. Follow them with
  [`env.resolve`](#follow-a-pointer-to-another-object).
- A field that only some Unity versions have is optional.

### Find an asset by its project path

**`env.get(path)`** finds the asset a project path names, or gives `undefined`. Unity stores those
paths in lower case, and the lookup ignores case. A path that lists several assets (a texture and
its sprites) gives the first one; filter `env.assets()` by `path` for the rest.

### Follow a pointer to another object

Objects point at each other with a `PPtr` (`{ m_FileID, m_PathID }`), for example a material at its
shader. **`env.resolve(pptr, obj)`** follows one. Its second argument is the reader of the object
that holds the pointer:

```ts
import { classIdName } from "unity-asset-reader";

for (const material of env.assets("Material")) {
  const result = env.resolve(material.data.shader, material.reader);
  if (result.status === "found") console.log(material.name, classIdName(result.object.type));
  else if (result.status === "fileNotLoaded") console.log("load", result.fileName, "too");
}
```

A pointer that leads nowhere is a result, not an exception:

| `status` | Meaning |
|---|---|
| `"found"` | `object` is what it points at |
| `"null"` | It points at nothing |
| `"fileNotLoaded"` | It leads into the file `fileName`, which you did not load |
| `"objectNotFound"` | The file `fileName` is loaded but has no such object |
| `"fileIdOutOfRange"` | It names a file its own file does not list |

`resolveOrThrow()` is the variant for a pointer that must lead somewhere (see
[Loading](#loading)).

### Walk a scene or prefab

A Unity scene or prefab is a tree of GameObjects. **`sceneRoots(env)`** lists the GameObjects at the
top of every loaded tree, and **`walk(env, root)`** goes through one, a parent before its children:

```ts
import { sceneRoots, walk, classIdName, type GameObject } from "unity-asset-reader";

for (const root of sceneRoots(env)) {
  for (const { gameObject, components } of walk(env, root)) {
    const { m_Name } = gameObject.read<GameObject>();
    console.log(m_Name, components.map((c) => classIdName(c.type)));
  }
}
```

- Each node also has its `transform` (the component with its position and children) and its `parent`
  node.
- A child or component whose object is not loaded is left out.
- A cycle, a child listed twice or more than 1024 levels throws a `CorruptError`.

### 64-bit values and JSON

Every 64-bit integer is a `bigint`: path ids (`asset.pathId`, `m_PathID`), and every `SInt64` /
`UInt64` field a type tree holds. That is so even when the value is small, so a field's type never
depends on its value. File offsets and sizes are plain `number`s.

`JSON.stringify` throws on a `bigint`. Pass a replacer that writes it as a decimal string:

```js
/** JSON.stringify replacer: bigint -> decimal string, bytes -> hex. */
function unityJsonReplacer(_key, value) {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) {
    return Array.from(value, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return value;
}

JSON.stringify(asset.data, unityJsonReplacer, 2);
```

- The `Uint8Array` branch is optional. Without it, a byte array becomes `{"0":…,"1":…}`.
- JSON has no `NaN`, `Infinity` or `-0`. `JSON.stringify` writes `null`, `null` and `0` for float
  fields that hold them.

### Errors

Every error says where the problem is: the containers, the file and, for an asset, its class and
path id (`a.bundle: CAB-1a2b…: Texture2D -2966962111441417370: ...`). `CAB-<hash>` is how Unity
names the files inside a bundle.

Three error classes let you tell the cases apart:

| Class | Meaning | Useful fields |
|---|---|---|
| `UnsupportedError` | The input is well-formed, but uses something this library does not read: a compression type, a container, a format or Unity version. Also an input that unpacks to more than [the limit](#limit-what-a-file-may-unpack-to) | `kind` (`"compression type"`, `"container"`, `"Unity version"`, `"decompressed size"`, ...), `found` |
| `CorruptError` | The input does not hold together: it is truncated, or a size disagrees with its header | |
| `ResourceNotFoundError` | The object needs a file you did not pass to `load()`: the `.resS` / `.resource` file with its data, or, from `resolveOrThrow()`, the SerializedFile a pointer leads into. Load that file too | `path`, `fileName` |

For a pointer into another bundle, `fileName` is a `CAB-<hash>` name, which does not tell you which
bundle to load. The message therefore ends with the names of the bundles the pointing one declares
as dependencies, when it declares any. `asset.data.dependencies` of its `AssetBundle` asset has the
same list.

Nothing returns partial or garbage data without an error, unless you ask for it with `onError`.

### Skip what cannot be read

By default one damaged file makes `env.assets()` throw for all the files loaded with it. Pass
`onError` to leave that file out and go on with the rest. **`env.errors`** lists what was left out:

```js
const env = load(files, { onError: "skip" });
for (const asset of env.assets("Texture2D")) console.log(asset.name);
for (const { where, error } of env.errors) {
  console.warn(where.container ?? "", where.file, error.message);
}
```

| `onError` | An item that fails |
|---|---|
| `"throw"` (the default) | Its error is thrown |
| `"skip"` | Is left out |
| a function | Is left out, and the function is called with `{ where, error }` |

`where` has the `file`, `container`, `pathId` and `part` of the item, as far as they apply.
`error` is what `"throw"` would throw.

**With `load()` and `open()`**, an item is a file, or an `AssetBundle` object (the bundle's own list
of project paths). Files are parsed only when first needed, so some failures show up after `load()`
returned:

| What failed | When it is reported | What you still have |
|---|---|---|
| An input or a nested container that cannot be fetched, read or unpacked | Before `load()` or `open()` returns | Nothing of it |
| A SerializedFile that does not parse | At the first use of its objects: `env.assets()`, `env.objects`, `env.errors`, ... | Its bytes in `env.files`, but no objects |
| An `AssetBundle` object that cannot be read | At the first `env.get()`, `asset.path` or `env.errors` | All objects. An asset only it lists has no `path`, and `env.get()` does not find it |

- `env.errors` is complete whenever you read it: reading it first parses every file and reads every
  `AssetBundle` object. What your function has collected is complete only after that.
- Do not use the `env` inside the function.
- `onError` does not cover reading a single object. `asset.data` and `obj.read()` still throw, and
  `env.errors` does not list what they throw.

**[`diff()`](#compare-two-builds)** takes `onError` too, and leaves out an asset it cannot compare.

**`decodeMesh()`** leaves out a submesh (a mesh part with its own material). `asset.data` throws for
a mesh when one of its submeshes is made of lines or points, or has damaged indices. `decodeMesh`
still gives you the vertices and the other submeshes:

```ts
import { decodeMesh, load } from "unity-asset-reader";

for (const asset of load(bytes).assets("Mesh")) {
  const mesh = decodeMesh(asset.reader, {
    onError: ({ where, error }) =>
      console.warn(asset.name, "submesh", where.part?.index, error.message),
  });
  // indices[i] belongs to m_SubMeshes[i]; a submesh left out is empty.
  console.log(mesh.vertexCount, mesh.indices.map((part) => part.length / 3));
}
```

### Limit what a file may unpack to

A crafted file of a hundred bytes can claim to unpack to gigabytes, which would block the thread and
fill the memory. For files you do not trust, set a limit that fits the files you expect:

```js
const env = await open(file, { maxDecompressedBytes: 256 * 1024 * 1024 }); // 256 MiB
```

An input that unpacks to more throws an `UnsupportedError` whose `kind` is `"decompressed size"`, or
is left out if [`onError`](#skip-what-cannot-be-read) says so. The default limit is 2147483647 bytes
(2 GiB - 1).

**What counts.** The limit applies to each input on its own. It adds up everything unpacked from it:
each gzip layer and each bundle, nested ones included, compressed or not. There is no limit on
several inputs together.

**What it does not cover: the memory that reading objects takes.** The built-in checks below keep it
in proportion to the file, but the `asset.data` of all assets of a crafted file can still take
about a thousand times the file's size. So with files you do not trust, also:

- call [`asset.release()`](#free-the-data-of-an-asset) after each asset, to hold the data of one at
  a time;
- run the reader [in a Worker](#run-it-in-a-worker), which you can terminate.

**The limit does not make paths safe.** The `path` of an entry in `env.files` is the name the file
records, unchecked. A crafted one, such as `../../evil`, can lead outside your folder, so replace
the unsafe parts [before you write to it](#write-the-unpacked-files-to-disk).

**Built-in checks.** Some crafted files are refused whatever the limit is. Unity does not write
overlapping files or objects, and no object in our Unity-built test bundles comes near the value
limits. These throw a `CorruptError`:

| What | When |
|---|---|
| Files in one bundle or `UnityWebData` container | They overlap (empty ones may) |
| Objects of one SerializedFile | They share bytes, and together take more than 8 times the file |
| Field names and types of a type tree | Together they take more than 8 times the text stored for them |
| Type trees of a Unity 6000.7 file | Putting the parts they share in place copies more than 4194304 nodes for all files of one input. Or a part is missing, stored twice or inside itself |
| One object, read by its type tree | It holds more values than 4 per byte of its data, plus one per type tree node, plus 1024. Or its values nest more than 256 deep |
| All objects of a file, read by their type trees | Beyond 4 values per byte of their own data, they together hold more than 4 per byte of the file. Or they hold more than 8 per byte of the file in all, which only objects that share bytes can |

Containers nested more than 16 levels deep throw an `UnsupportedError`.

**Details:**

- A limit above the default helps only an input that holds several bundles or gzip layers: one
  bundle still unpacks to at most 2147483647 bytes.
- `gunzip()`, `unzlib()` and `readBundle()`, called directly, do not take the option.
- If you unpack a file yourself before `load()`, pass how many bytes that took as the input's
  `unpackedBytes` (`{ name, data, unpackedBytes }`), and they count too.

### Free the data of an asset

`asset.data` stays in memory as long as the `env` does. To go through many assets without holding
the data of all of them, call **`asset.release()`** when you are done with one:

```js
for (const asset of env.assets("Mesh")) {
  console.log(asset.name, asset.data.vertexCount);
  asset.release();
}
```

- The next `asset.data` reads the object again and returns a new object.
- What `asset.data` returned before stays valid; its memory is freed once your code drops it too.
- `name` and `path` stay kept.
- The bytes of the loaded files stay in memory. Drop the `env` to free them.

### Run it in a Worker

Parsing is synchronous, so a big bundle blocks the thread it runs on until it is done. In a
browser, run the reader in a Web Worker that keeps the `Env` and answers messages with plain data.

[`examples/cdn-worker.js`](https://github.com/fatal10110/unity-asset-reader/blob/main/examples/cdn-worker.js)
is such a Worker, made to be copied. After a `load` message with the files, it answers three others:

| Message | Answer |
|---|---|
| `list` | A row per asset: its index, type, name, path, path id and size |
| `get` | One asset's `data`, by index or by its path in the project |
| `decode` | The RGBA pixels of a Texture2D or Sprite, decoded by `unity-asset-reader-texture` |

A smaller Worker of the same kind, with progress and a way to cancel:

```js
// reader.worker.js (a module Worker)
import { open } from "unity-asset-reader";
import { decodeImage, initTexture } from "unity-asset-reader-texture";

const ready = initTexture({ wasmPath: "/wasm" });
let assets = [];
let loading;

const handlers = {
  async load({ id, sources }) {
    loading = new AbortController();
    const onProgress = (progress) => self.postMessage({ id, progress });
    const env = await open(sources, { signal: loading.signal, onProgress });
    assets = [...env.assets()];
    return { result: assets.length };
  },
  cancel: () => ({ result: loading?.abort() }),
  list: () => ({ result: assets.map(({ typeName, name, path }) => ({ typeName, name, path })) }),
  async decode({ index }) {
    await ready;
    const { rgba, width, height } = await decodeImage(assets[index]);
    return { result: { rgba, width, height }, transfer: [rgba.buffer] }; // move, do not copy
  },
};

self.onmessage = async ({ data: message }) => {
  try {
    const { result, transfer = [] } = await handlers[message.type](message);
    self.postMessage({ id: message.id, result }, transfer);
  } catch (error) {
    self.postMessage({ id: message.id, error: `${error.name}: ${error.message}` });
  }
};
```

```js
// page
const worker = new Worker(new URL("./reader.worker.js", import.meta.url), { type: "module" });
worker.onmessage = ({ data: { id, progress, result, error } }) => { /* ... */ };
worker.postMessage({ id: 1, type: "load", sources: [file] }); // a File, a URL string, { name, data }
```

- **Copy byte arrays before you post them.** The arrays in `asset.data` and `env.files` are views
  into the whole unpacked bundle. Posting one sends all of it, and transferring its buffer takes the
  bundle away from the `Env`. Post `new Uint8Array(bytes)` and transfer that copy's `buffer`.
  Decoded pixels are not part of the bundle, so they need no copy.
- To send bytes to the Worker, transfer their buffer:
  `worker.postMessage({ ..., sources: [{ name, data }] }, [data])`.
- `cancel` arrives while files are fetched, not while they are parsed. `worker.terminate()` stops
  parsing too; then start a new Worker.
- An `Env`, an `Asset` or an `ObjectReader` cannot be posted. A `bigint` can.
- [`examples/cdn.html`](https://github.com/fatal10110/unity-asset-reader/blob/main/examples/cdn.html)
  is a complete page around `cdn-worker.js`, with no bundler.
- The [Bundler Guide](https://github.com/fatal10110/unity-asset-reader/blob/main/BUNDLER_GUIDE.md)
  has the setup for Vite and Next.js.

### Compare two builds

**`diff(oldEnv, newEnv)`** lists the assets one build added, removed or modified against another,
for a CI check on an asset pipeline or a patch-size estimate. Assets that did not change are left
out.

```ts
import { diff, load } from "unity-asset-reader";

for (const e of diff(load(oldFiles), load(newFiles))) {
  console.log(e.change, e.type, e.path ?? `${e.file} ${e.pathId}`, e.sizeDelta, e.fields);
}
// modified Texture2D assets/ui/star.png 2048 [ "m_Width", "m_CompleteImageSize", "m_TextureFormat", "m_StreamData" ]
// added Texture2D assets/ui/moon.png 1216 undefined
```

**What each entry holds:**

| Field | What |
|---|---|
| `change` | `"added"`, `"removed"` or `"modified"` |
| `type`, `name`, `path`, `file`, `pathId` | Which asset it is, as in [`Asset`](#list-and-filter-assets) |
| `sizeDelta` | The bytes of the object and of its data in a `.resS` or `.resource` file, new less old |
| `fields` | For a modified asset with a type tree on both sides, the top-level fields that differ, under Unity's names. `m_StreamData` is listed when the bytes in the `.resS` differ. Empty when only bytes no field shows differ, such as padding |
| `before`, `after` | The two `Asset`s |

**How assets are matched.** First by project path, class and name. The rest match by class, path id
and bundle name, so a bundle whose `CAB-<hash>` changed still matches. Where there is no bundle
name, the file name is used.

**What counts as modified.** The object's bytes differ, or the bytes of its data in the `.resS` or
`.resource` file do. A texture whose data only moved within its `.resS` is not modified.

**An asset that cannot be compared** throws, naming its file, class and path id: its `.resS` was not
loaded, or its data is damaged. So load each build with its `.resS` files. To compare the rest, pass
[`onError`](#skip-what-cannot-be-read):

```ts
const entries = diff(oldEnv, newEnv, {
  onError: ({ error }) => console.warn("not compared:", error.message),
});
```

- Prefer a function over `"skip"`: an asset left out is in no entry, just like an unchanged one, so
  only the function tells you which were not compared.
- An `AssetBundle` object that cannot be read still throws, because assets are matched by the paths
  it lists.
- If `load()` left out a file under its own `onError`, that file's assets are listed as added or
  removed. Check `env.errors` of both builds first.

### Read objects at the low level

Below `env.assets()` sit the unpacked files and the raw objects themselves:

```ts
import { load, ClassID, classIdName, textAssetString, type TextAsset } from "unity-asset-reader";

// Pass the bundle, plus any .resS / .resource files that sit next to it.
const env = load([{ name: "characters.bundle", data: bundleBytes }]);

// 1. Unpack: every file inside, byte for byte.
for (const { path, data } of env.files) {
  console.log(path, data.length); // "CAB-1a2b…" 4580, "CAB-1a2b….resS" 64
}

// 2. Read objects.
for (const obj of env.objects) {
  console.log(classIdName(obj.type), obj.pathId); // "TextAsset" -2966962111441417370n

  if (obj.type === ClassID.TextAsset) {
    console.log(textAssetString(obj.read<TextAsset>()));
  }
}
```

**`env.files`** lists every file after unpacking, which is all you need to just unpack a bundle.
Nested containers are opened too, such as a bundle inside a `UnityWebData` file. Each `path` is the
name the file records, unchecked:
[make it safe](#write-the-unpacked-files-to-disk) before you use it on disk.

**`env.objects`** lists every object of every SerializedFile in `env.files`.

- `load()` does not parse those files. That happens the first time you use the objects, so a file
  this library cannot parse does not stop you from unpacking.
- The array is yours: sorting or emptying it does not change what `env.assets()`, `env.get()` and
  `env.resolve()` give. Functions of the feature packages that go through `env.objects` do see the
  change, so sort a copy if you call them too.

**`obj.read()`** reads an object with the class reader for its class, if there is one (see
[Classes](#classes)). Otherwise it reads the object's type tree.

- It keeps Unity's field names (`m_Width`). The `toXFields` functions
  (`toTexture2DFields(obj.read())`, ...) turn its result into the shape of `asset.data`.
- The result type is the union `ObjectData`. Narrow it yourself after checking `obj.type`, for
  example `obj.read<TextAsset>()`. Nothing checks it at run time.

**`obj.readTypeTree()`** reads any object into a plain JS object by walking its type tree. That
works for every class, including your own `MonoBehaviour` / `ScriptableObject` fields, as long as
the bundle was built with type trees (the Unity default) or you [supply your scripts' type
trees](#scripts-in-files-built-without-type-trees).

**`env.readResource(ref, obj)`** reads data that an object keeps in a `.resS` / `.resource` file.
You rarely need it: `obj.read()` already does that for textures (`imageData`), `AudioClip`
(`audioData`), `VideoClip` (`videoData`) and the vertices of a `Mesh`.

**Returned bytes are views** into your input or into the unpacked data, never copies. A small view
keeps its whole buffer alive. To keep a small piece and let the rest be garbage-collected, copy it
with `new Uint8Array(data)`. (`data.slice()` does not copy when your input was a Node `Buffer`.) The
one exception is input in shared memory (a `Uint8Array` over a `SharedArrayBuffer`): it is copied
once when it comes in, because browsers do not decode text or inflate gzip there.

### Write the unpacked files to disk

The `path` of an entry in `env.files` comes from the file, and `load()` does not change it, because
references between files are matched by it. In a crafted file it can hold `../`, start with `/`, or
name a Windows drive (`C:\...`). Replace those parts, and then `join()` it to your folder. In Node.js:

```js
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** A path from a bundle as a relative path that cannot leave the folder it is joined to. */
function safePath(path) {
  return path
    .replaceAll("..", "_") // no way up
    .replace(/[\\:*?"<>|\x00-\x1f]/g, "_") // no drive letter or "\", nothing Windows refuses
    // A name Windows reserves for a device, such as CON or NUL.txt
    .replace(/(?<![^/])(con|prn|aux|nul|(com|lpt)[\d¹²³]|con(in|out)\$)(?= *([./]|$))/gi, "_$1");
}

for (const { path, data } of env.files) {
  const file = join("out", safePath(path)); // join(), not resolve(): "/etc/x" gives out/etc/x
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}
```

Two files can have the same path; the later one then overwrites the earlier one here.

## Supported

What this package reads: containers and compression, classes, Unity versions and
version-stripped files.

In the "Tested on" and "Fixture" columns:

- "fixture" means a bundle built by the Unity editor
  ([`fixtures/`](https://github.com/fatal10110/unity-asset-reader/blob/main/fixtures/README.md));
- "generated" means a container written by UnityPy's bundle writer around made-up bytes;
- "unit test" means a hand-written byte layout in this package's tests.

### Containers and compression

| Input | Support | Tested on |
|---|---|---|
| UnityFS | Formats 6 to 9. Blocks info at the end (flag `0x80`), 2019.4+ block padding (flag `0x200`), the 16-byte header padding of format 7 and of 2019.4.15+ format 6 | Fixtures (formats 7 to 9), generated (format 6) |
| UnityWeb, UnityRaw (legacy web player bundles) | The old level layout and the format 6 archive layout, LZMA-compressed (UnityWeb) or not (UnityRaw) | Generated (formats 2 and 3), unit tests (formats 4 and 6) |
| `UnityWebData1.0` (WebGL `.data`) | Yes, and a bundle inside it is opened too | Generated |
| A gzip-wrapped file | Unwrapped by `open()`, then opened as whatever is inside; `load()` refuses it | Generated |
| A brotli-compressed file (WebGL `.data.br`) | Unwrapped by [`unity-asset-reader-node`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/node/README.md)'s `loadPath()`; `load()` and `open()` refuse it | Unit tests of `-node` |
| A loose SerializedFile (`.assets`, `level0`, `globalgamemanagers`) | Yes | Fixtures' SerializedFile nodes, read on their own |
| `.resS` / `.resource` resource files, loose or bundle nodes | Yes: `Texture2D`, `Cubemap`, `CubemapArray`, `Texture2DArray`, `Texture3D`, `Mesh`, `AudioClip` and `VideoClip` read their data from them | Fixtures |
| Split files (`.split0`, `.split1`, ...) | Pass the joined file to `load()`; [`unity-asset-reader-node`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/node/README.md)'s `loadPath()` joins them | Unit tests of `-node` |
| Bundle block compression | None, LZMA, LZ4, LZ4HC (LZ4HC blocks decode as LZ4) | Fixtures (none, LZMA, LZ4), generated |
| SerializedFile format versions | 2 to 23, little- and big-endian. See [Unity versions](#unity-versions) | Fixtures (21, 22, 23), unit tests (6, 8, 15; format-23 blob validation) |

### Classes

`obj.readTypeTree()` reads **any class** from a file with type trees. For the classes below there is
also a hand-written reader, a *class reader*, which `asset.data` and `obj.read()` use. Class readers
also work on bundles built without type trees (`BuildAssetBundleOptions.DisableWriteTypeTree`).

How to read the table:

- **Main fields of `asset.data`** is a selection. The JSDoc of each type, given in brackets after
  the class, has every field with its Unity name.
- **From** is the first Unity version whose layout the reader knows. It refuses an older file with
  an `UnsupportedError`. `Texture2D` has no floor: it reads any older version with its oldest
  layout. Unity 2019.1 is the oldest version this project supports; layouts before that are covered
  by unit tests, not by bundles.
- **Fixture** lists the Unity versions whose bundles the reader is tested on. "Yes" is 2019.4,
  2020.3, 2022.3 and 6000.3.

| Class | Main fields of `asset.data` | From | Fixture |
|---|---|---|---|
| `AssetBundle` (`AssetBundleFields`) | `container`: asset path to object, the bundle's table of contents; `preloadTable`, `dependencies` | 3.4 | Yes |
| `TextAsset` (`TextAssetFields`) | `bytes`: the file as stored; `text`: those bytes decoded as UTF-8 (on first use) | 3.4 | Yes |
| `MonoBehaviour` (`MonoBehaviourFields`) | `script` (the `MonoScript` pointer), `gameObject`, `enabled`, `name`, and `fields`: every field of the script, with a type tree only, the file's own or [a supplied one](#scripts-in-files-built-without-type-trees) | Any | Yes |
| `MonoScript` (`MonoScriptFields`) | `className`, `namespace`, `assemblyName` | 3.4 | Yes |
| `Material` (`MaterialFields`) | `shader` pointer, keywords, and `savedProperties`: `texEnvs` (texture slots), `floats`, `ints`, `colors` | 3.4 | Yes |
| `Shader` (`ShaderFields`) | `parsedForm`: the parsed ShaderLab (`name`, properties, sub-shaders, passes, render state, keywords, each variant's parameters); `platforms` and `compressedBlob`: every platform's compiled programs, LZ4-compressed, not decoded | 2019.1 | 2019.4, 2020.3, 2022.3, 6000.3.26f1, 6000.6 |
| `Texture2D` (`Texture2DFields`) | `width`, `height`, `format` (a `TextureFormat`), `mipCount`, `textureSettings`, `platform` and `imageData`, still encoded (inline or from the `.resS`). Decode it with [`unity-asset-reader-texture`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/texture/README.md) | Any (gates from 2.6; tested from 3.4) | Yes |
| `Cubemap` (`CubemapFields`) | The `Texture2D` fields of its six faces (`imageData` holds each face with its own mip levels, one after the other) and `sourceTextures`. Decode it with [`unity-asset-reader-texture`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/texture/README.md) | 2019.1 | 2019.4, 2020.3, 2022.3, 6000.3, 6000.6 |
| `Texture2DArray` (`Texture2DArrayFields`) | `width`, `height`, `depth` (the slice count), `format` (a `GraphicsFormat`; `textureFormatOfGraphicsFormat` maps it), `mipCount`, `colorSpace`, `textureSettings`, `platform` and `imageData`: each slice with its own mip levels, still encoded | 2019.1 | 2019.4, 2020.3, 2022.3, 6000.3, 6000.6 |
| `Texture3D` (`Texture3DFields`) | The same fields as `Texture2DArray`; `depth` is the depth of level 0, and `imageData` holds the levels one after the other, level `n` `max(1, depth >> n)` slices deep | 2019.1 | 2019.4, 2020.3, 2022.3, 6000.3, 6000.6 |
| `CubemapArray` (`CubemapArrayFields`) | `width` (the faces are square), `cubemapCount`, and the other fields of `Texture2DArray` but no `height` or `depth`; `imageData` holds cube after cube, each as its six faces, each face with its own mip levels | 2019.1 | 2022.3, 6000.3 |
| `Sprite` (`SpriteFields`) | `rect`, `pivot`, `border`, `pixelsToUnits`, `renderData` (texture area and mesh). Cut it out with `unity-asset-reader-texture` | 4.3 | 2019.4, 2022.3, 6000.3, 6000.6 |
| `SpriteAtlas` (`SpriteAtlasFields`) | `renderDataMap`; before 6000.6 also `packedSprites`, from 6000.6 each entry holds its sprite instead (`spriteInstanceData`: name, rect, pivot, border, mesh) | 2017.1 | 2019.4, 2022.3, 6000.3, 6000.6 |
| `AudioClip` (`AudioClipFields`) | `channels`, `frequency`, `length`, `compressionFormat` and `audioData`: the sound bank as stored (usually FSB5), not decoded | 3.4 | Yes |
| `VideoClip` (`VideoClipFields`) | `width`, `height`, `frameRate`, `frameCount` and `videoData`: the video file as imported (e.g. WebM, MP4), not decoded | 5.6 | Yes |
| `Font` (`FontFields`) | `fontData`: the TrueType/OpenType file; `fontNames`, `fontSize`, `characterRects` | 3.4 | Yes |
| `MovieTexture` (`MovieTextureFields`) | `movieData` (the Ogg Theora file), `loop`, `audioClip` | 3.4 | No, unit tests only |
| `Mesh` (`MeshFields`) | `subMeshes`, the raw `vertexData`, `compressedMesh` and `indexBuffer`, and the same data decoded: `vertexCount`, `vertices`, `normals`, `tangents`, `colors`, `uv` (UV0 to UV7), `skin` (bone weights) and `indices` (each submesh's triangles). `indices` include each submesh's `baseVertex`, which AssetStudio leaves out | 2019.1 | Yes |
| `Avatar` (`AvatarFields`) | `avatar`: the runtime avatar (skeletons, poses, the humanoid part with its bones, hands and muscle setup); `tos` (path hash to transform path); `humanDescription`: the bones and settings it was built from | 2019.1 | Yes, and 6000.6 |
| `AnimatorController` (`AnimatorControllerFields`) | `controller`: layers (with their masks), state machines (states, transitions with their conditions, blend trees, entry and exit selectors) and parameters with their defaults; `tos` (name hash to name), `animationClips`, `stateMachineBehaviours` | 2019.1 | Yes, and 6000.6 |
| `Animator` (`AnimatorFields`) | `avatar`, `controller` (pointers), `gameObject`, `enabled`, `cullingMode`, `updateMode`, `applyRootMotion` and the other flags | 2019.1 | Yes, and 6000.6 |
| `AnimatorOverrideController` (`AnimatorOverrideControllerFields`) | `controller`, and `clips`: each original clip with the clip that overrides it | 2019.1 | Yes, and 6000.6 |
| `AnimationClip` (`AnimationClipFields`) | `legacy`; a legacy clip's curves (`positionCurves`, `rotationCurves`, `eulerCurves`, `scaleCurves`, `floatCurves`, `pptrCurves`); a Mecanim clip's (one for an `Animator`) `muscleClip` (its streamed, dense and constant parts, raw, and its loop settings) and `clipBindingConstant` (what each curve animates); `sampleRate`, `wrapMode`, `events` | 2019.1 | Yes, and 6000.6 |
| `Animation` (`AnimationFields`) | A legacy `Animation` component: `clip` (the default one) and `clips` (pointers), `gameObject`, `enabled`, `wrapMode`, `playAutomatically`, `animatePhysics`, `cullingType`, `updateMode` (2023.1+) | 2019.1 | Yes, and 6000.6 |
| `GameObject` (`GameObjectFields`) | `component` (each `{ component }` pointer, the `Transform` first), `layer`, `name`, `tag`, `isActive` | 2019.1 | Yes, and 6000.6 |
| `Transform` (`TransformFields`) | `gameObject`, `localRotation`, `localPosition`, `localScale`, `children`, `father` (pointers to the parent and child `Transform`s) | 2019.1 | Yes, and 6000.6 |
| `RectTransform` (`RectTransformFields`) | A UI element's `Transform`: the `Transform` fields, then `anchorMin`, `anchorMax`, `anchoredPosition`, `sizeDelta`, `pivot` | 2019.1 | Yes, and 6000.6 |
| `MeshFilter` (`MeshFilterFields`) | `gameObject`, `mesh` | 2019.1 | Yes, and 6000.6 |
| `MeshRenderer` (`MeshRendererFields`) | `materials`, `gameObject`, `enabled`, the shadow, probe, lightmap and sorting settings, `additionalVertexStreams` | 2019.1 | Yes, and 6000.6 |
| `SkinnedMeshRenderer` (`SkinnedMeshRendererFields`) | `mesh`, `bones`, `rootBone`, `blendShapeWeights`, `aabb`, `quality`, and the renderer fields as `MeshRenderer` | 2019.1 | Yes, and 6000.6 |

- The animation classes keep their raw arrays: curves and muscle values are not decoded here.
  [`unity-asset-reader-animation`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/animation/README.md)'s
  `clipCurves()` decodes them.
- Every other class (`Camera`, `Light`, `Canvas`, ...) comes from its type tree. In a bundle
  without type trees, `asset.data` and `obj.read()` throw `UnsupportedError` for them.
- The class readers are for player builds. See [Not supported](#not-supported) for files written for
  the editor.

### Unity versions

- **Newer than 6000.7:** the class readers use the newest layout they know.
- **`readTypeTree()` does not depend on the Unity version.** It reads every SerializedFile format
  from 2 to 23, and format 26.
- **Format 23** (Unity 6000.6) is read as UnityPy 1.25.4 reads it. AssetStudio does not handle it
  yet. An object whose type has no tree in such a file throws `UnsupportedError`, as in a file built
  without type trees.
- **Format 26 and UnityFS format 9** (Unity 6000.7) are read as Unity's own `WebExtract` and
  `binary2text` read them. `[SerializeReference]` data has the same shape as for Unity 2021 to
  6000.6, `references: { version, RefIds }`, as the last field.
- **Format 6 and older** records no Unity version. In a bundle, the file takes the version the
  bundle records. A loose file is treated as a version-stripped one (below).

The editors and formats each part is tested on are listed in
[How it is tested](#how-it-is-tested).

### Version-stripped files

A bundle built with `AssetBundleStripUnityVersion` records `"0.0.0"` as its Unity version, in
the bundle header and in each SerializedFile. If you know the editor that built it, pass its
version:

```ts
const env = load(bytes, { unityVersion: "2019.4.41f2" });
const web = await open(url, { unityVersion: "2019.4.41f2" });
```

- A version the file or its bundle records always wins. `unityVersion` only fills in a missing or
  stripped one, also in loose files of SerializedFile format 6 or older, which record none.
- It must name an editor: `major.minor.patch`, optionally with a build suffix, such as
  `2021.3.15f1c1`. Any other string, `"0.0.0"` included, throws a `RangeError`; anything but a
  string, a `TypeError`.

Without a usable version, `readTypeTree()` reads the file as usual. A class reader reads an object
only when the file leaves no doubt about its layout, and otherwise throws `UnsupportedError` (kind
`"Unity version"`). In the table, "Unity 2019 only" means SerializedFile formats 18 to 21, which
only Unity 2019 writes; other formats are refused.

| Class | Version-stripped |
|---|---|
| `AssetBundle` | Read, format 16 and later |
| `TextAsset` | Read, format 7 and later |
| `MonoBehaviour` | Read |
| `MonoScript` | Refused |
| `Material` | Unity 2019 only |
| `Shader` | Format 21 only (Unity 2019.3 and 2019.4) |
| `Texture2D` | Refused |
| `Cubemap` | Refused |
| `Texture2DArray` | Refused |
| `Texture3D` | Refused |
| `CubemapArray` | Refused |
| `Sprite` | Unity 2019 only |
| `SpriteAtlas` | Unity 2019 only |
| `AudioClip` | Read, format 18 and later |
| `VideoClip` | Read, format 21 and later |
| `Font` | Read, format 16 and later |
| `MovieTexture` | Refused |
| `Mesh` | Unity 2019 only |
| `Avatar` | Unity 2019 only |
| `AnimatorController` | Unity 2019 only |
| `Animator` | Unity 2019 only |
| `AnimatorOverrideController` | Unity 2019 only |
| `AnimationClip` | Unity 2019 only |
| `Animation` | Unity 2019 only |
| `GameObject` | Unity 2019 only |
| `Transform` | Unity 2019 only |
| `RectTransform` | Unity 2019 only |
| `MeshFilter` | Unity 2019 only |
| `MeshRenderer` | Unity 2019 only |
| `SkinnedMeshRenderer` | Unity 2019 only |

This is tested on version-stripped bundles for `TextAsset`, `Material`, `AudioClip`, `VideoClip`,
`Font`, `Texture2D` and `AssetBundle`, and on unit tests for the rest.

### Scripts in files built without type trees

A `MonoBehaviour` or `ScriptableObject` holds the data of a C# script, and only the script's type
tree says which fields that data has. Most player builds leave type trees out
(`DisableWriteTypeTree`), and then `asset.data` has the header only, without `fields`. If you have
the type tree from elsewhere, pass it to `load()` or `open()`, keyed by script:

```ts
const env = load(bytes, {
  typeTrees: {
    // The MonoScript's "<m_AssemblyName>:<m_Namespace>.<m_ClassName>"
    "Assembly-CSharp.dll:Game.ItemDatabase": itemDatabaseNodes,
    // or the script id of the object's type entry, as 32 hex digits
    "15f441d01838cd812fdb2c200c404b22": otherNodes,
  },
});
for (const asset of env.assets("MonoBehaviour")) console.log(asset.data.fields);
```

**Making the trees** is up to you: this library does not read assemblies. Generators such as
UnityPy's `TypeTreeGenerator` build them from the game's DLLs (or, for IL2CPP, from Il2CppDumper's
dummy DLLs).

**The format** is a `TypeTreeNodeData[]`, which is plain JSON: the nodes in pre-order, the root
(`level` 0) first, each `{ type, name, level, byteSize, metaFlag }`. A `TypeTreeNode[]` of another
file is accepted as it is. In Python, from a UnityPy `TypeTreeNode` called `node`:

```python
[
    {
        "type": d["m_Type"],
        "name": d["m_Name"],
        "level": d["m_Level"],
        "byteSize": d["m_ByteSize"],
        "metaFlag": d["m_MetaFlag"],
    }
    for d in node.to_dict_list()
]
```

**Scripts of Unity 6000.7 or later with `[SerializeReference]` fields** also need `typeFlags`, which
generated trees do not have. Take `serializedType.nodes` of an object in a file of the same build that
has type trees. Without the flags, reading the object throws an `UnsupportedError`.

**The keys** come in two forms:

- The script name, from the `MonoScript` that the object's `m_Script` points at. In the global
  namespace it is `"<m_AssemblyName>:<m_ClassName>"`. From Unity 6 on, the assembly name has no
  `.dll`: `"Assembly-CSharp"`.
- The script id (`SerializedType.scriptId`), for when that `MonoScript` is not loaded or cannot be
  read.

An object is read with the first of these that exists: the file's own type tree, the tree of the
script's name, the tree of its script id. Without any, you get the header only.

**What throws:**

- A tree that does not fit, because it does not consume exactly the object's bytes, throws a
  `CorruptError` naming the script.
- `[SerializeReference]` data throws an `UnsupportedError`: the file has no type trees for the
  referenced types either. An object with an empty registry of references reads.

## API reference

Every export, grouped. Each one has full JSDoc (parameters, return values, what it throws) in the
bundled type declarations, so your editor shows it on hover. All of it is stable API except the
[internal exports](#internal-exports).

### Loading

| Export | What |
|---|---|
| `load(inputs, options?)` | Unpack one file or several and index their objects. Returns an `Env` |
| `open(sources, options?)` | Fetch or read files (URL, `Request`, `Response`, `Blob` / `File`, bytes), unwrap gzip, then `load()` them. Returns a promise of the `Env` |
| `OpenSource`, `OpenOptions` | What `open()` takes; options include `LoadOptions`, a `fetch` replacing the global one, `signal` and `onProgress` ([details](#cancel-open-and-show-its-progress)) |
| `OpenProgress` | What `onProgress` gets: `{ step, index, file, container?, done, total? }` |
| `ResponseLike`, `RequestLike`, `BlobLike`, `URLLike`, `AbortSignalLike` | The parts of the WHATWG types `open()` uses, which `Response`, `Request`, `Blob`, `File`, `URL` and `AbortSignal` fit |
| `Env` | `files`, `errors` (what was [left out](#skip-what-cannot-be-read)), `objects`, `assets(...types)`, `get(path)`, `resolve(pptr, from)`, `readResource(ref, from)` |
| `LoadSource` | One input of `load()`: bytes, a `LoadInput`, or `{ data }` without a name (called `input <index>`) |
| `LoadInput` | `{ name, data }`: one named file for `load()`; `data` is a `Uint8Array` or `ArrayBuffer`. `unpackedBytes` (optional): what you already unpacked to get it, counted against `maxDecompressedBytes` |
| `LoadOptions` | `unityVersion`: fallback editor version for files that record none or have a stripped version; `typeTrees`: type trees for the MonoBehaviours of files built without them, by script ([details](#scripts-in-files-built-without-type-trees)); `maxDecompressedBytes`: the most one input may unpack to ([details](#limit-what-a-file-may-unpack-to)); `onError`: what to do with a file or an `AssetBundle` object that cannot be read ([details](#skip-what-cannot-be-read)) |
| `LoadedFile` | `{ path, data }`: one unpacked file. `path` comes from the file: [make it safe](#write-the-unpacked-files-to-disk) before you use it on disk |
| `ResourceRef` | `{ path, offset, size }`: a byte range of a resource file (a `StreamingInfo`) |
| `PPtr` | `{ m_FileID, m_PathID }`: a pointer as a type tree holds it |
| `PPtrResolution` | What `env.resolve` returns: `found` with the object, or why not |
| `resolveOrThrow(env, pptr, from, what, classId?)` | `env.resolve` for a pointer that must lead somewhere: the object, optionally checked to be of class `classId`. It throws a `ResourceNotFoundError` for a file not loaded and a `CorruptError` otherwise; `what` names the field in the message |
| `sceneRoots(env)` | The `GameObject`s at the top of every loaded hierarchy ([details](#walk-a-scene-or-prefab)). `CorruptError` for a cycle in `m_Father` |
| `walk(env, root, options?)` | Yields a `GameObject` and everything below it, depth first in `m_Children` order. `CorruptError` for a cycle, a child listed twice or more than 1024 levels |
| `SceneNode`, `WalkOptions` | What `walk` yields: `{ gameObject, transform, components, parent }`; and its options: `{ read? }`, a function to read objects with instead of `obj.read()`, such as one that keeps what it read |

### Objects

| Export | What |
|---|---|
| `Asset`, `AssetType`, `KnownAssetType` | One object as `env.assets()` yields it; `Asset<"Texture2D">` is one of that type. `AssetType` is `KnownAssetType` (the classes with a class reader) or `"Other"` |
| `AssetDataMap` | Class name to the type of `asset.data` (`Texture2DFields`, ...), for the classes with a class reader |
| `ObjectDataMap` | Class name to what `obj.read()` returns (`Texture2DData`, ...), under Unity's names |
| `ObjectReader` | One object: `pathId`, `type` (class id), `byteSize`, `version`, `platform`, `read()`, `readTypeTree()`, and the binary read methods of `BinaryReader` |
| `ObjectData` | The union `obj.read()` returns |
| `readTypeTree(reader)` | Read an object into a plain JS object by walking its type tree |
| `TypeTreeObject`, `TypeTreeValue` | What `readTypeTree` returns; the JSDoc lists each Unity type's JS shape |
| `diff(oldEnv, newEnv, options?)` | The assets added, removed or modified between two loaded builds ([details](#compare-two-builds)); `DiffOptions` is `{ onError? }` |
| `DiffEntry` | One `diff` result: `change`, `type`, `path`, `name`, `file`, `pathId`, `before`, `after`, `sizeDelta`, and `fields` (top-level fields that differ) |
| `ClassID`, `classIdName(id)` | Unity class ids by name (`ClassID.Texture2D === 28`), and back |
| `Vector3`, `Quaternion`, `XForm` | Shapes read by `ObjectReader.readVector3` / `readXForm` (and by the animation readers' `float3`, `float4` and `xform` fields) |

### Class readers

Each `readX(reader)` reads one class from the object's first byte. `obj.read()` calls them for
you. Call one yourself only to read an object as a specific class.

| Export | Result types |
|---|---|
| `readObject`, `readEditorExtension`, `readNamedObject` | `UnityObject`, `EditorExtension`, `NamedObject`: the fields every class starts with |
| `readAssetBundle` | `AssetBundle`, `AssetInfo`, `AssetBundleScriptInfo` |
| `readTextAsset`, `textAssetString` | `TextAsset` |
| `readMonoScript` | `MonoScript`, `Hash128` |
| `readMonoBehaviour` | `MonoBehaviour` (the header); `MonoBehaviourData` is what `obj.read()` returns |
| `readMaterial` | `Material`, `UnityPropertySheet`, `UnityTexEnv`, `BuildTextureStackReference`, `Color`, `Vector2` |
| `readShader` | `Shader`, `SerializedShader`, `SerializedProperty`, `SerializedTextureProperty`, `SerializedSubShader`, `SerializedPass`, `SerializedTagMap`, `SerializedShaderState`, `SerializedShaderRTBlendState`, `SerializedStencilOp`, `SerializedShaderFloatValue`, `SerializedShaderVectorValue`, `SerializedProgram`, `SerializedSubProgram`, `SerializedPlayerSubProgram`, `ParserBindChannels`, `ShaderBindChannel`, `ProgramParameters`, `VectorParameter`, `MatrixParameter`, `StructParameter`, `TextureParameter`, `BufferBinding`, `ConstantBuffer`, `UAVParameter`, `SamplerParameter`, `SpecializationConstantParameter`, `Binding` |
| `readTexture`, `readTexture2D`, `TextureFormat` | `Texture`, `Texture2D`, `StreamingInfo`, `GLTextureSettings`; `Texture2DData` is what `obj.read()` returns |
| `readCubemap`, `readCubemapArray`, `readTexture2DArray`, `readTexture3D` | `Cubemap`, `CubemapArray`, `Texture2DArray`, `Texture3D`; `CubemapData`, `CubemapArrayData`, `Texture2DArrayData`, `Texture3DData` are what `obj.read()` returns |
| `GraphicsFormat`, `textureFormatOfGraphicsFormat(format)` | The `GraphicsFormat` values a fixture checks, and the `TextureFormat` a `Texture2DArray`, `CubemapArray` or `Texture3D` `m_Format` decodes as (`UnsupportedError` of kind `"graphics format"` for any other value) |
| `readSprite`, `SpritePackingRotation` | `Sprite`, `SpriteRenderData`, `SpriteVertex`, `SpriteBone`, `SecondarySpriteTexture`, `VertexData`, `ChannelInfo`, `SubMesh`, `BlendShapeData`, `BlendShapeVertex`, `MeshBlendShape`, `MeshBlendShapeChannel`, `BoneWeights4`, `AABB`, `Matrix4x4`, `Vector4`, `GUID` |
| `readSpriteAtlas` | `SpriteAtlas`, `SpriteAtlasData`, `SpriteInstanceData` |
| `readAudioClip` | `AudioClip`; `AudioClipData` is what `obj.read()` returns |
| `readVideoClip` | `VideoClip`, `StreamedResource`; `VideoClipData` is what `obj.read()` returns |
| `readFont` | `Font`, `CharacterInfo`, `Rectf` |
| `readMovieTexture` | `MovieTexture` |
| `readMesh`, `decodeMesh(reader, options?)`, `GfxPrimitiveType` | `Mesh`, `CompressedMesh`, `PackedFloatVector`, `PackedIntVector`, `MinMaxAABB`, `VariableBoneCountWeights`, `MeshLodInfo`, `MeshLodRange`, `LodSelectionCurve`; `MeshData` (with `VertexBoneWeights`) is what `obj.read()` and `decodeMesh` (`DecodeMeshOptions`: `{ onError? }`) return |
| `readHumanPose`, `readValueArrayConstant` | `HumanPose`, `HumanGoal`, `HandPose`, `ValueArrayConstant`, `ValueConstant`, `OffsetPtr`: structs the animation classes share |
| `readAvatar` | `Avatar`, `AvatarConstant`, `Skeleton`, `SkeletonNode`, `SkeletonPose`, `Axes`, `Limit`, `Human`, `Hand`, `HumanDescription`, `HumanBone`, `SkeletonBone`, `SkeletonBoneLimit` |
| `readAnimatorController` | `AnimatorController`, `ControllerConstant`, `LayerConstant`, `HumanPoseMask`, `SkeletonMask`, `SkeletonMaskElement`, `StateMachineConstant`, `StateConstant`, `TransitionConstant`, `ConditionConstant`, `BlendTreeConstant`, `BlendTreeNodeConstant`, `Blend1dDataConstant`, `Blend2dDataConstant`, `BlendDirectDataConstant`, `MotionNeighborList`, `SelectorStateConstant`, `SelectorTransitionConstant`, `ValueArray`, `StateMachineBehaviourVectorDescription`, `StateKey`, `StateRange` |
| `readAnimator` | `Animator` |
| `readAnimation` | `Animation` |
| `readAnimatorOverrideController` | `AnimatorOverrideController`, `AnimationClipOverride` |
| `readAnimationClip` | `AnimationClip`, `AnimationCurve`, `Keyframe`, `QuaternionCurve`, `Vector3Curve`, `CompressedAnimationCurve`, `PackedQuatVector`, `FloatCurve`, `PPtrCurve`, `PPtrKeyframe`, `ClipMuscleConstant`, `Clip`, `StreamedClip`, `DenseClip`, `ConstantClip`, `ValueDelta`, `AnimationClipBindingConstant`, `GenericBinding`, `AnimationEvent` |
| `readGameObject` | `GameObject`, `ComponentPair` |
| `readTransform` | `Transform` |
| `readRectTransform` | `RectTransform` |
| `readMeshFilter` | `MeshFilter` |
| `readMeshRenderer`, `readSkinnedMeshRenderer` | `MeshRenderer`, `SkinnedMeshRenderer`, `Renderer` (the fields both start with), `StaticBatchInfo` |

### `asset.data` shapes

Each `toXFields(data)` turns what `obj.read()` returns for class `X` into what `asset.data` is for
it. `asset.data` calls them for you. Types in brackets are used inside the one before them.

| Export | Result types |
|---|---|
| `toAssetBundleFields` | `AssetBundleFields` |
| `toTextAssetFields` | `TextAssetFields` |
| `toMonoScriptFields` | `MonoScriptFields` |
| `toMaterialFields` | `MaterialFields` (`UnityPropertySheetFields`, `UnityTexEnvFields`) |
| `toShaderFields` | `ShaderFields` (`SerializedShaderFields`, `SerializedPropertyFields`, `SerializedSubShaderFields`, `SerializedPassFields`, `SerializedShaderStateFields`, `SerializedProgramFields`, `SerializedSubProgramFields`, `SerializedPlayerSubProgramFields`, `ProgramParametersFields`, `VectorParameterFields`, `MatrixParameterFields`, `StructParameterFields`, `TextureParameterFields`, `BufferBindingFields`, `ConstantBufferFields`, `UAVParameterFields`, `SamplerParameterFields`, `SpecializationConstantParameterFields`, `BindingFields`) |
| `toTexture2DFields`, `toCubemapFields`, `toCubemapArrayFields`, `toTexture2DArrayFields`, `toTexture3DFields` | `Texture2DFields` (`GLTextureSettingsFields`), `CubemapFields`, `CubemapArrayFields`, `Texture2DArrayFields`, `Texture3DFields` |
| `toSpriteFields` | `SpriteFields` (`SpriteRenderDataFields`, `VertexDataFields`, `SubMeshFields`, `AABBFields`) |
| `toSpriteAtlasFields` | `SpriteAtlasFields` (`SpriteAtlasDataFields`, `SpriteInstanceDataFields`) |
| `toAudioClipFields`, `toVideoClipFields` | `AudioClipFields`, `VideoClipFields` (`StreamedResourceFields`) |
| `toFontFields`, `toMovieTextureFields` | `FontFields`, `MovieTextureFields` |
| `toMeshFields` | `MeshFields` (`CompressedMeshFields`, `PackedFloatVectorFields`, `PackedIntVectorFields`, `MinMaxAABBFields`, `MeshLodInfoFields`) |
| `toAnimationFields` | `AnimationFields` |
| `toRectTransformFields` | `RectTransformFields` |
| `toAvatarFields`, `toAnimatorControllerFields`, `toAnimatorFields`, `toAnimatorOverrideControllerFields` | `AvatarFields`, `AnimatorControllerFields`, `AnimatorFields`, `AnimatorOverrideControllerFields` (`AnimationClipOverrideFields`, `ValueConstantFields`, `ValueArrayConstantFields`, `SkeletonMaskElementFields`, `SkeletonMaskFields`, `LayerConstantFields`, `ConditionConstantFields`, `TransitionConstantFields`, `MotionNeighborListFields`, `Blend2dDataConstantFields`, `Blend1dDataConstantFields`, `BlendDirectDataConstantFields`, `BlendTreeNodeConstantFields`, `BlendTreeConstantFields`, `StateConstantFields`, `SelectorTransitionConstantFields`, `SelectorStateConstantFields`, `StateMachineConstantFields`, `ValueArrayFields`, `ControllerConstantFields`, `StateKeyFields`, `StateRangeFields`, `StateMachineBehaviourVectorDescriptionFields`, `SkeletonNodeFields`, `LimitFields`, `AxesFields`, `SkeletonFields`, `SkeletonPoseFields`, `HandFields`, `HumanFields`, `AvatarConstantFields`, `SkeletonBoneLimitFields`, `HumanBoneFields`, `SkeletonBoneFields`, `HumanDescriptionFields`) |
| `toAnimationClipFields` | `AnimationClipFields` (`AnimationCurveFields`, `QuaternionCurveFields`, `Vector3CurveFields`, `PackedQuatVectorFields`, `CompressedAnimationCurveFields`, `FloatCurveFields`, `DenseClipFields`, `ClipFields`, `HumanGoalFields`, `HandPoseFields`, `HumanPoseFields`, `ValueDeltaFields`, `ClipMuscleConstantFields`) |
| `toGameObjectFields`, `toTransformFields`, `toMeshFilterFields`, `toMeshRendererFields`, `toSkinnedMeshRendererFields` | `GameObjectFields`, `TransformFields`, `MeshFilterFields`, `MeshRendererFields`, `SkinnedMeshRendererFields` (`RendererFields`: the fields both renderers start with) |
| `toMonoBehaviourFields(data, obj)` | `MonoBehaviourFields`; it takes the object too, whose type tree tells whether `data` holds the script's fields |
| `EditorExtensionFields`, `NamedObjectFields`, `TextureFields` | The fields every class, every named class and every texture starts with |

### Lower layers

For tools that work below `load()`:

| Export | What |
|---|---|
| `detectFileType(data)`, `FileType` | Sniff what a file is from its first bytes; never throws |
| `isResourceFileName(name)` | Whether a name marks a resource file (`.resS`, `.resource`). `load()` and `open()` keep such an input as it is, unless it starts with one of Unity's container signatures |
| `detectContainer(data)`, `SupportedFileType` | The same, but throws `UnsupportedError` for what cannot be opened |
| `readBundle(data)`, `BundleFile`, `BundleHeader`, `StorageBlock`, `StreamFile`, `NodeFlags` | Unpack one UnityFS / UnityWeb / UnityRaw bundle: its header, its data blocks (`blocks`, each with its codec in `flags & 0x3f`) and its files |
| `readWebFile(data)`, `WebFile` | Unpack one `UnityWebData1.0` file |
| `readSerializedFile(data)`, `SerializedFile`, `SerializedFileHeader`, `ObjectInfo`, `FileIdentifier`, `LocalSerializedObjectIdentifier`, `UnityVersion` | Parse a SerializedFile's header, type trees and object table |
| `SerializedType`, `TypeTreeNode` | A type entry and its type tree |
| `TypeTreeNodeData` | One node of a type tree supplied through `LoadOptions.typeTrees`: `{ type, name, level, byteSize, metaFlag }`, plain JSON |
| `SerializedFileFormatVersion`, `BuildTarget` | Format version and target platform constants |
| `decompressLz4`, `lzmaDecompress` | The block decompressors, each checking its output size |
| `gunzip`, `unzlib` | gzip and zlib through the platform's `DecompressionStream`: `async`, each returning a promise, rejected with a `CorruptError` on a damaged or truncated stream |
| `BinaryReader`, `Endian` | Bounds-checked reader over a `Uint8Array`, little- or big-endian |
| `UnsupportedError`, `CorruptError`, `ResourceNotFoundError` | See [Errors](#errors) |
| `OnError`, `Failure`, `FailureWhere` | The `onError` option, the `{ where, error }` it reports, and its `where`; see [Skip what cannot be read](#skip-what-cannot-be-read) |

### Internal exports

These exist only for the feature packages of this repo, and are marked `@internal` in the JSDoc.
Do not build on them in an application: a minor version may change one.

| Export | What |
|---|---|
| `crc32(bytes, start?, end?)` | CRC-32 (reflected polynomial `0xEDB88320`, as PNG, gzip and zip use it) of `bytes[start..end)`, unsigned |
| `formatSingle(value)`, `formatSingleInvariant(value)` | Write a float32 as .NET 8's `float.ToString()` does, under en-US and invariant culture |
| `sourceFileOf(env, object)`, `SourceFile`, `SourceContainer` | The SerializedFile an object is in: its bytes, and where `load()` found it, through every bundle around it. `unity-asset-reader-write` puts changed files back with it |
| `GltfWriter` and its types | See [glTF writer](#gltf-writer) |

#### glTF writer

The building blocks of a binary glTF 2.0 file (`.glb`). It follows the glTF 2.0 specification and
knows nothing about Unity. To export models, use one of the functions built on it:

- `meshToGltf()` in
  [`unity-asset-reader-mesh`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/mesh/README.md);
- `sceneToGltf()` in
  [`unity-asset-reader-animation`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/animation/README.md).

| Export | What |
|---|---|
| `GltfWriter` | `new GltfWriter(generator)`, then `addAccessor()`, `addTexture()` (a PNG file's bytes), `addMaterial()`, `addMesh()`, `addSkin()`, `addNode()`, `addAnimation()` and `addScene()`, each returning the index the others refer to it by. `toGlb()` returns the file's bytes. It throws an `UnsupportedError` for a file that breaks the main rules of the glTF specification; it does not check all of them |
| `GltfAccessor`, `GltfComponentArray`, `GltfAccessorType` | One accessor: a typed array (its class picks the component type), `SCALAR` to `MAT4`, the buffer view's `target`, `normalized`, and `bounds` for the `min` and `max` glTF requires of `POSITION` and animation inputs |
| `GltfMaterial` | A material: `name`, `baseColorTexture`, `metallicFactor` |
| `GltfMesh`, `GltfPrimitive` | A mesh of triangle primitives: attributes, indices, material, morph targets (`POSITION`, `NORMAL`, `TANGENT` deltas) and default `weights` |
| `GltfNode` | A node: `mesh`, `skin`, `children`, `translation`, `rotation`, `scale`, `weights` |
| `GltfSkin` | `joints` and their `inverseBindMatrices`, for meshes with `JOINTS_0` and `WEIGHTS_0` |
| `GltfAnimation`, `GltfAnimationChannel`, `GltfAnimationSampler` | Channels targeting a node's `translation`, `rotation`, `scale` or `weights`, sampled `LINEAR`, `STEP` or `CUBICSPLINE` |

## Not supported

Each of these throws `UnsupportedError` naming what it found:

- **Compression:** LZHAM, zstd, and brotli (a WebGL build's `.br` files:
  decompress them first, or read them with `unity-asset-reader-node`).
- **Containers:** `UnityArchive`, and zip archives (extract the zip first).
- **Encrypted bundles** (UnityCN and other game-specific encryption), and the containers of games
  that modified the format.
- **Too big or too deep:** a bundle that unpacks to more than 2147483647 bytes (2 GiB - 1), an input
  that unpacks to more than [`maxDecompressedBytes`](#limit-what-a-file-may-unpack-to), and
  containers nested more than 16 levels deep.
- **A Unity version the class reader has no layout for:** one before its "From" version in
  [Classes](#classes), or a [version-stripped file](#version-stripped-files) whose layout is in
  doubt. `readTypeTree()` still works on such files.
- **Editor files:** files written for the Unity editor itself (`BuildTarget.NoTarget`), not for a
  player. The class readers refuse them, except those of `AssetBundle`, `TextAsset`, `Font` and
  `VideoClip`, and `Material` before Unity 2022.1. `readTypeTree()` reads them, and `asset.data` of
  a `MonoBehaviour` with a type tree works too.
- **A `Mesh` that cannot be decoded**, as in AssetStudio: a submesh of lines or points, a vertex
  format Unity does not define, bone weights in an integer format or more than four per vertex.
  `readMesh()` still reads the raw fields, and [`decodeMesh()`](#skip-what-cannot-be-read) with
  `onError` leaves out only the submeshes that cannot be decoded.

Out of scope for this package:

- decoding audio or video;
- converting meshes to OBJ or glTF (the [glTF writer](#gltf-writer) here only writes what it is
  given);
- writing or repacking bundles;
- image encoding.

Texture and sprite pixels, and PNG encoding, are in
[`unity-asset-reader-texture`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/texture/README.md).

## How it is tested

Bundles built by the Unity editor from our own projects (the
[fixtures](https://github.com/fatal10110/unity-asset-reader/blob/main/fixtures/README.md)) are read
and compared with what UnityPy reads from the same files (Unity 6000.7: with what Unity's own tools
read). The class readers are also checked against `readTypeTree()`.

| Tested on bundles | Unity versions | What they cover |
|---|---|---|
| Containers and the basic classes | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.25f1 | SerializedFile formats 21 and 22; UnityFS formats 7 and 8; LZ4, LZMA and uncompressed blocks; with and without type trees, and version-stripped |
| Format 23 | 6000.6.4f1 | Metadata and type tree dumps |
| Format 26, UnityFS 9 | 6000.7.0f1 | Containers, type trees and values, compared with Unity's own tools; the class readers on the basic classes, a scene, meshes and shaders; `[SerializeReference]` data |
| `Sprite`, `SpriteAtlas` | 2019.4.41f2, 2022.3.62f3, 6000.3.25f1, 6000.6.4f1 | Sprites on their own and in atlases: flipped by packing, trimmed, with tight meshes |
| `Cubemap`, `Texture2DArray`, `Texture3D` | All five | Several formats, with mip levels (2019.4: `Texture3D` as RGBA32 only) |
| `CubemapArray` | 2022.3.62f3, 6000.3.26f1 | Five formats, UNorm and sRGB, with mip levels, inline and in a `.resS`; with and without type trees. The layouts of 2019.1 to 2020.1 are checked against Unity's type trees only |
| `Shader` | All five | DX11, GLES3 and Vulkan builds, and Metal from 2020.3, 2022.3 and 6000.3 |
| `Mesh` skin and blend shapes | All five | Up to four bone influences per vertex and two blend shapes; plain and compressed (not 2020.3). The skin is also compared with AssetStudio's (not 6000.6) |
| `Avatar`, `AnimatorController`, `Animator`, `AnimatorOverrideController` | All five | A humanoid and a generic avatar, and a controller with layers, a mask, a sub-state machine and blend trees |
| `AnimationClip`, `Animation` | All five | Legacy clips with every curve kind, and Mecanim clips with bindings, a sprite swap and events |
| `GameObject`, `Transform`, `RectTransform`, `MeshFilter`, `MeshRenderer`, `SkinnedMeshRenderer` | All five | Two prefabs, one skinned and one humanoid, and a Canvas with three children |

"All five" is 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.26f1 and 6000.6.4f1. For the classes in those rows,
every layout from 2019.1 to 6000.6 is also tested against Unity's own type trees.

- **Only in unit tests:** the class readers' layouts from Unity 3.4 on that no bundle has, and their
  refusals; SerializedFile formats 6, 8 and 15.
- **In the code, but not tested:** the other SerializedFile formats from 2 to 20, and the layouts of
  `Texture2D` before Unity 3.4.

## Requirements

- **Browsers:** any browser with ES2020 (`bigint`) and `TextDecoder`, and for gzip and zlib
  `DecompressionStream`. Every current browser has all three.
- **Node.js:** 20.19+ or 22.12+ (`engines`: `^20.19.0 || >=22.12.0`), for both `import` and
  `require`.
  - `lzma1` is published as ES modules only, so `require("unity-asset-reader")` needs a Node.js
    that can `require()` an ES module.
  - CI tests on 20.19.0 and 22.12.0.

## Acknowledgements

- [AssetStudio](https://github.com/Razviar/assetstudio) (MIT, © Perfare, RazTools, Razviar): the
  bundle, SerializedFile, type tree and class readers are hand-ported from it; each ported file
  names its source.
- [UnityPy](https://github.com/K0lb3/UnityPy) (MIT, © K0lb3): generates the test goldens, and is
  the source of the UnityFS header version gates, the `[SerializeReference]` registry reading and
  the common-string table.
- [AssetRipper TypeTreeDumps](https://github.com/AssetRipper/TypeTreeDumps) and
  [Tpk](https://github.com/AssetRipper/Tpk) (Tpk: MIT): indirectly, the type tree data in
  UnityPy's TPK table, which the common strings and several version gates come from.
- [lzma1](https://github.com/xseman/lzma1) (MIT) for LZMA: the one runtime dependency.

The full list is in the
[repository README](https://github.com/fatal10110/unity-asset-reader/blob/main/README.md#acknowledgements),
and a comparison with similar npm packages in
[COMPARISON.md](https://github.com/fatal10110/unity-asset-reader/blob/main/COMPARISON.md).

## License

MIT. This package is a derivative port of AssetStudio (MIT) and uses UnityPy (MIT) as a secondary
reference. Their copyright notices are in
[`NOTICE`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/NOTICE).
