# unity-asset-reader-node

Load Unity files and folders from disk in Node.js. This is the Node.js adapter for
[`unity-asset-reader`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md):
it adds `loadPath()`, which reads a Unity file or a whole folder from disk and unpacks it.

`loadPath()` also finds the files that belong together:

- each file's `.resS` / `.resource` **sidecars**, the resource files Unity writes next to a file
  to hold its bulk data (texture pixels, audio);
- a loose serialized file's **external dependencies** from the same folder;
- **split files** (`.split0`, `.split1`, ...), which it merges.

`unity-asset-reader` itself takes bytes (`Uint8Array`) and works anywhere. Use this package only
when the files are on a local disk.

## Install

```bash
npm install unity-asset-reader unity-asset-reader-node
```

`unity-asset-reader` is a peer dependency, so your app has exactly one copy of the parser.

## Quick start

```js
import { ClassID, classIdName } from "unity-asset-reader";
import { loadPath } from "unity-asset-reader-node";

// A folder: every file below it, recursively.
const env = loadPath("Build/StreamingAssets/bundles");
for (const obj of env.objects) {
  console.log(classIdName(obj.type), obj.pathId);
}

// Or one file, with its externals and sidecars from the same folder
// (here sharedassets0.assets.resS and sharedassets0.resource, when they exist).
const level = loadPath("Game_Data/sharedassets0.assets");
const textures = level.objects.filter((obj) => obj.type === ClassID.Texture2D);
```

`loadPath()` returns the same `Env` as `load()`, so everything in the
[`unity-asset-reader` README](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md)
applies: `env.files`, `env.objects`, `obj.read()`, `env.resolve()`. Add
[`unity-asset-reader-texture`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/texture/README.md)
for pixels.

## What `loadPath()` reads

### A folder

A folder is scanned recursively.

- Every regular file in it is loaded, whatever its name.
- A symbolic link to a file is read. A link to a folder is not followed.
- Sockets, FIFOs and devices are not files, and are left out.
- An empty folder gives an empty `Env`, as `load([])` does.

### A file

A file is loaded with its sidecars from the same folder: `<name>.resS` and `<stem>.resource`. For
`sharedassets0.assets`, those are `sharedassets0.assets.resS` and `sharedassets0.resource`.

A loose serialized file also loads the files its `m_Externals` reference (the other files its
pointers lead into), along with their sidecars and split parts.

- This follows further external references, skipping names already loaded.
- External and sidecar names are matched ignoring case.
- Only neighboring files are considered, never subfolders. Unrelated files are not read.
- Missing externals are skipped, and pointers into them remain `fileNotLoaded`.

### Split files

Unity splits large files for Android into `<name>.split0` ... `<name>.splitN`. `loadPath()`
merges the parts in memory into one input named `<name>`. Nothing is written to disk.

- A path to any one part loads the whole file.
- When the merged `<name>` already sits next to its parts, it is used and the parts are skipped.

### How the files are named

Each file is passed to `load()` under its path relative to the folder you gave (for a file: its
own folder), with `/` as the separator on every platform, for example `bundles/main`. That is the
`path` a loose file gets in `env.files`.

### Two builds in one folder

All the files of one call share one container. If one folder holds two builds that both have,
for example, a `sharedassets0.assets.resS`, the first one (in name order) serves both. Load each
build with its own call to keep them apart.

### gzip-wrapped files

A gzip-wrapped file (a web server's `.gz`) is unwrapped before `load()` sees it, as often as it is
wrapped, and keeps its name: a wrapped bundle's files carry their own names, a wrapped `.resS`
the `.gz` one. That is what core's `open()` does; `load()` itself refuses gzip, because the
platform's inflate is async. `loadPath()` uses `node:zlib`'s sync one instead, so it stays
synchronous.

One difference: `loadPath()` also reads a file with zero padding after the gzip stream. `open()`
refuses it with a `CorruptError` in browsers and in current Node versions; Node 20 and 22.12 ignore
the padding there too.

A `.resS` or `.resource` file is raw asset data, so it is never unwrapped, even when its first
bytes look like gzip.

### Synchronous, like `load()`

`loadPath()` is synchronous, like `load()`: it reads with `readFileSync`, and inflates gzip with
`gunzipSync`.

## Files that cannot be read

By default one file that cannot be read fails the whole call. With `onError`, `loadPath()` leaves it
out and loads the others:

```js
const env = loadPath("Build/StreamingAssets", {
  onError: ({ where, error }) => console.warn(where.file, error.message),
});
env.errors; // the same failures, as a list
```

- `"throw"` is the default. `"skip"` leaves files out without calling anything; `env.errors` still
  lists them.
- `where.file` is the path on disk. For a split file, it is the path its parts merge to. For a file
  inside a container, it is the path in there, and `where.container` names the container.
- A subfolder that cannot be listed is one failure, and a split file with a missing or unreadable
  part is left out whole.
- A serialized file that does not parse is reported at the first access that parses it
  (`env.objects`, `env.errors`, ...), as with `load()`. It stays in `env.files`.
- An `AssetBundle` object that cannot be read is left out too, as with `load()`: `env.get()` and
  `asset.path` work without the paths it lists. It is reported at the first of them, or when
  `env.errors` is read, and `where.pathId` is the object's.
- The path you give still throws when it does not exist, is neither a file nor a folder, or is a
  folder that cannot be listed. For a file, so does its own folder.

## Limit what a file may unpack to

A small crafted file can unpack to gigabytes, which blocks the thread and fills the memory. For
files you do not trust, pass a limit that fits the files you expect:

```js
const env = loadPath("uploads", { maxDecompressedBytes: 256 * 1024 * 1024 });
```

- The limit is per file, over everything unpacked from it: each gzip layer, and each bundle, nested
  ones included. The default is 2147483647 bytes (2 GiB - 1), as for `load()`.
- A file over it throws an `UnsupportedError` with `kind` `"decompressed size"` that names it, or is
  left out with `onError`. Inflating stops at the first chunk past the limit.
- There is no limit on several files together, and none on the size of the files read: those take
  the memory they take on disk.

The [core README](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md#limit-what-a-file-may-unpack-to)
has the details of what counts.

## Errors

Without `onError`, `loadPath()` throws:

- Node.js's own file system error (`ENOENT`, `EACCES`, ...) when the path does not exist, or when
  any file or folder in the scan cannot be read. A dangling symbolic link counts too.
- `Error` when the path is neither a file nor a folder (a socket, a device).
- `UnsupportedError` (`kind` `"file size"`) when a file, or one part of a split file, is 2 GiB or
  larger. The message names the file and the limit, 2147483647 bytes.
- `CorruptError` when the parts of a split file have a gap. The message names the file and the
  first missing part.
- `CorruptError` when a gzip-wrapped file does not inflate (truncated, damaged, a CRC32 or length
  that disagrees), naming the file; `UnsupportedError` when one is wrapped more than 16 times.
- `UnsupportedError` (`kind` `"decompressed size"`) when a file unpacks to more than
  [`maxDecompressedBytes`](#limit-what-a-file-may-unpack-to), naming the file.
- Anything `load()` or `readSerializedFile()` throws: `UnsupportedError`, `CorruptError`.

Loading a single loose serialized file parses its metadata to find its externals. So invalid
metadata fails during `loadPath()`, rather than on the first access to `env.objects`. With
`onError`, it is reported at that access instead, and the file's externals are not loaded.

## API reference

| Export | What |
|---|---|
| `loadPath(fileOrDir, options?)` | Read a file with its externals and sidecars, or every file below a folder, and `load()` them. `options.onError` says what to do with a file that cannot be read, `options.maxDecompressedBytes` how much one file may unpack to. Returns the `Env`. |
| `readPath(fileOrDir, options?)` | Read the same files without loading them: `loadPath(path)` is `load(readPath(path))`. With `maxDecompressedBytes`, pass it to both. `options.onError` leaves out a file that cannot be read, as for `loadPath()`, but nothing lists it afterwards; pass it to `load()` too, for a file that is read and does not unpack or parse. For when you also need the input files, which the `Env` does not keep. Returns `PathInput[]`. |
| `PathInput` | One file read: its `name`, its `data` (split parts merged, gzip unwrapped), `parts`, how many split parts it was merged from (0 when it is not split), and `unpackedBytes`, the size of all its gzip layers inflated, which `load()` counts against the limit. |

Full JSDoc is in the bundled `index.d.ts`.

## Not supported

- Looking up a bundle node's externals on disk. Automatic external lookup applies to loose
  serialized files only. Pass all dependency bundles to `load()`, or pass their folder to
  `loadPath()`.
- Streaming, or reading a large `.resS` in pieces: every file is read into memory whole, and one
  of 2 GiB or more is refused.
- Browsers. Use `unity-asset-reader`'s `load()` with the bytes of a `File` or `fetch` response.

## How it is tested

The tests build folders in a temporary directory from the committed fixture bundles, which the
Unity editor built: split bundles and sidecars, loose serialized files with their externals,
symbolic links and unreadable files. What `loadPath()` loads is compared with the same files
passed to `load()` in memory, and with the UnityPy goldens of those fixtures.

## Requirements

Node.js 20.19+ or 22.12+ (`engines`: `^20.19.0 || >=22.12.0`), for both `import` and
`require`.

- `require()` needs a Node.js that can `require()` an ES module, because `unity-asset-reader`'s
  LZMA dependency is published as ES modules only.
- CI tests on 20.19.0 and 22.12.0.

## Acknowledgements

- [AssetStudio](https://github.com/Razviar/assetstudio) (MIT, © Perfare, RazTools, Razviar):
  `loadPath()`'s file handling (split files, sidecar lookup) is hand-ported from its
  `AssetsManager.cs`, `ImportHelper.cs` and `ResourceReader.cs`.
- [UnityPy](https://github.com/K0lb3/UnityPy) (MIT, © K0lb3): generates the test goldens.

The full list is in the [repository README](https://github.com/fatal10110/unity-asset-reader/blob/main/README.md#acknowledgements),
and a comparison with similar npm packages in [COMPARISON.md](https://github.com/fatal10110/unity-asset-reader/blob/main/COMPARISON.md).

## License

MIT. `loadPath()` ports parts of AssetStudio (MIT); see
[`NOTICE`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/node/NOTICE).
