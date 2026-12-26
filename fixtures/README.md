# Fixtures and goldens

Shared test data for every reader package. Nothing here is published. It holds two kinds of file:

- **Fixtures:** small Unity bundles. Most are built with our own Unity project; the oldest are
  written by a script. No third-party game data, ever (R11).
- **Goldens:** what an independent tool, the *oracle*, says each fixture contains. UnityPy is the
  oracle for parsing, AssetStudio `c37af7d` for export output, and the Unity editor for the humanoid
  muscle-to-bone conversion, the values of a Mecanim clip between its keys and the pixels of texture
  mip levels, cubemap faces, array slices and 3D slices, and Imagination's PVRTC decoder for PVRTC textures below 2 x 2 blocks (plan §5).
  Goldens never come from this library's own output (R12).

This page says what each fixture is and how each golden was made. [`BUILDING.md`](BUILDING.md) says
how to build the fixtures with Unity.

## Common tasks

- **Find the fixture for a feature:** start with [Fixtures at a glance](#fixtures-at-a-glance), then
  read its section below.
- **Use a fixture in a test:** import [`helpers.ts`](helpers.ts) by relative path (`loadFixture`,
  `golden`, `assertMatchesGolden`). A fixture is named by its path under `bundles/`.
- **Add or change a fixture:**
  1. Build it. An M1 container fixture: add an entry to `FIXTURES` in `scripts/make-fixtures.py`. An
     editor fixture: follow [`BUILDING.md`](BUILDING.md).
  2. Rerun the oracle scripts, as [Regenerating](#regenerating) shows.
  3. Run `npm test`.
  4. Commit the goldens. Never hand-edit `goldens.json`.
- **Understand an `oracleNote`, an `oracleError` or a cross-check hash:** see [Oracle
  notes](#oracle-notes).

## Files

```
bundles/          M1 container fixtures (generated, see below)
bundles/editor/   editor-built bundles, one folder per Unity version and build variant
BUILDING.md       how the editor-built bundles were made, and how to rebuild them
goldens.json      what the oracle says each fixture unpacks to and contains
assetstudio-export-goldens.json  what AssetStudio exports for each Texture2D, Mesh, AudioClip, TextAsset, Shader, AnimationClip
tpk-trees.json    Unity's player type trees of a class from 2019.1, from UnityPy's TPK
shader-layouts.json  UnityPy's synthetic Shader objects, one per type tree layout (#237)
helpers.ts        loadFixture / golden / assertMatchesGolden, typed golden shapes
```

Fixtures are named by their path under `bundles/` (`lz4.bundle`,
`editor/6000.3.25f1/lz4/main`).

Other files here, each described further down or in `BUILDING.md`:

- `modern-goldens.json`: UnityPy 1.25.4 goldens of the Unity 6000.6.4f1 (format 23) fixtures, kept
  apart from `goldens.json` (`BUILDING.md` section 13).
- `unity-tool-goldens.json`: what Unity's own `WebExtract` and `binary2text` give for the Unity
  6000.7.0f1 fixtures, which UnityPy 1.25.4 cannot read (plan §5, `BUILDING.md` section 39).
- `humanoid-unity-goldens.json`: the Unity editor's poses for the humanoid fixture clips (plan §5,
  `BUILDING.md` section 28).
- `humanoid2-unity-goldens.json`: the same for the second and third humanoid rigs (`BUILDING.md`
  section 31).
- `clip-sample-unity-goldens.json`: the values the Unity editor plays at and between the keys of
  Mecanim clips (plan §5, `BUILDING.md` section 35).
- `texture-pixel-unity-goldens.json`: the Unity editor's pixels of every mip level of the `mips`
  textures (plan §5, `BUILDING.md` section 29).
- `texture-layer-pixel-unity-goldens.json`: the Unity editor's pixels of every level of each
  cubemap face, array slice and 3D depth slice of the `cube-array-3d` textures (plan §5,
  `BUILDING.md` sections 29 and 32).
- `pvrtc-small-goldens.json`: generated PVRTC blocks of textures below 2 x 2 blocks, and the pixels
  Imagination's own decoder makes of them (plan §5, `BUILDING.md` section 33).
- `assetstudio-fixture-cross-checks.json`, `assetstudio-modern-cross-checks.json`: AssetStudio
  reference pixels for plain formats and variant sprites
  ([below](#plain-format-and-half-scale-variant-assetstudio-references)).
- `assetstudio-rgb48.json`: AssetStudio's executed `DecodeRGB48` output (`BUILDING.md` section 13).
- `rotate90-experiment.json`: the Rotate90 experiment's report, not a pixel golden
  ([below](#rotate90-experiment)).

## Fixtures at a glance

Paths are under `bundles/`; editor fixtures are under `bundles/editor/<editor version>/`. The last
column is the [`BUILDING.md`](BUILDING.md) section that builds them.

| Fixture | Editors | What it covers | Here | BUILDING.md |
|---|---|---|---|---|
| `*.bundle`, `webdata.data`, `gzip-lz4.bundle.gz` | none: written by `scripts/make-fixtures.py` | container shapes and compression only (layers 1–2) | [M1 container fixtures](#m1-container-fixtures-bundlesbundle) | — |
| `{lz4,lzma,uncompressed,lz4-notypetree}/{shared,main,texture,<variant>}` | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.25f1 | a TextAsset, a ScriptableObject with every kind of field, a one-triangle Mesh, a 4x4 Texture2D, the manifest | [Base variants](#base-variants) | 1-4 |
| `registry/refs` | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.25f1 | `[SerializeReference]` registry | [Registry](#registry) | 5 |
| `plain/textures` | 6000.3.25f1 | the 17 plain texture formats | [Plain textures](#plain-textures) | 6 |
| `more-plain/textures` | 2019.4.41f2, 6000.6.4f1 | R8, RG16, RG32, RGB48, RGBA64; 6000.6 also eight signed formats | [2019.4 acceptance fixtures](#20194-acceptance-fixtures-and-rotation-probes) | 13, 14 |
| `block/windows`, `block/android`; `block/ios` | 2022.3.62f3, 6000.3.25f1; `ios`: 2019.4.41f2 | BCn, ETC, EAC, ASTC and Crunch; PVRTC | [Block and Crunch textures](#block-and-crunch-textures) | 8, 9 |
| `signed-eac/android` | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.26f1, 6000.6.4f1 | `EAC_R_SIGNED`, `EAC_RG_SIGNED` | [Signed EAC](#signed-eac) | 21 |
| `stripped/lz4`, `stripped/uncompressed` | 2020.3.30f1, 2022.3.62f3, 6000.3.25f1 | a version-stripped bundle (`"0.0.0"`) | [Version-stripped bundles](#version-stripped-bundles) | 7 |
| `material/{lz4,lz4-notypetree,lz4-stripped}/material` | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.25f1 | three Material layouts | [Materials](#materials) | 10 |
| `{lz4,lz4-notypetree,stripped}/{audio,font,video}` | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.25f1 | AudioClip (PCM, Vorbis), Font, VideoClip | [Audio, font and video](#audio-font-and-video) | 11 |
| `{lz4,lz4-notypetree,stripped}/adpcm` | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.26f1 | IMA ADPCM AudioClips | [Audio, font and video](#audio-font-and-video) | 11 |
| `lz4/audiohdr` | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.26f1 | five AudioClips for the FSB5 sample header paths (#289) | — | 11 |
| `shader/{lz4,lz4-notypetree}/<target>` | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.26f1, 6000.6.4f1 | two shaders, for `windows` (DX11), `android` (GLES3, Vulkan) and, in 2020.3, 2022.3 and 6000.3.26f1, `ios` (Metal) | [Shaders](#shaders) | 18 |
| `shader-variants/lz4/<target>` | 2022.3.62f3, 6000.3.26f1, 6000.6.4f1 | shader variants in `m_PlayerSubPrograms` (#283) | — | 18 |
| `sprite/sprites` | 2019.4.41f2, 2022.3.62f3, 6000.3.25f1, 6000.6.4f1 | 22 Sprites and two Sprite Atlas V1 assets | [Sprites](#sprites) | 12, 13 |
| `sprite-v2/sprites`, `sprite-v2-rect/sprites` | 6000.6.4f1 | the same sprites in native Sprite Atlas V2 | [Format coverage](#format-coverage) | 13 |
| `variant/sprites` | 2019.4.41f2, 6000.6.4f1 | a master atlas and its half-scale variant | [AssetStudio references](#plain-format-and-half-scale-variant-assetstudio-references) | 13, 14 |
| `split-alpha/sprites` | 2019.4.41f2 | sprites on an Android ETC1 texture with split alpha | [2019.4 acceptance fixtures](#20194-acceptance-fixtures-and-rotation-probes) | 14 |
| `rotation-probe/sprites`, `legacy-probe/sprites` | 2019.4.41f2 | native rotation probes (no Rotate90) | [2019.4 acceptance fixtures](#20194-acceptance-fixtures-and-rotation-probes) | 14 |
| `spine/...` | 2019.4.41f2 | Spine skeletons as spine-unity stores them | [Spine](#spine) | 19 |
| `mesh/{lz4,lz4-notypetree}/...` | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.26f1; skinned meshes also 6000.6.4f1 | meshes made from code, compressed and skinned ones included | — | 20 |
| `animator/{lz4,lz4-notypetree}/animator` | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.26f1, 6000.6.4f1 | `Avatar`, `AnimatorController`, `Animator`, `AnimatorOverrideController` | — | 22 |
| `animation/{lz4,lz4-notypetree}/animation` | the same five | six AnimationClips | — | 23 |
| `scene/{lz4,lz4-notypetree}/scene` | the same five | `GameObject`, `Transform`, `MeshFilter`, `MeshRenderer`, `SkinnedMeshRenderer` | — | 24 |
| `legacy-animation/{lz4,lz4-notypetree}/legacy-animation` | the same five | a legacy `Animation` component | — | 25 |
| `clip-samples/{lz4,lz4-notypetree}/clip-samples` | 6000.3.26f1 | Mecanim clips whose values change between keys, sampled in the Unity editor | — | 35 |
| `textured-mesh/{lz4,lz4-notypetree}/textured-mesh` | 6000.3.26f1 | a mesh of two submeshes with their Materials and Texture2Ds | — | 37 |
| `ui-animation/{lz4,lz4-notypetree}/ui-animation` | the same five | a `RectTransform` UI hierarchy and its clip | — | 26 |
| `humanoid/lz4/humanoid` | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.26f1, 6000.6.4f1 | the input of the humanoid oracle | — | 28 |
| `humanoid2/lz4/humanoid2` | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.26f1, 6000.6.4f1 | two more humanoid rigs for the humanoid oracle: rotated bind pose, fingers, UpperChest; no UpperChest | — | 31 |
| `mips/windows`, `mips/android` | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.26f1, 6000.6.4f1 | mipmapped Texture2Ds, every level its own pixels: RGBA32, DXT1, DXT5, BC7; ETC2, ASTC | — | 29 |
| `diff/{v1,v2,v1-notypetree,v2-notypetree}/...` | 2019.4.41f2 | two builds of one project with known changes, for `diff()` | — | 30 |
| `cube-array-3d/windows`, `cube-array-3d/android` | 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.26f1, 6000.6.4f1 | `Cubemap`, `Texture2DArray`, `Texture3D`, every level, face and slice its own pixels: RGBA32, DXT1, BC7; ETC2, ASTC (2019.4: RGBA32 `Texture3D` only) | — | 32 |
| `cubemap-array/{lz4,lz4-notypetree}/{windows,android,streamed}` | 2022.3.62f3, 6000.3.26f1 | `CubemapArray`, every level and face its own pixels: RGBA32, DXT1, BC7; ETC2, ASTC, UNorm and sRGB; `streamed` keeps its image data in a `.resS` | — | 38 |
| `{lz4,lzma,uncompressed,lz4-notypetree}/...`, `stripped/...`, `scene/...`, `mesh/...`, `shader/...` | 6000.7.0f1 | UnityFS 9 and SerializedFile 26: the same bundles as the other editors' | [Format coverage](#format-coverage) | 39 |
| `nested/lz4/nested` | 6000.7.0f1 | two scripts of nested classes, whose type trees take more nodes than the metadata has bytes | — | 39 |
| `references/{lz4,lz4-notypetree}/references` | 6000.7.0f1 | `[SerializeReference]` data: null, shared, nested and self-referencing objects, generic and nested types | — | 39 |

## Editor-built fixtures (`bundles/editor/`)

Built with our own Unity projects, per plan §5 and R11. The base variants below come from four
editors (table); later fixtures add 6000.3.26f1 (6000.3.25f1 was no longer installed) and
6000.6.4f1 (format 23, `BUILDING.md` section 13). All bundles of 2022.3.62f3 come from one project
(`BUILDING.md` section 36). The
project itself is not committed (R2: no C#); [`BUILDING.md`](BUILDING.md) holds
its sources and the batch-mode command.

| Editor | UnityFS | SerializedFile | Registry |
|---|---|---|---|
| 2019.4.41f2 | v7 | **21** | `[SerializeReference]` v1 |
| 2020.3.30f1 | v7 | **22** | `[SerializeReference]` v1 |
| 2022.3.62f3 | v8 | **22** | `[SerializeReference]` v2 |
| 6000.3.25f1 | v8 | **22** | `[SerializeReference]` v2 |

### Base variants

Each editor has four variants - `lz4`, `lzma`, `uncompressed`, and
`lz4-notypetree` (built with `DisableWriteTypeTree`) - and each variant four
bundles:

- `shared` - one TextAsset (UTF-8 incl. a 4-byte emoji)
- `main` - one ScriptableObject (MonoBehaviour, class 114) covering int32, int64
  below -2^53, UInt64 max, float -0 / +Infinity / NaN, double, bool, byte,
  string, enum, lists, `byte[]`, nested structs, a PPtr into `shared` (a
  cross-file external) and a `[SerializeReference]` field; plus a one-triangle
  Mesh, whose vertex data is inline `TypelessData` (36 bytes)
- `texture` - one 4x4 RGBA32 Texture2D, no mips. Its `image data` is an empty
  `TypelessData`; the 64 pixel bytes live in a `.resS` node of the bundle
- `<variant>` - the AssetBundleManifest bundle Unity writes with every build

### Registry

Each editor also has `registry/refs` (uncompressed, #96): a ScriptableObject
with 13 `[SerializeReference]` entries, so version 1 entry keys go past
`00000009`, and a ref type with a `[SerializeReference]` field of its own,
whose type tree carries a nested `ManagedReferencesRegistry` node
([`BUILDING.md`](BUILDING.md) section 5).

### Plain textures

6000.3.25f1 also has `plain/textures` (uncompressed, #31): one 8x5 Texture2D in
each of the 17 plain formats the texture package converts in TS, pixels written
by script and kept inline ([`BUILDING.md`](BUILDING.md) section 6).

### Block and Crunch textures

The block and Crunch formats (#32) are in three uncompressed bundles, one
32x16 (PVRTC: 32x32) Texture2D per format with a full mip chain, compressed by
the editor and kept inline ([`BUILDING.md`](BUILDING.md) sections 8 and 9):

| Bundle | Target | Formats |
|---|---|---|
| `6000.3.25f1/block/windows` | StandaloneWindows64 | DXT1, DXT5, BC4, BC5, BC6H, BC7, DXT1Crunched, DXT5Crunched |
| `6000.3.25f1/block/android` | Android | ETC_RGB4, ETC2_RGB, ETC2_RGBA1, ETC2_RGBA8, EAC_R, EAC_RG, ETC_RGB4Crunched, ETC2_RGBA8Crunched, ASTC 4x4/5x5/6x6/8x8/10x10/12x12, ASTC_HDR_4x4, ASTC_HDR_12x12 |
| `2019.4.41f2/block/ios` | iOS | PVRTC_RGB2, PVRTC_RGBA2, PVRTC_RGB4, PVRTC_RGBA4 |

Unity 6 no longer compresses PVRTC, hence the 2019.4 bundle. No fixture editor
writes ATC (its `TextureFormat` no longer has it), and every one of them writes
Unity's own Crunch (2017.3+), not the original: those are covered without a
fixture (see Oracle notes).

### Signed EAC

The importer never compresses to signed EAC, but the `Texture2D` constructor
accepts it: `signed-eac/android` (lz4, Android) of 2019.4.41f2, 2020.3.30f1,
2022.3.62f3, 6000.3.26f1 and 6000.6.4f1 each hold one 32x16 `EAC_R_SIGNED` and one
`EAC_RG_SIGNED` Texture2D an editor script made from etc2comp's blocks, image
data inline ([`BUILDING.md`](BUILDING.md) section 21, #288).

### Version-stripped bundles

6000.3.25f1, 2022.3.62f3 and 2020.3.30f1 also have `stripped/lz4` and `stripped/uncompressed`
(#104): the `hello.txt` TextAsset built with `AssetBundleStripUnityVersion`, so
the bundle header and the SerializedFile both record `"0.0.0"` as the editor.
The first two pairs set archive flag 0x200 (block padding, flags `0x243`); the
2020.3.30f1 pair predates that and does not (`0x43`)
([`BUILDING.md`](BUILDING.md) section 7).

### Materials

Each editor also has `material/lz4/material`, `material/lz4-notypetree/material`
and `material/lz4-stripped/material` (#40): one Material with its serialized
fields set to values other than their defaults, except an empty
`m_BuildTextureStacks`, a null `_BumpMap` texture and `_NegZero`, which Unity
saves as `+0`. Each is built with type trees, without (`DisableWriteTypeTree`) and
version-stripped (`AssetBundleStripUnityVersion`, `"0.0.0"`). Its shader and
texture are in a dependency bundle that is not committed, so `m_Shader` and the
`_MainTex` slot point at an external file. The editors give three of
Unity's Material layouts: 2019.4's, 2020.3's (adds `m_BuildTextureStacks`) and
that of 2022.3 and 6000.3 (`m_ValidKeywords` / `m_InvalidKeywords` and `m_Ints`)
([`BUILDING.md`](BUILDING.md) section 10).

### Audio, font and video

Every editor also has `audio`, `font` and `video` in `lz4`, `lz4-notypetree`
and `stripped` (#41), built from generated source files
([`BUILDING.md`](BUILDING.md) section 11):

- `audio` - two AudioClips, PCM and Vorbis, each an FSB5 sound bank in the
  bundle's `.resource` node
- `font` - one dynamic Font with its TrueType file inline in `m_FontData`, plus
  the Material and the empty 0x0 "Font Texture" the importer adds
- `video` - one VideoClip, the WebM file in the bundle's `.resource` node

2019.4.41f2, 2020.3.30f1, 2022.3.62f3 and 6000.3.26f1 have `adpcm` in `lz4`,
`lz4-notypetree` and `stripped` (#251): two IMA ADPCM AudioClips, mono and
stereo, from generated WAVs ([`BUILDING.md`](BUILDING.md) section 11, "ADPCM
clips"). The 6000.3 build is 6000.3.26f1, as 6000.3.25f1 was no longer
installed.

2019.4.41f2's `stripped` bundles are format 21, the others' format 22. No
fixture holds a MovieTexture (no fixture editor makes one with a movie).

### Shaders

2019.4.41f2 (format 21), 2020.3.30f1, 2022.3.62f3 and 6000.3.26f1 (format 22) and
6000.6.4f1 (format 23) have `shader/lz4/<target>` and
`shader/lz4-notypetree/<target>` (#237): two shaders of our own, built for
`windows` (DX11) and `android` (GLES3 and Vulkan), and by 2020.3, 2022.3 and 6000.3,
which have the iOS module, for `ios` (Metal) too
([`BUILDING.md`](BUILDING.md) section 18). The 6000.3 build is 6000.3.26f1,
as 6000.3.25f1 was no longer installed; both write the same Shader layout. No
macOS bundle is committed. The format 21 and 22 bundles are in
`goldens.json` without a Shader dump. The typed 6000.6 ones are in
`modern-goldens.json` (UnityPy 1.25.4, format 23), with a dump of every
object, their Shaders included. The Shader reader is checked against
`readTypeTree()` on all of them, and against `shader-layouts.json` for every
Shader layout of Unity's type trees from 2019.1 (UnityPy's TPK data).

### Sprites

2019.4.41f2 (format 21) and 6000.3.25f1 (format 22) also have `sprite/sprites`
(LZ4, #34): 22 Sprites and two Sprite Atlas V1 assets, with every source pixel
saying where it is (R, G from x, y and B naming the image;
[`BUILDING.md`](BUILDING.md) section 12):

- four sprites cut from one inline 64x48 texture at rectangles off the origin,
  with other pivots, a border, and one tight mesh
- `tight`, a tight-mesh sprite on its own texture in the `.resS` node
- `packed`, a tight-packed atlas whose packer flipped some sprites
  (FlipHorizontal, FlipVertical, Rotate180) and trimmed one (`p_margin`:
  `textureRect` off the pixel grid, `textureRectOffset` not 0)
- `rect`, a rectangle-packed atlas

Every texture is RGBA32. Neither editor's packer writes Rotate90, and no
sprite has an alpha texture, secondary textures, bones or a variant atlas's
downscale.

### Spine

2019.4.41f2 also has `spine/lz4/skeletons`, `spine/lz4/ondemand` and
`spine/lz4-notypetree/skeletons` (LZ4, #238): Spine skeletons as spine-unity
stores them, made with our own stub scripts that serialize the same fields, and
a skeleton JSON and atlas text written for them. Two skeletons, one per atlas
layout (3.8 and 4.0, and 4.1+, which compiles in on-demand texture loading), with
two atlases and a null entry, or one atlas of two pages; a third whose atlas
loads its textures on demand; and the first bundle again without type trees.
`spine/lz4/split` and `spine/lz4/splitatlas` (#254) split a skeleton from its
atlas asset, which takes its atlas text, Material and page with it;
`spine/lz4/otheratlas` has a skeleton whose atlas asset is of our own other
atlas type; `spine/lz4-notypetree/splitatlas` is `splitatlas` without type
trees. The pages are 8x8 RGBA32 textures. [`BUILDING.md`](BUILDING.md) section 19
lists what each skeleton is grouped as.
`goldens.json`'s `suppliedTypeTrees` reads the MonoBehaviours of
`spine/lz4-notypetree/skeletons` with type trees supplied from outside the file, the typed
build's (#339).

### 2019.4 acceptance fixtures and rotation probes

The additional Unity 2019.4.41f2 bundles in BUILDING section 14 are included in
canonical `goldens.json`: five unsigned plain formats, a half-scale variant,
Android ETC1 split alpha, and two native rotation probes. Both probes lack
Rotate90, which remains a coverage gap. RGB48 records AssetStudio's executed
verdict; variant pixel hashes are retained with a warning that UnityPy ignores
the downscale multiplier. Only 2019 and later are in this fixture addition's
support scope.

### Rotate90 experiment

The bounded Rotate90 experiment in BUILDING section 16 records 24 probe cases
and 288 genuinely packed entries across 2019 legacy/V1 and 6000.6 V1/V2.
Legacy size/padding remain controlled by its built-in policy; its size labels
are not applied limits, and some legacy mesh/order settings repeat.
`rotate90-experiment.json` is an independent negative experiment report, not a
pixel golden or native Rotate90 acceptance fixture. None of these probes wrote
rotation value 4. Its `scriptablePackerProbes` add the custom Sprite Atlas V2
`ScriptablePacker` route in 6000.3.26f1 and 6000.6.4f1 (2026-11-08): the
packer asked for `PackTransform` 4 (and the listed values as a control), but
Unity wrote rotation 0 for all 24 entries and left every pixel unturned, so
no native Rotate90 fixture exists and `decodeSprite` keeps AssetStudio's direction.

### NaN bit patterns

NaN does not have one bit pattern everywhere, and that comes from Unity: every
editor wrote `0xFFC00000` into the first variant it built (`lz4`) and
`0x7FC00000` into the rest (see `BUILDING.md` section 4). The goldens record the
bytes as written, so the reader has to keep a NaN's sign bit.

### Format coverage

The main golden set tests **formats 21 and 22** (Unity 2019.4 to
6000.3); `scripts/tests/fixtures.test.ts` fails if either format goes missing,
or if either loses a non-empty or empty `TypelessData`, a `.resS` node or one
of the two NaN patterns (#86).
Format 20 and older are ported but have no fixture.
Format 23 (Unity 6000.6.4f1) metadata and generic dumps are checked against
`modern-goldens.json` in `packages/core/tests/modern-fixtures.test.ts` (#223),
and the `Sprite` and `SpriteAtlas` readers on them in
`packages/core/tests/Sprite.test.ts` (#155); the sprites their atlases hold are
cut in `packages/texture/tests/sprite-6000-6.test.ts` (#229).
Format 26 and UnityFS 9 (Unity 6000.7.0f1) are checked against `unity-tool-goldens.json` in
`packages/core/tests/unity-6000-7.test.ts` (#558).

## M1 container fixtures (`bundles/*.bundle`)

These predate the editor fixtures. They are written by
[`../scripts/make-fixtures.py`](../scripts/make-fixtures.py) using UnityPy's own
bundle writer, and each one is read back through `UnityPy.load()` before it is
written to disk — a fixture that the oracle cannot parse is not committed.

This keeps both rules that matter: nothing third-party is committed (R11 — every
byte comes from the seeded payloads in the generator), and goldens still come
from the oracle rather than from our own reader (R12).

Each node holds opaque generated bytes, not a real SerializedFile, so these
only exercise layers 1–2 (unpacking to `env.files`). They stay because they
cover container shapes no current editor writes (legacy UnityWeb/UnityRaw,
`UnityWebData`, gzip wrapping, blocks-info-at-end).

| Fixture | Container | Compression |
|---|---|---|
| `uncompressed.bundle` | UnityFS v6 | none |
| `lz4.bundle` | UnityFS v6 | LZ4 |
| `lzma.bundle` | UnityFS v6 | LZMA |
| `lz4-blocksinfo-at-end.bundle` | UnityFS v6 | LZ4, flag `0x80` |
| `lz4-padding.bundle` | UnityFS v6 | LZ4, flag `0x200` (2019.4+ align) |
| `lz4-v7-align.bundle` | UnityFS v7 | LZ4, 16-byte header align |
| `unityweb-lzma.bundle` | UnityWeb v3 (legacy) | LZMA |
| `unityraw.bundle` | UnityRaw v3 (legacy) | none |
| `unityraw-v2.bundle` | UnityRaw v2 (legacy, no `fileInfoHeaderSize`) | none |
| `webdata.data` | UnityWebData1.0 (WebFile) | none |
| `gzip-lz4.bundle.gz` | gzip around UnityFS v6 | LZ4 |

Not covered yet: UnityWeb/UnityRaw v4+ (UnityPy refuses to write them, so the
hash/CRC and version-6 archive-layout paths are covered by hand-written bytes in
`BundleFile.test.ts` instead), gzip/brotli around a `UnityWebData` file. The
editor fixtures cover the plain (#31) and block (#32) texture formats and
sprites (#34).

## Oracle notes

- `serialized.<file>.names` is UnityPy's `peek_name()` for every object (`""` where it gives
  `None`): the type tree read as far as `m_Name`, and for a file without type trees UnityPy's own
  TPK type tree for the class. `container` is UnityPy's `env.container`: every `AssetBundle`'s
  `m_Container` entry in order, with the object its pointer resolves to (#183). A `Shader`'s
  `m_Name` is empty from Unity 5.5, so its name here is `""`, while `asset.name` applies
  AssetStudio's `Shader.Name` formula (`m_ParsedForm?.m_Name ?? m_Name`) to the parsed form the
  reader reads (#244); the shader tests check it against the names the fixture shaders' sources
  declare. AssetStudio `c37af7d` itself stops reading a 6000+ Shader before `m_ParsedForm`, so
  it names the 6000.3 and 6000.6 fixture shaders `""` too: for those, `asset.name` differs from
  both oracles.
- `files` hashes are of the raw node bytes. For a node UnityPy parses as a
  SerializedFile they come from `entry.reader.bytes`, never `entry.save()`,
  which re-serializes and can differ from the original (#81).
- The `Hash128`s outside the typetree dumps (`types[].scriptId`,
  `types[].oldTypeHash`, `externals[].guid`) are hex strings, as is every
  sha256 (`files`, `textures`, `rawData`, `synthetic`, ...). A `Hash128`
  inside a typetree dump (a MonoScript's `m_PropertiesHash`, #124; the
  manifest's `AssetBundleHash`) stays as its type tree lays it out: 16 `UInt8`
  fields, `"bytes[0]"` to `"bytes[15]"`.
- UnityPy cannot fully read a `[SerializeReference]` registry of version 1
  (2019.4, 2020.3): its type tree describes one entry, but the data holds the
  entries plus a `Terminus` / `UnityEngine.DMAT` / `FAKE_ASM` sentinel entry that
  UnityPy never reads, so its read-length check fails. `make-goldens.py` checks
  that the unread tail is exactly that sentinel, or the entries after the first
  (read back with UnityPy's own `read_value`) and then the sentinel, dumps with
  `check_read=False`, and records `oracleNote` on the object, with the number of
  entries left unread (#25, #96).

- Texture goldens (`serialized.<file>.textures`, #31) hash UnityPy's
  `get_image_from_texture2d(flip=False)`: RGBA8 with the rows in the order Unity
  stores them, bottom row first. `decodeTexture2D` returns the top row first
  (#33), so its tests reverse the rows again (`reverseRows` in `helpers.ts`)
  before comparing; `convertPlain` keeps the stored order. `imageSha256` is the
  image data itself, inline or from the `.resS` node.
- UnityPy 1.25.3 (with Pillow 12.3) cannot decode 9 of the 17 plain formats:
  R16, RHalf, RGHalf, RGBAHalf, RFloat, RGFloat, RGBAFloat and RGB9e5Float fail
  inside its converter, and YUY2 is not implemented. Those goldens carry
  `oracleError` and no RGBA hash; the texture tests check them against
  AssetStudio's own decode methods instead (plan §6), plus hand-derived values.
- <a id="assetstudio-cross-check"></a>**AssetStudio cross-check hashes**
  (`ASSETSTUDIO_RGBA` in `packages/texture/tests/convert.test.ts`). They cover the
  9 formats above and the 2 below. They are cross-check values under plan §6,
  **not goldens**: UnityPy 1.25.3 raises on the 9, and they never go into
  `goldens.json`. Here is how they were made (#31):
  - **Source:** Razviar/assetstudio at `c37af7d`. The plain-format `Decode*`
    methods of `AssetStudio.Utility/Texture2DConverter.cs` (Alpha8, ARGB4444,
    RGB24, RGBA32, ARGB32, RGB565, R16, RGBA4444, BGRA32, RHalf, RGHalf,
    RGBAHalf, RFloat, RGFloat, RGBAFloat, YUY2, RGB9e5Float, plus
    `DownScaleFrom16BitTo8Bit`) were copied verbatim, together with
    `AssetStudio/Math/Half.cs` and `HalfHelper.cs`.
  - **Build and run:** a .NET 8 console app, built and run on Windows x64,
    **outside the repo** (R2). It ran over the `plain/textures` image bytes as
    UnityPy's `get_image_data()` extracts them.
  - **Hashing:** upstream writes BGRA. The harness swapped R and B once, then
    the RGBA8 was sha256-hashed, with rows as stored.
  - **Runtime caveat:** on .NET 8 an out-of-range `(byte)Math.Round(x)` wraps,
    while .NET 9+ saturates. None of the fixture values is out of range, so the
    hashes do not depend on the runtime.
- Two formats decode, but not as AssetStudio (the behavior source of truth)
  does, and carry `oracleNote` with the verdict: **Alpha8**, where UnityPy
  leaves R G B at 0 and AssetStudio sets 255, and **RGB565**, where Pillow
  widens a 5/6-bit channel as `floor(x * 255 / max)` and AssetStudio repeats its
  top bits (`(x << 3) | (x >> 2)`), up to 1 higher. The tests prove everything
  else about those two against the UnityPy golden.
- UnityPy decodes the ETC, EAC, PVRTC, ATC and Crunch formats with the Python
  `texture2ddecoder`, but BCn with Pillow and ASTC with `astc-encoder`, while
  AssetStudio (and this library) use Texture2DDecoder for all of them. Four
  families of the #32 fixtures come out differently and carry `oracleNote`
  with the verdict, AssetStudio: **BC4** (UnityPy grayscale, AssetStudio red
  only), **BC6H** and **ASTC** (channels up to 1 apart), and **ASTC HDR**
  (UnityPy's LDR `astc-encoder` gives its magenta error colour for every
  block). The tests check those against AssetStudio's hashes below; BC4 also
  against the golden, through the one-to-one red to grayscale map.
- **BC6H endpoints: the format** (#490, #508). "Up to 1 apart" holds for the BC6H fixture,
  not for every block. AssetStudio's decoder turns an endpoint at half its range
  into the maximum, so channels can be more than 250 apart, and rounds the real
  maximum down. The format gives only `(1 << bits) - 1` that special case, as
  Microsoft's DirectXTex and Pillow do, and so do the decoder's bindings. The
  fixture has no block this changes, so its hashes below still hold.
  `bc6h-block-goldens.json` has DirectXTex's half floats of generated blocks of
  every mode (`BUILDING.md` section 34).
- **Synthetic goldens** (`synthetic` in `goldens.json`, #32). ATC has no
  fixture, and signed EAC had none before #288 (its synthetic goldens stay), so
  `make-goldens.py` hands UnityPy's `parse_image_data`
  generated block data instead: `sha256("<name>/0") + sha256("<name>/1") + ...`
  cut to the size of a 16x8 image (`syntheticBytes` in `helpers.ts` makes the
  same bytes, and the golden records their hash). Any bytes are valid ATC and
  EAC blocks. AssetStudio's decoder (below) gives the same four RGBA hashes.
  DXT3 and BGR24 (#333) are in no fixture bundle either, so they are made the
  same way: a 22x14 image and, as `<name> mip 1`, its 11x7 next level. AssetStudio
  decodes neither, so UnityPy is their only reference.
- **Console goldens** (`platform` and `deswizzle` in `goldens.json`, #33). No
  fixture editor here has the Switch or Xbox 360 module (Switch needs a console
  SDK, Xbox 360 is gone from Unity), so there is no real console fixture. Instead:
  - `platform`: UnityPy's `parse_image_data` with the platform (and, for Switch,
    a 12-byte `m_PlatformBlob` whose bytes 8-11 give log2 of the GOBs per block)
    over generated bytes, as `synthetic` does. Seven Switch textures (RGBA32,
    RGB24, BGR24, ARGB4444, DXT1, DXT5, BC5) at sizes that need padding and cropping,
    and Xbox 360 DXT1 and DXT5. Each records the RGBA in both row orders
    (`flip=False` and `flip=True`), which also proves `reverseRows` is UnityPy's
    flip.
  - BC1 colour blocks with c0 <= c1 are where the decoders part ways:
    `texture2ddecoder-wasm` 1.2.2, AssetStudio's (Kyaru 0.17.0) and K0lb3's
    `texture2ddecoder` 1.0.6 all give the same pixels, and only UnityPy's
    Pillow differs (checked by hand on #131). The verdicts:
    - **DXT1, index 3: AssetStudio**, opaque black. Pillow gives transparent
      black (D3D BC1 semantics), but Unity's DXT1 has no alpha. So the DXT1
      inputs have every colour block in 4-colour mode (c0 > c1, `four_color`
      / `fourColor`), where every decoder agrees on every pixel.
    - **DXT5, colour half: Pillow.** The other decoders' 3-colour mode is a
      defect, fixed in the decoder's bindings by #137 and shipped in
      `texture2ddecoder-wasm` 1.2.3, which the texture package depends
      on. The spec (`EXT_texture_compression_s3tc`, D3D BC3) decodes
      DXT3/DXT5 colour as though c0 > c1 always, as Pillow does. Upstream
      Texture2DDecoder switches to 3-colour mode instead. So the DXT5 inputs
      are the generated bytes unmodified, c0 <= c1 blocks included (#147).
    The #32 fixtures have no c0 <= c1 block (0 of 32 blocks each in DXT1,
    DXT5 and their Crunch forms, one editor), while random bytes hit it often.
  - `deswizzle`: UnityPy's `TextureSwizzler.deswizzle` alone, one case for each
    texel shape of its format map (16x1 to 12x12), with the padded size.
  - Xbox 360 ARGB4444 and RGB565 have no UnityPy golden. UnityPy does not swap
    ARGB4444, and it widens RGB565 differently (see above). The tests check them
    against AssetStudio's `SwapBytesForXbox` worked by hand.
  - UnityPy's Switch path is the reference, because AssetStudio has none.
    AssetStudio's Xbox 360 swap list (ARGB4444, RGB565, DXT1, DXT5) is the
    source of truth over UnityPy's (RGB565, DXT1/5 and their Crunch).
- <a id="assetstudio-block-cross-check"></a>**AssetStudio block cross-check
  hashes** (`ASSETSTUDIO_RGBA` in `packages/texture/tests/decode.test.ts`).
  Cross-check values under plan §6, **not goldens**, for the 10 block textures
  above whose golden carries `oracleNote`, and for the original-Crunch path,
  which no fixture editor writes. Here is how they were made (#32):
  - **Source:** the block and Crunch branch of `DecodeTexture2D` and
    `UnpackCrunch` in `AssetStudio.Utility/Texture2DConverter.cs`
    (Razviar/assetstudio `c37af7d`), calling the decoder packages its
    `AssetStudio.Utility.csproj` references there: `Kyaru.Texture2DDecoder`
    0.17.0 and `Kyaru.Texture2DDecoder.Windows` 0.1.0.
  - **Build and run:** a .NET 8 console app on Windows x64, **outside the
    repo** (R2), over each texture's image data as UnityPy's
    `get_image_data()` extracts it, and over the synthetic inputs.
  - **Original Crunch:** the DXT1Crunched and DXT5Crunched image data again,
    with the Unity version given as 2017.1, so `UnpackCrunch` runs instead of
    `UnpackUnityCrunch` (the `legacy` entries).
  - **Hashing:** R and B swapped once, then sha256 of the RGBA8, rows as
    stored. For the 18 block textures without `oracleNote` the harness gives
    the UnityPy golden exactly.
- UnityPy refuses a bundle whose revision is `"0.0.0"` (version-stripped)
  unless `config.FALLBACK_UNITY_VERSION` is set, and with an editor before
  2020.3.34 as the fallback it reads a 6000.3.25f1 bundle's 0x200 as encryption.
  For an editor fixture `make-goldens.py` sets the fallback to the editor named
  by the fixture's folder. UnityPy only uses it when a version is missing, and
  the fixtures where it did carry `oracleNote` (#104).
- UnityPy only unwraps gzip when it wraps a `UnityWebData` file, **not** when it
  wraps a bundle. `make-goldens.py` gunzips with stdlib before handing the
  stream to the oracle, and records `oracleNote` on that fixture. The reader
  under test has to do the unwrap itself.
- UnityPy's `save_fs` docstring gives its packer tuple as
  `(block_info_flag, data_flag)`; the code takes `(data_flag, block_info_flag)`.
  Despite the names, `data_flag`'s low bits compress the *blocks-info* and
  `block_info_flag` compresses the *data blocks*. Established by round-trip.
- Raw-data goldens (`serialized.<file>.rawData`, #41) hash the bytes an
  AudioClip, Font, VideoClip or MovieTexture carries: the inline field
  (`m_FontData`, `m_MovieData`, a pre-5.0 `m_AudioData`) as UnityPy reads it,
  or the `StreamedResource` (`m_Resource`, `m_ExternalResources`) read with
  UnityPy's own `get_resource_data`, as its AudioClip export does. `source`
  names the resource file or says `inline`. Only files holding one of these
  classes get the key, so the other goldens are unchanged.
- A dynamic font's "Font Texture" (in every `font` bundle) is 0x0, with no
  inline image data and no `.resS`. UnityPy then looks for a resource file
  named `""` and fails, and there is nothing to hash or decode, so
  `make-goldens.py` gives such a Texture2D no texture golden (#41). Its type
  tree is still dumped. This library deliberately differs from the oracle
  here: `obj.read()` gives it an empty `imageData` and `decodeTexture2D` a 0x0
  image (maintainer decision on #139); AssetStudio also hands back 0 bytes.
- Sprite goldens (`serialized.<file>.sprites`, #34) hash UnityPy's
  `get_image_from_sprite`, which returns the top row first; `make-goldens.py`
  flips it back, so, like the texture goldens, they hash rows as stored,
  bottom row first, and the tests reverse `decodeSprite`'s rows. UnityPy
  applies the sprite mesh to every sprite whose packing mode is Tight;
  `decodeSprite` does that only with `tightMesh`. So `rgbaSha256` is UnityPy
  with the packing mode forced to Rectangle (the crop and the undone flip,
  nothing else), and `tightRgbaSha256` is UnityPy as it is. `rotations` turns
  `sheet_b` every way a packer can, packed forced on, since no fixture
  editor's packer writes Rotate90. Both oracles agree on every crop and on
  FlipHorizontal, FlipVertical and Rotate180. Two cases carry the verdict:
  - **Tight meshes** (`tightOracleNote`): the two oracles part in two ways.
    - UnityPy copies the mesh's triangles out of the texture by their UVs
      (`render_sprite_mesh`); AssetStudio cuts the rectangle and clears what
      its triangles do not cover, filled by ImageSharp.Drawing without
      antialiasing. They differ wherever the mesh is more than the sprite's
      4-vertex rectangle.
    - AssetStudio's DestOut blend clears the colour of every pixel whose
      alpha is 0; UnityPy keeps it.

    So the note is on every tight sprite whose mesh has more than 4 vertices
    (13 per editor) or whose crop has a pixel of alpha 0 (none of today's
    4-vertex ones). **Verdict: AssetStudio.**
  - **Rotate90** (`rotations["4"].oracleNote`): UnityPy turns with PIL's
    `ROTATE_270`, AssetStudio with ImageSharp's `Rotate(270)`, which turns the
    other way. The two oracles are **not independent** here. UnityPy's
    `export/SpriteHelper.py` keeps Perfare's
    `RotateFlip(Rotate270FlipNone)` as a comment next to its
    `Transpose.ROTATE_270`, so it is a mistranslation of the same System.Drawing
    call, which turns as ImageSharp does. **Verdict: AssetStudio**, the
    original's intent (maintainer decision on #34). The direction is
    **unverified against Unity's packer**: no fixture editor's packer writes
    Rotate90. #160 tracks settling it with a real Rotate90 sprite, whose mesh
    UV0 against its positions gives the direction independently of both oracles.
- <a id="assetstudio-sprite-cross-check"></a>**AssetStudio sprite cross-check
  hashes** (`ASSETSTUDIO_RGBA` in `packages/texture/tests/assetstudio-sprites.ts`).
  Cross-check values under plan §6, **not goldens**, for the golden entries
  above that carry a note, and for three hand-made triangles (a quad, a
  triangle with corners off the grid, and a 0.2-wide sliver, over a 16x16
  texture holding every alpha value). Here is how they were made (#34):
  - **Source:** `CutImage` and `GetTriangles` of
    `AssetStudio.Utility/SpriteHelper.cs`, with `VertexData.GetStreams` and
    `MeshHelper`'s vertex format sizes from `AssetStudio/Classes/Mesh.cs`
    (Razviar/assetstudio `c37af7d`), copied with the sprite fields passed in
    instead of read, against `SixLabors.ImageSharp.Drawing` 1.0.0-beta15, the
    package `AssetStudio.Utility.csproj` references.
  - **Input:** each sprite's texture as UnityPy decodes it (RGBA32, which both
    decode the same), its atlas entry or `m_RD`, and its mesh, read with
    UnityPy.
  - **Build and run:** a .NET 8 console app on Windows x64, **outside the
    repo** (R2).
  - **Hashing:** the result flipped back to rows as stored, R and B swapped
    once, then sha256 of the RGBA8. For every crop, flip and Rotate180, and
    for the tight images of the 4-vertex meshes, the harness gives the UnityPy
    golden exactly; both editors give the same image for the same sprite.
  - **Since #275** every 2019.4.41f2, 2022.3.62f3 and 6000.3.25f1 fixture Sprite also has
    AssetStudio's executed `ExportSprite` PNG in
    `assetstudio-export-goldens.json` (`fixtures/BUILDING.md` section 17),
    which `sprite-export.test.ts` compares with `decodeSprite`. These hashes
    stay: they are rows as stored, not the PNG's top-down rows, so none is a
    duplicate of an export golden, and `sprite.test.ts` (the tight images,
    `sheet_b Rotate90`, the hand-made triangles) and `sprite-6000-6.test.ts`
    (the same sprites in a 6000.6 atlas, which has no export golden) read them.
- **Sprites a Unity 6000.6 atlas holds itself** (`packedSprites` in
  `modern-goldens.json`, #229) have no Sprite objects, which is all UnityPy
  exports. Their goldens are UnityPy's own `get_image_from_sprite`, given a
  stand-in sprite that names the atlas entry, with the packing mode forced to
  Rectangle as above; [`BUILDING.md`](BUILDING.md) section 13. There is no
  UnityPy tight image of them. `packages/texture/tests/sprite-6000-6.test.ts`
  checks their tight masks against the AssetStudio cross-check hashes of the
  same sprites in the 6000.3 build (same source images, same meshes), and every
  opaque pixel against section 12's recipe. The V2 builds' masks (DXT5
  atlases) are checked, over an opaque stand-in texture, against those V1
  masks; `r_b`, rectangle-packed in V1 and 6000.3, has none to equal. The
  6000.6 variant's half-scale sprites are checked to the byte against
  AssetStudio's executed `CutImage` (`assetstudio-modern-cross-checks.json`,
  #230).

## Regenerating

The oracle is not a dependency of the package or of CI — it is only needed when
fixtures change. Goldens were made with UnityPy 1.25.3.

```bash
python3 -m venv .venv-oracle && .venv-oracle/bin/pip install UnityPy==1.25.3
.venv-oracle/bin/python scripts/make-fixtures.py   # M1 container fixtures only
.venv-oracle/bin/python scripts/make-goldens.py    # every fixture under bundles/
.venv-oracle/bin/python scripts/make-tpk-trees.py 43   # tpk-trees.json: Mesh (#235)
npm test
```

`tpk-trees.json` holds no fixture data: it is Unity's type tree of a class
(`Mesh`) at every version from 2019.1 (the supported floor) where TPK records a
change. A class reader's tests build objects for versions no fixture covers and
read them through the tree of their version with `readTypeTree()`, so those
layouts are checked against Unity's own trees rather than a hand-written list.

Adding an M1 fixture: add an entry to `FIXTURES` in `make-fixtures.py`, then
rerun both scripts. Adding an editor fixture: follow [`BUILDING.md`](BUILDING.md),
then rerun `make-goldens.py`, and `make-export-goldens.py` if it holds a
Texture2D, Mesh, AudioClip, TextAsset or Shader (`scripts/tests/export-goldens.test.ts`
fails until it is rerun). Goldens are committed; never hand-edit `goldens.json`, and
never regenerate it from this library's own output (R12).

### Export goldens (AssetStudio, #233)

`assetstudio-export-goldens.json` is the oracle for export output: AssetStudio
`c37af7d` built and run outside the repo by `scripts/make-export-goldens.py`
([`BUILDING.md`](BUILDING.md) section 17). Per Texture2D, Mesh, AudioClip,
TextAsset and Shader it holds the input it was matched on (the UnityPy goldens'
metadata) and the PNG's RGBA hash (top row first), or the hash and size of the
OBJ, the WAV, the TextAsset file or the `.shader` text, or an `exportError`
where AssetStudio cannot load, read or export the object (or, for a Shader with
Direct3D programs, is not asked to).

### Plain-format and half-scale variant AssetStudio references

`assetstudio-fixture-cross-checks.json` contains complete bottom-row-first
RGBA8 bytes (`rgbaHex`), dimensions, input hashes, output hashes and execution
provenance for RG16, RG32, RGBA64 and the 2019 variant's `r_a` and `r_b`.
`goldens.json` attaches content-bound summaries under `assetStudioCrossCheck`.
The same unsigned plain inputs in `modern-goldens.json` receive these references;
Format-23 metadata and generic dumps are tested against the sidecar (#223),
and all five unsigned plain conversions are tested against it by #108.
The 6000.6 Sprite/SpriteAtlas class layouts are read since #228.
`assetstudio-modern-cross-checks.json` is the same report for the 6000.6
variant's `r_a` and `r_b`, read from the atlas' own render data with UnityPy
1.25.4; `modern-goldens.json` attaches its summaries to the variant entries of
`packedSprites` (#230).

The external .NET harness executes unmodified methods from the same pinned
AssetStudio revision as RGB48, including `SpriteHelper.CutImage`. Its pinned
ImageSharp 2.1.3 `Resize(width, height)` uses bicubic sampling without companding.
The variant atlas is resized from 32x32 to 64x64 before cropping: `r_a` is 10x8,
`r_b` is 34x33. This is the rectangle path only: metadata/loading shims replace
the full application's readers, and tight packing is rejected. The original
UnityPy hashes and errors remain, but are not variant-resize acceptance values.

See BUILDING section 15 for source/package pins, isolated reproduction, license
and dependency-security notes. #108 tests use these plain-format references;
#153 (#227) tests the variant resize against them.
