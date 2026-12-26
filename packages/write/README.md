# unity-asset-reader-write

Change objects in a Unity file and write the file back. It is an add-on for
[`unity-asset-reader`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md),
written in TypeScript. It runs synchronously, in browsers and Node.js, with no WASM.

- `writeSerializedFile()` takes a SerializedFile, the file inside a bundle that holds the assets, and
  new bytes for some of its objects. It returns a new file with those bytes in place. Everything else
  stays as it was: the other objects, the types, the path ids, the script types and the external
  files.
- `writeBundle()` puts files into an uncompressed UnityFS bundle.

**Not checked: that a Unity player loads the files this package writes.** The tests read
them back with `unity-asset-reader`, and UnityPy read them once. Try your output in your game.

## Install

```bash
npm install unity-asset-reader unity-asset-reader-write
```

`unity-asset-reader` is a peer dependency, so your app has exactly one copy of the parser. This
package needs version `^2.2.0` of it.

## Usage

Replace the text of a `TextAsset` in a loose SerializedFile (`.assets`, `level0`, ...):

```js
import { readFileSync, writeFileSync } from "node:fs";
import { load } from "unity-asset-reader";
import { writeSerializedFile } from "unity-asset-reader-write";

const data = new Uint8Array(readFileSync("resources.assets"));
const env = load([{ name: "resources.assets", data }]);
const asset = [...env.assets("TextAsset")].find((a) => a.name === "config");

// A TextAsset is two strings: its name and its text. Each is a length (Int32),
// the UTF-8 bytes, and zeros up to the next multiple of 4.
function string(text) {
  const utf8 = new TextEncoder().encode(text);
  const out = new Uint8Array(4 + Math.ceil(utf8.length / 4) * 4);
  new DataView(out.buffer).setInt32(0, utf8.length, true); // true: little-endian
  out.set(utf8, 4);
  return out;
}
const bytes = new Uint8Array([...string("config"), ...string('{"lives": 99}')]);

const out = writeSerializedFile(data, new Map([[asset.pathId, bytes]]));
writeFileSync("resources-changed.assets", out);
```

- **The keys are path ids**, always `bigint`, as `asset.pathId` has them.
- **The values are whole objects**, in the layout and byte order of the file. The bytes are written
  as given and not checked. An object's current bytes are
  `data.subarray(obj.byteStart, obj.byteStart + obj.byteSize)`, with `obj` from
  `readSerializedFile(data).objects`.
- **An object may get longer, shorter or empty.** The objects after it move, and each keeps the
  alignment it had.
- **The input is not changed.** The output is always a copy.

### Write a bundle

Read the bundle with `readBundle()`, replace the `data` of the files you changed, and pass its header
and the files to `writeBundle()`:

```js
import { readFileSync, writeFileSync } from "node:fs";
import { NodeFlags, readBundle } from "unity-asset-reader";
import { writeBundle, writeSerializedFile } from "unity-asset-reader-write";

const { header, files } = readBundle(new Uint8Array(readFileSync("game.bundle")));

const changed = files.map((file) =>
  file.flags & NodeFlags.SerializedFile
    ? { ...file, data: writeSerializedFile(file.data, changes) } // a Map, as above
    : file,
);
writeFileSync("game-changed.bundle", writeBundle(header, changed));
```

`changes` may only have path ids of the file it is for: `writeSerializedFile()` throws for others. So
a bundle with several SerializedFiles needs a `Map` for each.

- **The output is larger than a compressed bundle.** Its data is stored as it is, with no LZ4 or LZMA.
- **The files are written as given**, in their order: `path`, `data` and `flags`, as `readBundle()`
  returns them.
- **From the header** the output takes the format version and the Unity versions. Of the flags it
  keeps only the one for padding before the data, never one for compression or encryption.
- **The whole output is in memory**, next to the input.

## API reference

| Export | What |
|---|---|
| `writeSerializedFile(data, changes)` | The SerializedFile `data` with the objects in `changes`, a `Map` from path id to new bytes, replaced. Returns a new `Uint8Array`. |
| `writeBundle(header, files)` | An uncompressed UnityFS bundle with `files`, for the format version and Unity versions in `header`. Returns a new `Uint8Array`. |

Full JSDoc is in the package's type declarations, so your editor shows it on hover.

## Supported

- SerializedFile formats 9 to 23 (Unity 3.5 to 6000.6), little- and big-endian, with and without type
  trees.
- UnityFS bundle formats 6 to 8, with less than 2 GiB of files.

Two details matter only for unusual SerializedFiles:

- When objects share bytes and one of them changes, the changed one gets a place of its own. The
  others keep their bytes.
- Bytes that belong to no object count as padding. After a changed object they can be cut, or filled
  with zeros.

## Not supported

- Adding or removing objects.
- Turning values back into an object's bytes: you supply the bytes.
- Compressing bundles.
- Writing `UnityWeb`, `UnityRaw` and `UnityWebData` files.
- SerializedFile formats 2 to 8 (before Unity 3.5), which throw `UnsupportedError`.

## Errors

`writeSerializedFile()`:

- `RangeError`:
  - a path id the file does not have;
  - an object of 4 GiB or more;
  - a file of 4 GiB or more below format 22 (before Unity 2020.1).
- `UnsupportedError`: a format version outside 9 to 23.
- `CorruptError`, when:
  - the file cannot be read;
  - its size is not the one its header has;
  - an object lies outside the object data;
  - a path id is listed twice.

`writeBundle()`:

- `RangeError`:
  - a path or Unity version with a NUL or a lone surrogate;
  - file flags that are not an unsigned 32-bit integer;
  - files of 2 GiB or more together.
- `UnsupportedError`: a header that is not UnityFS, or a format version outside 6 to 8.

## How it is tested

- Every SerializedFile in the test bundles of this repository, formats 21 to 23, all little-endian:
  - with no changes, the output equals the input byte for byte;
  - with an object longer, shorter or empty, and with all objects changed at once, the output is
    read back and compared with the input and the change.
- Hand-built files, for formats 9 to 20, big-endian files and objects that share bytes.
- Every UnityFS bundle of this repository, formats 6 to 8: written and read back, the paths, flags
  and bytes are the same. For the bundles the Unity editor built uncompressed, the data section
  equals the editor's byte for byte.
- UnityPy read outputs once, outside this repository's tests: changed SerializedFiles, with the same
  objects, and every written bundle, with the same files.

## Requirements

Node.js 20.19+ or 22.12+ (`engines`: `^20.19.0 || >=22.12.0`), like `unity-asset-reader`, for
both `import` and `require`. Browsers and Web Workers: ES2020.

## Acknowledgements

- [UnityPy](https://github.com/K0lb3/UnityPy) (MIT, © K0lb3): the layout of the header and the
  object table, and of UnityFS bundles, is ported from it.

The full list is in the [repository README](https://github.com/fatal10110/unity-asset-reader/blob/main/README.md#acknowledgements).

## License

MIT. The file layouts port parts of UnityPy (MIT); see
[`NOTICE`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/write/NOTICE).
