# unity-asset-reader-node

[![npm version](https://img.shields.io/npm/v/unity-asset-reader-node?logo=npm)](https://www.npmjs.com/package/unity-asset-reader-node)

Load Unity files from disk in Node.js. `loadPath()` reads a Unity file or a whole folder and unpacks
it with [`unity-asset-reader`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md).

`loadPath()` also finds the files that belong together:

- **sidecars**: the `.resS` and `.resource` files Unity writes next to a file to hold its bulk data
  (texture pixels, audio);
- **external dependencies**: the other files a loose serialized file points into. A *serialized
  file* is what Unity stores objects in; a *loose* one is outside any bundle, like a game's
  `sharedassets0.assets`;
- **split files** (`.split0`, `.split1`, ...), which it merges.

`unity-asset-reader` itself takes bytes (`Uint8Array`) and works anywhere. Use this package only
when the files are on a local disk.

## Install

```bash
npm install unity-asset-reader unity-asset-reader-node
```

`unity-asset-reader` is a peer dependency, so your app has exactly one copy of the parser. This
package needs version `^2.1.0` of it.

## Quick start

```js
import { loadPath } from "unity-asset-reader-node";

// A folder: every file below it, recursively.
const env = loadPath("Build/StreamingAssets/bundles");
for (const asset of env.assets()) {
  console.log(asset.typeName, asset.name, asset.path);
}

// Or one file, with its dependencies and sidecars from the same folder
// (here sharedassets0.assets.resS and sharedassets0.resource, when they exist).
const level = loadPath("Game_Data/sharedassets0.assets");
const textures = [...level.assets("Texture2D")];
```

`loadPath()` returns the same `Env` as `load()`, so everything in the
[`unity-asset-reader` README](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md)
applies: `env.files`, `env.assets()`, `asset.data`, `env.get()`. Add
[`unity-asset-reader-texture`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/texture/README.md)
for pixels.

## What `loadPath()` reads

### A folder

A folder is scanned recursively.

- Every regular file in it is loaded, whatever its name.
- A symbolic link to a file is read. A link to a folder is not followed.
- Sockets, FIFOs and devices are not files, and are left out.
- An empty folder gives an empty `Env`.

### A file

A file is loaded with its sidecars from the same folder: `<name>.resS` and `<stem>.resource`. For
`sharedassets0.assets`, those are `sharedassets0.assets.resS` and `sharedassets0.resource`.

A loose serialized file also loads the files it points into (its *externals*), along with their
sidecars and split parts, and then the externals of those.

- Only files in the same folder are considered, never subfolders. Unrelated files are not read.
- Names are matched ignoring case.
- A missing external is skipped. `env.resolve()` then answers `fileNotLoaded` for a pointer into it.
- The externals of a bundle are not looked up: pass the folder that holds all the bundles.

### Split files

Unity splits large files for Android into `<name>.split0` ... `<name>.splitN`. `loadPath()`
merges the parts in memory into one input named `<name>`. Nothing is written to disk.

- A path to any one part loads the whole file.
- When the merged `<name>` already sits next to its parts, it is used and the parts are skipped.

### How the files are named

Each file is passed to `load()` under its path relative to the folder you gave (for a file: its
own folder), with `/` as the separator on every platform, for example `bundles/main`. That is the
`path` a loose file gets in `env.files`. A file inside a bundle keeps the name the bundle records,
which can hold `../` in a crafted one:
[make it safe](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md#write-the-unpacked-files-to-disk)
before you write to it.

### Two builds in one folder

All the files of one call share one container. If one folder holds two builds that both have,
for example, a `sharedassets0.assets.resS`, the first one (in name order) serves both. Load each
build with its own call to keep them apart.

### gzip-wrapped files

A gzip-wrapped file (a web server's `.gz`) is unwrapped, as `open()` of `unity-asset-reader` does
too; its `load()` refuses gzip.

- The file keeps its name, `.gz` included.
- A `.resS` or `.resource` file is raw asset data, so it is never unwrapped, even when its first
  bytes look like gzip.
- Zero bytes after the end of the gzip data are ignored. `open()` refuses such a file in browsers
  and in current Node.js versions.

### Brotli-compressed files

A WebGL build's `.br` files (`Build/<name>.data.br`) are unwrapped too, so `loadPath()` reads such a
build as it is on disk. `load()` and `open()` of `unity-asset-reader` refuse brotli.

- The file keeps its name, and a `.resS` or `.resource` file is never unwrapped, as with gzip.
- Unity's marker at the start of the file, `UnityWeb Compressed Content (brotli)`, decides, not the
  name: brotli data has no signature of its own. A `.br` file without the marker is not unwrapped.
  Decompress it with `brotliDecompressSync()` of `node:zlib` and pass the result to `load()`.
- Brotli has no checksum, so a damaged file can unwrap to wrong bytes without an error. A file cut
  short is a `CorruptError`. Bytes after the end of the brotli data are ignored.

### Synchronous, like `load()`

`loadPath()` blocks until everything is read and unpacked. In a server, run it in a worker thread.

## Pass other options to `load()`

`loadPath()` takes `unityVersion`, `onError` and `maxDecompressedBytes`, described below. For the
other option of `load()`, `typeTrees` for scripts in files built without type trees, read the files
with `readPath()` and load them yourself:

```js
import { load } from "unity-asset-reader";
import { readPath } from "unity-asset-reader-node";

const env = load(readPath("Build/StreamingAssets/bundles"), { typeTrees });
```

The
[core README](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md#scripts-in-files-built-without-type-trees)
says what `typeTrees` holds.

## Files that do not record their Unity version

A bundle can be built without its Unity version (`AssetBundleStripUnityVersion`), and textures, for
one, cannot be read without it. If you know the version, pass it:

```js
const env = loadPath("Build/StreamingAssets/bundles", { unityVersion: "2022.3.10f1" });
```

A version that a file or its bundle records always wins. A string that names no Unity version throws
a `RangeError`, before anything is read.

## Files that cannot be read

By default one file that cannot be read fails the whole call. With `onError`, `loadPath()` leaves it
out and loads the others:

```js
const env = loadPath("Build/StreamingAssets", {
  onError: ({ where, error }) => console.warn(where.file, error.message),
});
env.errors; // the same failures, as a list
```

`onError` is `"throw"` (the default), `"skip"` (leave files out; `env.errors` still lists them) or a
function that is called with each failure.

What `where` holds:

- `where.file` is the path on disk. For a split file, it is the path its parts merge to.
- For a file inside a bundle, `where.file` is its path in there, and `where.container` names the
  bundle.

What is left out, and when it is reported:

- A subfolder that cannot be listed is one failure. A split file with a missing or unreadable part
  is left out whole.
- Serialized files are parsed on first use. So one that does not parse is reported at that point
  (`env.assets()`, `env.errors`, ...), not during `loadPath()`. It stays in `env.files`.
- A bundle's `AssetBundle` object, which lists the project paths of its assets, can be damaged too.
  Then `env.get()` and `asset.path` work without the paths it lists, and `where.pathId` is the
  object's id.
- The path you pass to `loadPath()` still throws when it does not exist, is neither a file nor a
  folder, or is a folder that cannot be listed.

## Limit what a file may unpack to

A small crafted file can unpack to gigabytes, which blocks the thread and fills the memory. For
files you do not trust, pass a limit that fits the files you expect:

```js
const env = loadPath("uploads", { maxDecompressedBytes: 256 * 1024 * 1024 });
```

- The limit is per file, over everything unpacked from it: each gzip or brotli layer, and each
  bundle, nested ones included. The default is 2147483647 bytes (just under 2 GiB), as for `load()`.
- A file over it throws an `UnsupportedError` with `kind` `"decompressed size"` that names it, or is
  left out with `onError`.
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
- `CorruptError` when a gzip-wrapped or brotli-compressed file is truncated or damaged, naming the
  file.
- `UnsupportedError` (`kind` `"container nesting"`) when a file is wrapped in gzip or brotli more
  than 16 times.
- `UnsupportedError` (`kind` `"decompressed size"`) when a file unpacks to more than
  [`maxDecompressedBytes`](#limit-what-a-file-may-unpack-to), naming the file.
- `TypeError` or `RangeError` when an option has a wrong type or value.
- Whatever `load()` throws: `UnsupportedError`, `CorruptError`.

A single loose serialized file is parsed during `loadPath()`, to find its externals, so a damaged
one throws there. With `onError`, it is reported on first use like the others, and its externals are
not loaded.

## API reference

| Export | What |
|---|---|
| `loadPath(fileOrDir, options?)` | Read a file with its externals and sidecars, or every file below a folder, and `load()` them. `options.onError` says what to do with a file that cannot be read, `options.maxDecompressedBytes` how much one file may unpack to, `options.unityVersion` the version of files that [do not record one](#files-that-do-not-record-their-unity-version). Returns the `Env`. |
| `readPath(fileOrDir, options?)` | Read the same files without loading them, for when you need the input files themselves or [other options of `load()`](#pass-other-options-to-load). Takes `onError` and `maxDecompressedBytes`. Returns `PathInput[]`. |
| `PathInput` | One file read: `name`; `data`, its bytes, with split parts merged, gzip and brotli unwrapped; `parts`, how many split parts it was merged from (0 when it is not split); `unpackedBytes`, the size of its gzip and brotli layers unpacked. |

`loadPath(path)` is `load(readPath(path))`. When you call the two yourself, pass `onError` and
`maxDecompressedBytes` to both: `readPath()` applies them to reading, gzip and brotli, `load()` to
unpacking and parsing. What `readPath()` leaves out is not in `env.errors`; only an `onError`
function hears of it.

Full JSDoc is in the package's type declarations, so your editor shows it on hover.

## Not supported

- Finding the bundles a bundle depends on. Pass the folder that holds them all.
- Streaming, or reading a large `.resS` in pieces: every file is read into memory whole, and one
  of 2 GiB or more is refused.
- Browsers. Use `open()` of `unity-asset-reader` with a `File` or a URL.

## How it is tested

The tests lay out folders of bundles that the Unity editor built: split files, sidecars, loose
serialized files with externals, symbolic links and unreadable files. What `loadPath()` loads is
compared with the same files passed to `load()`, and with what UnityPy reads from them.

## Requirements

Node.js 20.19+ or 22.12+ (`engines`: `^20.19.0 || >=22.12.0`), for both `import` and
`require`.

Older versions cannot `require()` the LZMA dependency of `unity-asset-reader`, which is published as
ES modules only.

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
