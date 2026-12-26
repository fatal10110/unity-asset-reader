# unity-asset-reader-write

Change objects in a Unity file and write the file back. It is an add-on for
[`unity-asset-reader`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md),
written in TypeScript. It runs synchronously, in browsers and Node.js, with no WASM.

- `edit()` changes assets of what `load()` returned, such as the text of a `TextAsset` or the image of a
  `Texture2D`, and gives you back the files that changed.

The other functions are the steps it is made of, for when you work with the files yourself:

- `writeSerializedFile()` takes a SerializedFile, the file inside a bundle that holds the assets, and
  new bytes for some of its objects. It returns a new file with those bytes in place. Everything else
  stays as it was: the other objects, the types, the path ids, the script types and the external
  files.
- `writeTypeTree()` turns the plain object that `readTypeTree()` returns back into the object's bytes,
  so you can change fields by name.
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

Load your files, change assets, and save. This replaces the text of a `TextAsset`:

```js
import { readFileSync, writeFileSync } from "node:fs";
import { load } from "unity-asset-reader";
import { edit } from "unity-asset-reader-write";

const env = load({ name: "game.bundle", data: new Uint8Array(readFileSync("game.bundle")) });
const edits = edit(env);

const config = [...env.assets("TextAsset")].find((asset) => asset.name === "config");
edits.setTextAsset(config.reader, '{"lives": 99}'); // or a Uint8Array

const [saved] = edits.save(); // one input, so one file: { name: "game.bundle", data }
writeFileSync("game-changed.bundle", saved.data);
```

- **`save()` returns only the files that changed**, in the order you loaded them, and an empty list
  when nothing did. Each has the `name` you passed to `load()`. A bundle comes back as a bundle, a
  loose SerializedFile (`.assets`, `level0`, ...) as one.
- **Bundles come back uncompressed**, so they are larger. A file that `open()` or `loadPath()`
  unwrapped from gzip or brotli comes back without that layer, under the same name.
- **`env` is not changed.** To read your changes, `load()` the saved files.
- **Each edit replaces the whole object**, starting from the object as it was loaded. When you edit
  one object twice, the last edit wins.

### Replace a texture

```js
import { TextureFormat } from "unity-asset-reader";

const icon = [...env.assets("Texture2D")].find((asset) => asset.name === "icon");
edits.setTexture2D(icon.reader, {
  width: 256,
  height: 256,
  format: TextureFormat.RGBA32,
  mipCount: 1,
  data: pixels, // a Uint8Array of 256 * 256 * 4 bytes, bottom row first
});
```

- **`data` must already be encoded in `format`**, with every mip level in a row, largest first. This
  package does not encode, and does not check that `data` fits the other fields.
  [`unity-asset-reader-encode`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/encode/README.md)
  encodes pictures.
- **The data goes into the texture object**, also when it was in a `.resS` file before. That file stays
  in the bundle as it was, because other objects may use it.
- **The other fields stay as they were**, such as the filter mode and the wrap modes.
- **The file needs type trees.** Bundles have them by default, and most player builds do not. Without
  them `setTexture2D()` throws an `UnsupportedError`. `setTextAsset()` works without them.

### Change any other object

With a type tree, read the object's fields, change them, and pass all of them to `setValue()`:

```js
for (const asset of env.assets()) {
  if (asset.typeName !== "Material") continue;
  const value = asset.reader.readTypeTree();
  value.m_CustomRenderQueue = 3000;
  edits.setValue(asset.reader, value);
}
```

`setBytes(asset.reader, bytes)` takes the object's new bytes as they are, and needs no type tree.

### Write one SerializedFile

`edit()` is the shorter way for all of the following. This replaces the text of a `TextAsset` in a
loose SerializedFile with `writeSerializedFile()`:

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

### Change fields by name

Bundles have type trees by default. With one, you need not build the bytes yourself: read the object
with `readTypeTree()`, change the result, and pass it to `writeTypeTree()`. This replaces the text of
a `TextAsset` in a bundle:

```js
import { readFileSync, writeFileSync } from "node:fs";
import { ClassID, NodeFlags, ObjectReader, readBundle, readSerializedFile } from "unity-asset-reader";
import { writeBundle, writeSerializedFile, writeTypeTree } from "unity-asset-reader-write";

const { header, files } = readBundle(new Uint8Array(readFileSync("game.bundle")));

const changed = files.map((node) => {
  if (!(node.flags & NodeFlags.SerializedFile)) return node;
  const file = readSerializedFile(node.data);
  const changes = new Map();
  for (const obj of file.objects) {
    if (obj.classId !== ClassID.TextAsset) continue;
    const value = new ObjectReader(node.data, file, obj).readTypeTree();
    if (value.m_Name !== "config") continue;
    value.m_Script = '{"lives": 99}';
    changes.set(obj.pathId, writeTypeTree(obj.serializedType.nodes, value, file));
  }
  return { ...node, data: writeSerializedFile(node.data, changes) };
});
writeFileSync("game-changed.bundle", writeBundle(header, changed));
```

- **The value has every field**, with the types `readTypeTree()` gives them: 64-bit integers are
  `bigint`, byte vectors are `Uint8Array`. A missing or unknown field, a wrong type and a number out
  of range throw, with the field's path in the message.
- **Only a `number` in a `float` field is rounded**, to the nearest 32-bit float.
- **The third argument** gives the byte order, `bigEndian`, and the types of `[SerializeReference]`
  data, `refTypes`. The result of `readSerializedFile()` has both.
- **An unchanged object gives its own bytes.** This holds for every object in the test bundles of this
  repository. It cannot hold for what `readTypeTree()` does not return:
  - padding that is not zeros, which is written as zeros;
  - a `bool` byte other than 0 and 1, which is written as 1;
  - text that is not valid UTF-8, which has U+FFFD in place of the invalid bytes;
  - a NaN with unusual bits: a signalling NaN in a `float` field becomes a quiet one, and Firefox and
    Safari give every NaN the same bits.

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
| `edit(env)` | The `Edits` of an `env` that `load()`, `open()` or `loadPath()` returned. |
| `Edits` | `setTextAsset(object, content)`, `setTexture2D(object, image)`, `setValue(object, value)` and `setBytes(object, bytes)` change one object: one of `env.objects`, or the `reader` of an asset. `save()` returns the changed files. |
| `TextureImage` | What `setTexture2D()` takes: `{ width, height, format, mipCount, data }`. |
| `SavedFile` | What `save()` returns for each file: `{ name, data }`. |
| `writeSerializedFile(data, changes)` | The SerializedFile `data` with the objects in `changes`, a `Map` from path id to new bytes, replaced. Returns a new `Uint8Array`. |
| `writeTypeTree(nodes, value, file)` | The bytes of an object, from the type tree `nodes` it was read with, its `value` as `readTypeTree()` returns it, and the `bigEndian` and `refTypes` of its file. Returns a new `Uint8Array`. |
| `writeBundle(header, files)` | An uncompressed UnityFS bundle with `files`, for the format version and Unity versions in `header`. Returns a new `Uint8Array`. |

Full JSDoc is in the package's type declarations, so your editor shows it on hover.

## Supported

- SerializedFile formats 9 to 23 (Unity 3.5 to 6000.6), little- and big-endian, with and without type
  trees.
- Everything `readTypeTree()` returns, `[SerializeReference]` data included.
- UnityFS bundle formats 6 to 8, with less than 2 GiB of files.

Two details matter only for unusual SerializedFiles:

- When objects share bytes and one of them changes, the changed one gets a place of its own. The
  others keep their bytes.
- Bytes that belong to no object count as padding. After a changed object they can be cut, or filled
  with zeros.

## Not supported

- Adding or removing objects, and adding, removing or renaming files.
- Encoding pictures: `setTexture2D()` takes data that is already encoded.
- `setTexture2D()` and `setValue()` in a file without type trees.
- Turning values back into bytes for an object without a type tree: you supply the bytes.
- Compressing bundles.
- Writing `UnityWeb`, `UnityRaw` and `UnityWebData` files, or changing anything inside one.
- SerializedFile formats 2 to 8 (before Unity 3.5), which throw `UnsupportedError`.
- Files of Unity 6000.7 and later (SerializedFile format 26, UnityFS format 9), which throw
  `UnsupportedError`.

## Errors

The methods of `edit(env)` that change an object:

- `UnsupportedError`:
  - an object in a `UnityWeb`, `UnityRaw` or `UnityWebData` file, or in a bundle inside one;
  - `setTexture2D()` or `setValue()` for an object without a type tree.
- `TypeError`: `setTextAsset()` or `setTexture2D()` for an object of another class.
- `RangeError`:
  - text with a lone surrogate;
  - a `TextAsset` of 2 GiB or more;
  - a negative or fractional `width` or `height`, or a `mipCount` below 1.
- `Error`: an object that is not from this `env`.
- What reading the object throws, and for `setValue()` and `setTexture2D()` what `writeTypeTree()`
  throws.

`save()` throws what `writeSerializedFile()` and `writeBundle()` throw, with the names of the files in
front of the message.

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

`writeTypeTree()`, with the field's path in the message:

- `TypeError`: a missing field, a value of the wrong type, or a field the type tree does not have.
- `RangeError`:
  - a number the field cannot hold;
  - text with a lone surrogate;
  - `[SerializeReference]` data of a type that is not in `refTypes`, or an entry named like the one
    that ends the list in Unity 2019.3 to 2020.
- `UnsupportedError`:
  - an empty list of nodes;
  - the type tree of a Unity 6000.7 script with `[SerializeReference]` fields;
  - a type in `refTypes` without a type tree;
  - an `EntityId` of a size other than 4 or 8 bytes;
  - a class with two fields of one name.
- `CorruptError`: a type tree whose array or pair lacks a node.

`writeBundle()`:

- `RangeError`:
  - a path or Unity version with a NUL or a lone surrogate;
  - file flags that are not an unsigned 32-bit integer;
  - files of 2 GiB or more together.
- `UnsupportedError`: a header that is not UnityFS, or a format version outside 6 to 8.

## How it is tested

- Every SerializedFile in the test bundles of this repository but those of Unity 6000.7, formats 21
  to 23, all little-endian:
  - with no changes, the output equals the input byte for byte;
  - with an object longer, shorter or empty, and with all objects changed at once, the output is
    read back and compared with the input and the change.
- Hand-built files, for formats 9 to 20, big-endian files and objects that share bytes.
- Every object with a type tree in those files: written from what `readTypeTree()` returned, it has the
  same bytes. Hand-built type trees cover big-endian data and what no test bundle has.
- Every UnityFS bundle of this repository but those of Unity 6000.7, formats 6 to 8: written and
  read back, the paths, flags and bytes are the same. For the bundles the Unity editor built
  uncompressed, the data section equals the editor's byte for byte.
- `edit()`, on uncompressed, LZ4 and LZMA bundles of Unity 2019.4 and 6000.3: a changed `TextAsset` and
  a changed `Texture2D` are read back with the new content, and every other object and file has the
  bytes it had. The fixtures have no texture from before Unity 5.2, so that layout is hand-built.
- UnityPy read outputs once, outside this repository's tests: bundles saved with a changed `TextAsset`
  or `Texture2D`, with the new content and the other objects unchanged; changed SerializedFiles, with the same
  objects; objects written from changed values, with the same values; and every written bundle, with
  the same files.

## Requirements

Node.js 20.19+ or 22.12+ (`engines`: `^20.19.0 || >=22.12.0`), like `unity-asset-reader`, for
both `import` and `require`. Browsers and Web Workers: ES2020.

## Acknowledgements

- [UnityPy](https://github.com/K0lb3/UnityPy) (MIT, © K0lb3): the layout of the header and the
  object table, of UnityFS bundles, and of objects with a type tree, is ported from it, and so is which
  fields of a `Texture2D` change together.

The full list is in the [repository README](https://github.com/fatal10110/unity-asset-reader/blob/main/README.md#acknowledgements).

## License

MIT. The file layouts port parts of UnityPy (MIT); see
[`NOTICE`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/write/NOTICE).
