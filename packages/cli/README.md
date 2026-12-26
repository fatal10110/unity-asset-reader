# unity-asset-reader-cli

[![npm version](https://img.shields.io/npm/v/unity-asset-reader-cli?logo=npm)](https://www.npmjs.com/package/unity-asset-reader-cli)

Look inside Unity AssetBundles from your terminal, and pull their assets out as ordinary files:
PNG images, WAV audio, OBJ or glTF models, animated scenes, Spine skeletons, fonts, videos, text.
No code to write, and no Unity, .NET or native tool to install.

```bash
npx unity-asset-reader-cli ls ui.bundle
npx unity-asset-reader-cli extract ui.bundle -o out/
```

An AssetBundle is the file format Unity games ship their assets in. To use the assets in your own
program instead, use the
[`unity-asset-reader`](https://github.com/fatal10110/unity-asset-reader/blob/main/README.md)
packages this tool is built on.

| Command | What it does |
|---|---|
| [`ls`](#ls-list-the-objects) | List the assets |
| [`info`](#info-what-is-in-it) | Show the container, the Unity version and a count per class |
| [`extract`](#extract-write-the-assets-as-files) | Save the assets as files |
| [`dump`](#dump-one-object-as-json) | Print one asset's fields as JSON |
| [`diff`](#diff-what-changed-between-two-builds) | List what changed between two builds |

## Install

Run it once through `npx`, as above, or install it:

```bash
npm install --global unity-asset-reader-cli
unity-asset-reader-cli --help
```

It needs Node.js 20.19+ or 22.12+ (`^20.19.0 || >=22.12.0`). The command is
`unity-asset-reader-cli`; the `unity-asset-reader` package is the parser library, which has no
command.

## What it reads

Every command takes **one file or one directory** (`diff` takes two, one per build):

- **A file:** an AssetBundle, a `.assets` file or a WebGL `.data` file. The `.resS` and `.resource`
  files Unity writes next to it, with pixels and audio, are loaded too. So are the files a `.assets`
  file depends on, from the same directory.
- **A directory:** every file below it, loaded together, so that assets that point into another
  bundle resolve. To read several bundles at once, pass their directory; several paths and glob
  patterns are refused.

Gzip-wrapped files (a web server's `.gz`) and brotli-compressed ones (a WebGL build's `.br`) are
unwrapped. A file of 2 GiB or more, or one that unpacks to 2 GiB or more in total, is refused.
[`loadPath()`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/node/README.md)
does the loading, and its README has the details.

### Files that cannot be read: `--skip-errors`

One file that cannot be read, such as a `.zip` in the folder or a damaged bundle, fails the whole
command. With `--skip-errors`, `ls`, `info`, `extract` and `dump` leave it out and go on with the
others:

```bash
npx unity-asset-reader-cli ls build/ --skip-errors
```

```text
left out: build/notes.zip: notes.zip: unsupported container: zip (extract the archive first)
```

- Each file left out is reported on standard error, with its path and the error. A file inside a
  bundle is named by the bundle and its path in there: `ui.bundle: CAB-f04fab77212e693fb63bdad7458f66fe`.
- The exit status is then 1, even when everything else worked. When nothing is left out, the flag
  changes nothing.
- A bundle's `AssetBundle` object, which lists the project paths of its assets, can be damaged too.
  `ls` and `extract --manifest` then report it, with its path id, and leave those paths empty.
- The path you give still fails the command when it does not exist or cannot be listed.
- `diff` refuses the flag: a file left out of one build would show up as removed or added assets.

### Files that do not say which Unity version built them: `--unity-version`

A bundle can be built without its Unity version (`AssetBundleStripUnityVersion`). `info` then shows
`Unity 0.0.0`, and `extract` reports its textures as `unsupported`, because their layout depends on
the version. If you know the version, pass it, to any command:

```bash
npx unity-asset-reader-cli extract ui.bundle -o out/ --unity-version 2022.3.10f1
```

- A version that a file or its bundle records always wins, so on such files the option changes
  nothing.
- It is one version for all the files loaded. In `diff` it is used for both builds, so two builds
  from different Unity versions that both do not record theirs are not supported. When only one of
  them does not, pass that one's version.
- Name the version in full, such as `2022.3.10f1`. Anything else is an error, with exit status 1
  (2 for `diff`).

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

One row per object:

| Column | What |
|---|---|
| `Type` | Its class |
| `Name` | Its name |
| `Path` | The path it had in the Unity project; empty when the bundle does not list one |
| `PathID` | Its number within its file, which other objects refer to it by |
| `Size` | Its size in bytes, without the data in a `.resS` or `.resource` file |
| `File` | The file inside the bundle that holds it |
| `FileIndex` | That file's place, from 0, in the "Files" list of `info`. It tells files of the same name apart |

- `--type Texture2D,Sprite` lists only those classes. Spell them as `ls` prints them; an unknown one
  is an error (exit status 2).
- `--json` prints a JSON array of `{ type, name, path, pathId, size, file, fileIndex }` objects
  instead, with the path id as a decimal string.
- In the table, a control character in a name or path is written as its JSON escape, such as
  `\u000a` for a line break. `diff` does the same.

### `info`: what is in it

```bash
npx unity-asset-reader-cli info ui.bundle
```

```text
Inputs:
  ui.bundle: UnityFS, format 7, Unity 2020.3.30f1, LZ4HC
Files:
  CAB-f04fab77212e693fb63bdad7458f66fe: serialized, 4548 bytes, Unity 2020.3.30f1, StandaloneWindows64, 2 objects
  CAB-f04fab77212e693fb63bdad7458f66fe.resS: resource, 64 bytes
Unity version: 2020.3.30f1
Platform: StandaloneWindows64
Objects: 2
  AssetBundle: 1
  Texture2D: 1
```

- **Inputs:** each file read from disk, those found next to a single file included. A bundle has its
  container (`UnityFS`, `UnityWeb`, `UnityRaw`), format version, Unity version and compression
  (`uncompressed`, `LZMA`, `LZ4` or `LZ4HC`; several when its blocks differ).
- **Files:** each file unpacked from them. A *serialized* file holds objects; a *resource* file
  holds raw data for them, such as pixels.
- **The rest:** the Unity versions and platforms found, and the number of objects of each class.

### `extract`: write the assets as files

```bash
npx unity-asset-reader-cli extract ui.bundle -o out/
npx unity-asset-reader-cli extract ui.bundle -o out/ --type Texture2D,AudioClip
npx unity-asset-reader-cli extract ui.bundle -o out/ --scene --spine
npx unity-asset-reader-cli extract ui.bundle -o out/ --manifest out/manifest.json
```

Writes each asset to `out/<class>/<name>.<ext>`, and prints each file it wrote. By default it writes
these six classes:

| Class | File |
|---|---|
| `Texture2D`, `Sprite` (also the sprites Unity 6000.6 stores inside a `SpriteAtlas`) | `.png` |
| `TextAsset` | the bytes as stored: `.txt` when they are UTF-8 text, `.bytes` otherwise |
| `AudioClip` | `.wav`; `.ogg` for Vorbis sound, with [`--vorbis-headers`](#vorbis-audio---vorbis-headers) |
| `Mesh` | `.obj` |
| `Shader` | `.txt`, [the text AssetStudio writes](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/shader/README.md) |

These only when you name them with `--type`:

| Class | File |
|---|---|
| `Font` | the font file as stored, `.ttf` or `.otf` |
| `VideoClip` | the video file as stored, with the extension it was imported with (`.bytes` without one) |
| any other, such as `MonoBehaviour` | `.json`, as [`dump`](#dump-one-object-as-json) prints it |

| Option | What |
|---|---|
| `-o`, `--output <dir>` | Where to write. Required. |
| `--type <T,...>` | Write only these classes. |
| `--mesh glb` | Write meshes as binary glTF instead of OBJ. Use it when a program refuses the `.obj` of a mesh without UVs or normals. |
| `--scene` | Write [animated scenes](#animated-scenes---scene). |
| `--spine` | Write [Spine skeletons](#spine-skeletons---spine). |
| `--manifest <file>` | Write [a JSON list](#what-was-written---manifest) of what became of each asset. |
| `--vorbis-headers <file>` | [Setup headers](#vorbis-audio---vorbis-headers) for Vorbis audio. |

With `--scene` or `--spine`, a class is written only when `--type` names it: `--scene --type Mesh`
writes scenes and meshes.

**File names** come from the asset names:

- When assets of one class share a name (ignoring case), all of them get their path id added:
  `logo_-2731902148048136883.png`. Those that share the path id too also get the name of the file
  they are in. If that is the same as well, as in two builds of one bundle, the second one gets
  `_2`.
- An asset without a name is named by its path id.
- Characters a file name cannot hold become `_`, and a name Windows reserves gets a `_` in front:
  `CON` is written as `_CON.txt`.
- A file name over 255 bytes, the most Linux takes, is shortened to
  `<start of the name>_<path id>_<file>.png`. The [manifest](#what-was-written---manifest) has the
  name in full.

**When an asset cannot be written**, `extract` says so on standard error and goes on with the next
one. The last line counts them:

| Reported as | What it means | Exit status |
|---|---|---|
| `skipped` | There is nothing to write, or an option is missing: an empty texture, a font without its font file, a scene with no mesh and no animation, a Vorbis clip without `--vorbis-headers`. | 0 |
| `unsupported` | This tool cannot convert it: a Direct3D shader, an MPEG clip, a class written as JSON in a bundle without type trees, a texture in a file that does not say which Unity version built it (pass [`--unity-version`](#files-that-do-not-say-which-unity-version-built-them---unity-version)). | 0 |
| `failed` | Anything else went wrong, such as corrupt data or a missing `.resS` file. | 1 |

```text
unsupported: Shader "UAR/ShaderFixture" (CAB-1dc8d26be8722a766953ce9d8a444e8c, path id 7231929552649350263): unsupported shader program type: DX11VertexSM40 (...)
extract: 11 written, 1 skipped, 1 unsupported, 0 failed (out/)
```

#### Animated scenes: `--scene`

```bash
npx unity-asset-reader-cli extract character.bundle -o out/ --scene
```

Writes each root GameObject (the top object of a scene or prefab) to `out/Scene/<name>.glb`, a
binary glTF 2.0 file. It holds the objects below it, their meshes with skins and blend shapes, and
the animation clips it plays. It holds no materials or textures. The
[animation README](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/animation/README.md#gltf-scene-export)
says what is converted.

- The clips are those the GameObject's own `Animator` or legacy `Animation` component plays. When
  they are in other bundles, pass the directory that holds them all. A clip nothing plays is not
  written.
- A GameObject further down that plays clips of its own also gets a file of its own, with those
  clips. The root's file has it without them.
- A GameObject with no mesh and no animation, such as a light, is reported as `skipped`.
- An object Unity merged into a combined mesh (static batching) gets only its own part of that mesh,
  on a second node with its name.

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

Writes each skeleton of [Spine](https://esotericsoftware.com), a 2D animation tool, to a folder of
its own, `out/Spine/<skeleton>/`:

- the skeleton data as stored: `.json`, or `.skel.bytes` for Spine's binary export;
- each atlas text as stored, `.txt`;
- each page (texture) the atlas text names, under that name, so a Spine runtime finds it next to the
  atlas. It is always PNG data. A page name over 255 bytes is shortened, so rename the page in the
  atlas text before loading it.

A skeleton whose atlas is in another bundle needs both: pass their directory. A page whose texture
is not found, or that has the same file name as another page, is reported as `failed`. A skeleton in
a bundle without type trees, or whose textures are loaded on demand, is `unsupported`.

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
- `status` is `written`, `skipped`, `unsupported` or `failed`.
- `name` is the asset's name in full, also when the file has a shorter one, and `""` when it cannot
  be read.
- The other fields are those of [`ls --json`](#ls-list-the-objects).

Some entries describe another object than the file suggests:

- A scene has the entry of its `GameObject`.
- A Spine skeleton has an entry per file, that of the `TextAsset` or `Texture2D` in it, with the
  file name as `name`. A skeleton that could not be read has the entry of its `MonoBehaviour`.
- A sprite stored inside its atlas, as Unity 6000.6 does, has the atlas's path, path id and file.
- When a damaged hierarchy leaves no root objects, `--scene` reports one failure, `scenes`, which
  has no entry.

A project path that cannot be read is reported like an asset, and its entry has `""`. The exit
status is then 1 when the data is damaged, and 0 when its layout is unsupported. It is also 1 when
the manifest cannot be written.

#### Vorbis audio: `--vorbis-headers`

Unity stores Vorbis clips without their setup headers, and none come with this tool. Pass a JSON
file that maps each header's CRC-32, in decimal, to the header:

```text
{ "<CRC-32>": { "headerBytes": "<the header, base64>", "seekBit": <bit offset of its mode list> } }
```

That is the shape of Fmod5Sharp's `vorbis_headers_converted.json`, which you obtain yourself; see
[Vorbis to Ogg](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/audio/README.md#vorbis-to-ogg)
in the audio README. A clip whose header is not in the file is reported as `unsupported`.

### `dump`: one object as JSON

```bash
npx unity-asset-reader-cli dump ui.bundle --path-id -2731902148048136883
```

Prints the object's fields, with Unity's names, as JSON. This needs the *type tree*, the description
of the fields that Unity stores in the file by default. In a bundle built without type trees,
`dump` fails with exit status 1.

- 64-bit integers are decimal strings;
- byte arrays are hex strings;
- `NaN` and infinities are `null`.

A directory of several bundles can hold the same path id more than once: each bundle's
`AssetBundle` object is path id 1. Then say which file you mean, as `ls` shows it: by index
(`--file-index 2`) or by name (`--file CAB-f04fab77212e693fb63bdad7458f66fe`).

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

Each side is one file or directory. The
[core README](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md#compare-two-builds)
says how the assets are matched up and compared. There is one line per asset that differs, with no
header, and these columns:

1. The change: `added`, `removed` or `modified`.
2. The class.
3. The path in the Unity project, or `<file>/<path id>` for an asset without one.
4. The change in size, in bytes, data in `.resS` and `.resource` files included.
5. Where each build holds it, as `old:<file index>/<path id>` and `new:<file index>/<path id>`. Pass
   these to `dump`: `old:2/-3296593717592453596` is
   `dump old/ --file-index 2 --path-id -3296593717592453596`.
6. For a modified asset, the fields that differ. This needs type trees in both builds.

Two builds that do not differ print nothing.

`--json` prints a JSON array of
`{ change, type, name, path, file, pathId, sizeDelta, old, new, fields }` objects instead:

- `old` and `new` are `{ fileIndex, pathId }`, left out for a build without the asset. `file` and
  `pathId` beside them are those of the new build, or of the old one for a removed asset.
- Path ids are decimal strings, and `path` is `""` when the asset has none.
- `fields` is left out when there is none to list.

The exit status is 0 when the builds do not differ, 1 when they do, and 2 on any error, as with the
Unix `diff` command.

### `help` and `--version`

`help`, `--help` and `-h` print the usage text, `--version` the version of this tool.

## Exit status

| Status | When |
|---|---|
| 0 | Done. Assets `extract` skips or does not support do not count as failures. |
| 1 | The input could not be read, an asset failed, `dump` found no such object or no type tree, the output could not be written (a full disk), the `--unity-version` value is not a Unity version, or [`--skip-errors`](#files-that-cannot-be-read---skip-errors) left something out. |
| 2 | The command line is wrong: an unknown command, option or `--type` class, a missing `-o` or `--path-id`, several inputs, a `--vorbis-headers` file that cannot be read, or a `--path-id` that several files have. |

`diff` is the exception:

| Status | When |
|---|---|
| 0 | The two builds do not differ. |
| 1 | They differ. |
| 2 | An error: a build that cannot be read or compared, a standard output that cannot be written, a `--unity-version` value that is not a Unity version, or a wrong command line. |

Results (the table, JSON, the list of files written) go to standard output, messages to standard
error. A command whose output is cut off, as in `ls ui.bundle | head -1`, stops printing and exits
with the status it would have had.

In the messages, a control character in a name or path is written as its JSON escape, so an
`error:` message is one line. The list of files `extract` wrote is not escaped: each line is a path
below the output directory, for scripts to use as it is.

## License

MIT. The reading and converting is done by the `unity-asset-reader` packages, which carry their
own notices; see the
[project README](https://github.com/fatal10110/unity-asset-reader/blob/main/README.md#acknowledgements).
