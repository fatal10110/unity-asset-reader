# unity-asset-reader-cli

Look inside Unity AssetBundles from your terminal, and pull their assets out as ordinary files:
PNG images, WAV audio, OBJ or glTF models, animated scenes, Spine skeletons, fonts, videos, text.
No code to write, and no Unity, .NET or native tool to install.

```bash
npx unity-asset-reader-cli ls ui.bundle
npx unity-asset-reader-cli extract ui.bundle -o out/
```

It is a thin front end over the
[`unity-asset-reader`](https://github.com/fatal10110/unity-asset-reader/blob/main/README.md)
packages, which do the reading and converting. Use those directly when you want the assets in
your own program instead.

## Install

Run it once through `npx`, as above, or install it:

```bash
npm install --global unity-asset-reader-cli
unity-asset-reader-cli --help
```

It needs Node.js 20.19 or later. The command is `unity-asset-reader-cli`, not
`unity-asset-reader`: that name is the parser library, which has no command.

## What it reads

Every command takes **one file or one directory** (`diff` takes two, one per build):

- a file: an AssetBundle, a `.assets` file, a WebGL `.data` file. Its `.resS` and `.resource`
  sidecars, and for a `.assets` file the files it depends on, are loaded from the same directory.
- a directory: every file below it, loaded together. Pointers from one bundle into another and
  the bundles' resource files resolve.
- either of these wrapped in gzip (a web server's `.gz`): it is unwrapped first.

A file of 2 GiB or more, or one that unpacks to 2 GiB or more in total, is refused.

To read several bundles together, put them in one directory and pass the directory. Several
paths and glob patterns are refused. The loading is
[`loadPath()`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/node/README.md)'s.

### Files that cannot be read: `--skip-errors`

One file that cannot be read, such as a `.zip` in the folder or a damaged bundle, fails the whole
command. With `--skip-errors`, `ls`, `info`, `extract` and `dump` leave it out and go on with the
others:

```bash
npx unity-asset-reader-cli ls build/ --skip-errors
```

```text
left out: build/notes.zip: notes.zip: unsupported container: zip
```

- Each file left out is reported on standard error, with its path and the error. A file inside a
  bundle is named by the bundle and its path in there: `ui.bundle: CAB-f04fab77212e693fb63bdad7458f66fe`.
- The exit status is then 1, even when everything else worked. When nothing is left out, the flag
  changes nothing.
- An `AssetBundle` object that cannot be read is reported the same way, with its path id, by a
  command that needs the container paths (`ls`, `extract --manifest`). The assets it lists have an
  empty path.
- The path you give still fails the command when it does not exist or cannot be listed.
- `diff` refuses the flag: a file left out of one build would show up as removed or added assets.

## Commands

### `ls`: list the objects

```bash
npx unity-asset-reader-cli ls ui.bundle
```

```text
Type         Name     Path                                 PathID                Size  File                                  FileIndex
Texture2D    checker  assets/fixtures/texture/checker.png  -2731902148048136883  204   CAB-f04fab77212e693fb63bdad7458f66fe  0
AssetBundle  texture                                       1                     148   CAB-f04fab77212e693fb63bdad7458f66fe  0
```

One row per object: its class, its name, the path it had in the Unity project (from the bundle's
container, empty when it has none), its path id, its size in bytes, the file holding it and that
file's index. The index numbers the unpacked files from 0, in the order `info` lists them under
"Files": two bundles can hold a file of the same name, and the index tells the two apart.

- `--type Texture2D,Sprite` lists only those classes. The names are spelled as `ls` prints them; an
  unknown one is a usage error (exit status 2).
- `--json` prints a JSON array of `{ type, name, path, pathId, size, file, fileIndex }` objects
  instead, with the path id as a decimal string.
- In the table, a control character in a name or path is written as its JSON escape: `\u000a` for a
  line break, `\u001b` for the start of a terminal sequence. `diff` does the same.

### `info`: what is in it

```bash
npx unity-asset-reader-cli info ui.bundle
```

Prints:

- each input file read, the sidecars, dependencies and split parts found next to a single file
  included, with its container (`UnityFS`, `UnityWeb`, ...), format version, Unity version and
  compression: for a `UnityFS` bundle the codec of its data blocks (`uncompressed`, `LZMA`, `LZ4`
  or `LZ4HC`, each distinct one when they differ), for a `UnityWeb` or `UnityRaw` file from
  before format 6 `LZMA` or `uncompressed`;
- each file unpacked from it, with the Unity version, platform and object count of the serialized
  ones;
- the Unity versions and platforms found;
- the number of objects of each class.

### `extract`: write the assets as files

```bash
npx unity-asset-reader-cli extract ui.bundle -o out/
npx unity-asset-reader-cli extract ui.bundle -o out/ --type Texture2D,AudioClip
npx unity-asset-reader-cli extract ui.bundle -o out/ --scene --spine
npx unity-asset-reader-cli extract ui.bundle -o out/ --manifest out/manifest.json
```

Writes each asset to `out/<class>/<name>.<ext>`, and prints each file it wrote.

| Class | File | Written by |
|---|---|---|
| `Texture2D`, `Sprite` (and the sprites of a Unity 6000.6 `SpriteAtlas`) | `.png` | `decodeImage()` and `encodePng()` of `unity-asset-reader-texture` |
| `TextAsset` | `.txt` when its bytes are UTF-8 text, `.bytes` otherwise; the bytes as stored | `unity-asset-reader` |
| `AudioClip` | `.wav`; `.ogg` for Vorbis, with `--vorbis-headers` | `fsb5ToWav()`, `fsb5ToOgg()` of `unity-asset-reader-audio` |
| `Mesh` | `.obj`, or `.glb` with `--mesh glb` | `meshToObj()`, `meshToGltf()` of `unity-asset-reader-mesh` |
| `Shader` | `.txt` | `shaderToText()` of `unity-asset-reader-shader` |
| `Font`, with `--type` | `.otf` when the font file starts with `OTTO`, `.ttf` otherwise; the bytes as stored | `unity-asset-reader` |
| `VideoClip`, with `--type` | the video file as stored, with the extension it was imported with (`.bytes` without one) | `unity-asset-reader` |
| any other class named with `--type` | `.json` | the object's type tree, as `dump` prints it |

- Without `--type`, `--scene` or `--spine`, it writes six classes: `Texture2D`, `Sprite`,
  `TextAsset`, `AudioClip`, `Mesh` and `Shader`.
- `--type Font,VideoClip` writes the font and video files. `dump` still prints such an object as
  JSON.
- `--type MonoBehaviour` (or any class without a converter) writes those objects as JSON. That
  needs the bundle's type trees: a bundle built with `DisableWriteTypeTree` has none.
- `--scene` and `--spine` write [scenes](#animated-scenes---scene) and
  [Spine skeletons](#spine-skeletons---spine). With either, a class is written only when `--type`
  names it: `--scene --type Mesh` writes scenes and meshes.
- A mesh without UVs or normals still has faces such as `f 3/3/3` in its `.obj`, as AssetStudio
  writes them. Some OBJ readers refuse that; pass `--mesh glb` for those.

**File names** come from the asset names:

- Characters a file name cannot hold become `_`, and a name Windows reserves for a device gets a
  `_` in front: `CON` is written as `_CON.txt`.
- Assets of one class that share a name (upper and lower case count as the same) all get their path
  id added: `logo_-2731902148048136883.png`. Those that share the path id too also get the name of
  the file they are in. So a name does not depend on the order the files are read in.
- Only assets that share all three, such as two builds of one bundle or two sprites of the same
  name in a Unity 6000.6 atlas, are numbered in the order they are read: the second one gets `_2`.
- An asset without a name is named by its path id.
- A file name has at most 255 bytes in UTF-8, extension included, the most Linux takes. A longer one
  is cut between two characters and always gets the path id and the name of the asset's file:
  `<start of the name>_<path id>_<file>.png`. Two that are the same even so are numbered as above.
  The [manifest](#what-was-written---manifest) has the name in full.
- Scenes, and the folders of Spine skeletons, are told apart the same way.

**When an asset cannot be written**, `extract` says so on standard error and goes on with the next
one. The summary counts three cases:

| Reported as | What it means | Exit status |
|---|---|---|
| `skipped` | There is nothing to write, or an option is missing: an empty texture (a dynamic font's, 0 x 0 pixels), a font without its font file, a GameObject with no mesh and no animation to write, a Vorbis clip without `--vorbis-headers`. | 0 |
| `unsupported` | The packages do not convert it, by design: a Direct3D shader, an MPEG clip, a class without a converter in a bundle without type trees. | 0 |
| `failed` | Anything else went wrong, such as corrupt data or a missing `.resS` file. | 1 |

```text
unsupported: Shader "UAR/ShaderFixture" (CAB-1dc8d26be8722a766953ce9d8a444e8c, path id 7231929552649350263): unsupported shader program type: DX11VertexSM40 (...)
extract: 11 written, 1 skipped, 1 unsupported, 0 failed (out/)
```

#### Animated scenes: `--scene`

```bash
npx unity-asset-reader-cli extract character.bundle -o out/ --scene
```

Writes each root GameObject, of scenes and prefabs alike, to `out/Scene/<name>.glb` (binary
glTF 2.0): its hierarchy, its meshes with their skins and blend shapes, and the clips it plays as
animations. That is `sceneToGltf()` of `unity-asset-reader-animation`, whose
[README](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/animation/README.md)
says what is converted. There are no materials or textures in the file.

- The clips are those of the GameObject's own `Animator` (the ones its controller lists, and those
  an override controller puts in their place) or legacy `Animation`.
- A GameObject further down that plays clips of its own gets a file of its own too, with its
  hierarchy and those clips. The root's file has it without them.
- A clip that no loaded `Animator` or `Animation` plays is not written. When the controller or the
  clips are in other bundles, pass the directory that holds them all.
- A GameObject with no mesh and no animation to write, such as a light, is reported as `skipped`.
- A statically batched object gets only its own part of the combined mesh, on a second node with its
  name, because the combined vertices are placed already.

#### Spine skeletons: `--spine`

```bash
npx unity-asset-reader-cli extract heroes.bundle -o out/ --spine
```

```text
Spine/hero_SkeletonData/hero.json
Spine/hero_SkeletonData/hero.atlas.txt
Spine/hero_SkeletonData/hero.png
Spine/hero_SkeletonData/hero2.png
```

Writes each skeleton `spineSkeletons()` of `unity-asset-reader-spine` finds to a folder of its own,
`out/Spine/<skeleton>/`, called after its `SkeletonDataAsset`:

- the skeleton data as stored: `.json`, or `.skel.bytes` for Spine's binary export;
- each atlas text as stored, `.txt`;
- each page the atlas text names, under that name, so a Spine runtime finds it next to the atlas.
  It is always PNG data. A page name over 255 bytes is shortened like any other, so rename the page
  in the atlas text before loading it.

A skeleton whose atlas is in another bundle needs both: pass their directory. A page that none of
the atlas's textures is called after, or whose file name another page of the skeleton has, is
reported as `failed`. A skeleton in a bundle without type trees, or with on-demand textures, is
`unsupported`.

#### What was written: `--manifest`

`--manifest <file>` also writes a JSON array with one entry for each asset `extract` handled, the
ones it could not write included:

```json
[
  {
    "output": "TextAsset/hello.txt",
    "status": "written",
    "type": "TextAsset",
    "name": "hello",
    "path": "assets/fixtures/shared/hello.txt",
    "pathId": "-4527522604521991290",
    "file": "CAB-71fca072df859359e7a6b09ff7151c53",
    "fileIndex": 0
  }
]
```

- `output` is relative to the `-o` directory, and `""` when no file was written.
- A scene's entry is its `GameObject`'s. A Spine skeleton has an entry per file, each that of the
  `TextAsset` or `Texture2D` in it. One that could not be grouped has its `MonoBehaviour`'s.
- When a damaged hierarchy leaves no roots to go by, `--scene` reports one failure, `scenes`, which
  has no entry.
- `status` is `written`, `skipped`, `unsupported` or `failed`.
- `name` is the asset's name in full, also when the file has a shorter one, and `""` when it cannot
  be read. In the entry of a Spine file it is the file's name before any shortening.
- The other fields are those of `ls --json`: the class, the container path (`""` without one), the
  path id as a decimal string, and the file inside the bundle that holds the asset, with its index.
  A sprite of a Unity 6000.6 atlas has the atlas's.

A container path that cannot be read is reported like an asset, and its entry has `""`. The exit
status is 1 when reading it failed, and stays 0 when the bundle's layout is unsupported. A manifest
that cannot be written gives exit status 1.

#### Vorbis audio: `--vorbis-headers`

FMOD leaves each Vorbis clip's setup header out of the bank, and none ships with these packages.
Pass a JSON file that maps each header's CRC-32, in decimal, to the header:

```text
{ "<CRC-32>": { "headerBytes": "<the header, base64>", "seekBit": <bit offset of its mode list> } }
```

That is the shape of Fmod5Sharp's `vorbis_headers_converted.json`, which you obtain yourself; see
[Vorbis to Ogg](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/audio/README.md)
in the audio package. A clip whose CRC is not in the file is reported as unsupported.

### `dump`: one object as JSON

```bash
npx unity-asset-reader-cli dump ui.bundle --path-id -2731902148048136883
```

Prints the object's fields as its type tree describes them (`readTypeTree()`), as JSON:

- 64-bit integers are decimal strings;
- byte arrays are hex strings;
- `NaN` and infinities are `null`, as `JSON.stringify` writes them.

A directory of several bundles can hold the same path id more than once (each bundle's
`AssetBundle` object is path id 1). Then name the file with `--file`, as `ls` shows it:
`--file CAB-f04fab77212e693fb63bdad7458f66fe`. When the files share a name too, as in an old and a
new build of one bundle, use the index `ls` shows instead: `--file-index 2`.

### `diff`: what changed between two builds

```bash
npx unity-asset-reader-cli diff old/ new/
```

```text
modified  Texture2D    assets/fixtures/diff/changed.png        +2048  old:2/-3296593717592453596,new:2/-3296593717592453596  m_Width,m_CompleteImageSize,m_TextureFormat,m_StreamData
modified  AssetBundle  CAB-b6ec7271e16d6169fe23b363bfe34b24/1  0      old:2/1,new:2/1                                        m_PreloadTable,m_Container
removed   Texture2D    assets/fixtures/diff/removed.png        -1216  old:2/4239150573417926503
added     Texture2D    assets/fixtures/diff/added.png          +1216  new:2/-4259366202166429128
```

Each side is one file or directory, read as above. The assets are matched up and compared by the
core library's
[`diff()`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md#compare-two-builds),
which says how. One line per asset that was added, removed or modified, with no header:

- the change: `added`, `removed` or `modified`;
- its class;
- its container path, or, for an asset without one, its file and path id as `<file>/<path id>`;
- its size in the new build less its size in the old one, in bytes, streamed data included;
- where each build holds it, as `old:<file index>/<path id>` and `new:<file index>/<path id>`, comma
  separated: both for a modified asset, one for an added or removed one. The file index tells files
  of the same name apart, and is that of `ls` on the same build. `old:2/-3296593717592453596` is
  `dump old/ --file-index 2 --path-id -3296593717592453596`;
- for a modified asset whose two sides have type trees, the top-level fields that differ, comma
  separated. Empty when only bytes no field shows differ.

Two builds that do not differ print nothing. `--json` prints a JSON array of
`{ change, type, name, path, file, pathId, sizeDelta, old, new, fields }` objects instead, with path
ids as decimal strings, `path` `""` when the asset has none, as in `ls --json`, and `fields` left out
where the line above has none to list. `old` and `new` are `{ fileIndex, pathId }`, left out for a
build without the asset; `file` and `pathId` beside them are the new build's, except for a removed
asset.

`diff` has exit statuses of its own: 0 when the builds do not differ, 1 when they do, 2 on any
error, so a script can test for changes as it would with the `diff` command.

### `help` and `--version`

`help`, `--help` and `-h` print the usage text, `--version` the version of this tool.

## Exit status

| Status | When |
|---|---|
| 0 | Done. Assets `extract` skips or does not support do not count as failures. |
| 1 | The input could not be read, an asset failed, an output file or standard output could not be written (a full disk), or [`--skip-errors`](#files-that-cannot-be-read---skip-errors) left something out. |
| 2 | The command line is wrong: an unknown command, option or `--type` class, a missing `-o` or `--path-id`, several inputs. |

`diff` is the exception:

| Status | When |
|---|---|
| 0 | The two builds do not differ. |
| 1 | They differ. |
| 2 | An error: a build that cannot be read or compared, a standard output that cannot be written, or a wrong command line. |

A command whose output is cut off by its reader, as in `ls ui.bundle | head -1`, stops printing and
exits with the status it would have had: `diff old/ new/ | head -8` still gives 1 when they differ.

Messages go to standard error; results (the table, JSON, the files written) to standard output.
The reports of `ls`, `extract` and `--skip-errors`, and the output of `info`, write control
characters as the table of [`ls`](#ls-list-the-objects) does, so each report is one line.

## License

MIT. The reading and converting is done by the `unity-asset-reader` packages, which carry their
own notices; see the
[project README](https://github.com/fatal10110/unity-asset-reader/blob/main/README.md#acknowledgements).
