# unity-asset-reader-mesh

[![npm version](https://img.shields.io/npm/v/unity-asset-reader-mesh?logo=npm)](https://www.npmjs.com/package/unity-asset-reader-mesh)

Turns Unity `Mesh` objects, read by
[`unity-asset-reader`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md),
into 3D model files:

- **`meshToObj()`** writes Wavefront OBJ text, byte for byte what
  [AssetStudio](https://github.com/Razviar/assetstudio)'s exporter writes for the mesh.
- **`meshToGltf()`** writes a binary glTF 2.0 file (`.glb`) that opens in any glTF viewer.

Both are synchronous, and run anywhere `unity-asset-reader` does: browsers, Workers, Node.js.

## Install

```bash
npm install unity-asset-reader unity-asset-reader-mesh
```

`unity-asset-reader` is a peer dependency, so your app has exactly one copy of the parser. This
package needs version `^2.1.0` of it.

## Quick start

```js
import { load } from "unity-asset-reader";
import { meshToGltf, meshToObj } from "unity-asset-reader-mesh";

const env = load(bytes);
for (const asset of env.assets("Mesh")) {
  const mesh = asset.reader.read(); // the decoded mesh, a MeshData
  // An .obj file's bytes: the text in UTF-8.
  const obj = new TextEncoder().encode(meshToObj(mesh));
  // A .glb file's bytes.
  const glb = meshToGltf(mesh);
}
```

Both functions take what `asset.reader.read()` returns for a `Mesh` (a `MeshData`, with Unity's own
field names), not `asset.data`.

## Common tasks

### Save every mesh as files in Node.js

Write each mesh as an `.obj` and a `.glb` file next to each other:

```js
import { readFileSync, writeFileSync } from "node:fs";
import { load } from "unity-asset-reader";
import { meshToGltf, meshToObj } from "unity-asset-reader-mesh";

const env = load({ name: "models.bundle", data: readFileSync("models.bundle") });
for (const asset of env.assets("Mesh")) {
  const mesh = asset.reader.read();
  // The name comes from the game's file: replace what a file name cannot hold.
  const file = `${asset.name.replace(/[\\/:*?"<>|]/g, "_")}-${asset.pathId}`;
  writeFileSync(`${file}.obj`, meshToObj(mesh)); // written as UTF-8
  writeFileSync(`${file}.glb`, meshToGltf(mesh));
}
```

### Export a mesh with its textures

A submesh is a part of a mesh that is drawn with a material of its own. `meshToGltf()` takes the
base color texture of each submesh as the bytes of a PNG file. To decode Unity's textures and encode
them as PNG, install
[`unity-asset-reader-texture`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/texture/README.md)
too.

A mesh does not know its materials. The renderer that draws it does: its `m_Materials` lists them in
submesh order.

```js
import { ClassID, load, resolveOrThrow } from "unity-asset-reader";
import { meshToGltf } from "unity-asset-reader-mesh";
import { decodeTexture2D, encodePng, initTexture } from "unity-asset-reader-texture";

await initTexture();
// The bundles that hold the materials and textures too, when they are in others.
const env = load([modelBytes, materialBytes]);

/** The material a renderer's `m_Materials` entry points to, for `meshToGltf()`. */
async function materialAt(pointer, renderer) {
  if (pointer.m_PathID === 0n) return null; // an empty slot
  const object = resolveOrThrow(env, pointer, renderer, "m_Materials", ClassID.Material);
  const { m_Name, m_SavedProperties } = object.read();
  // Which slot holds the base color depends on the shader; `_MainTex` is the usual name.
  const slot = m_SavedProperties.m_TexEnvs.find(([name]) => name === "_MainTex");
  if (!slot || slot[1].m_Texture.m_PathID === 0n) return { name: m_Name };
  const texture = resolveOrThrow(env, slot[1].m_Texture, object, "_MainTex", ClassID.Texture2D);
  return { name: m_Name, baseColorTexture: encodePng(await decodeTexture2D(texture.read())) };
}

for (const object of env.objects) {
  // A MeshRenderer's mesh is in the MeshFilter of its GameObject instead.
  if (object.type !== ClassID.SkinnedMeshRenderer) continue;
  const { m_Mesh, m_Materials } = object.read();
  const mesh = resolveOrThrow(env, m_Mesh, object, "m_Mesh", ClassID.Mesh).read();
  // Materials past the last submesh are refused: glTF cannot hold them.
  const used = m_Materials.slice(0, mesh.m_SubMeshes.length);
  const materials = await Promise.all(used.map((pointer) => materialAt(pointer, object)));
  const glb = meshToGltf(mesh, { materials });
}
```

### Choose between OBJ and glTF

| | OBJ (`meshToObj`) | glTF (`meshToGltf`) |
|---|---|---|
| Output | Text (`string`) | Binary `.glb` (`Uint8Array`) |
| Matches AssetStudio | Yes, byte for byte | AssetStudio writes no glTF: it exports models as FBX |
| Positions, UV channel 0, normals | Yes | Yes |
| Tangents, vertex colours | No | Yes, when valid for glTF |
| UV channels past the first | No | With `allUvChannels: true` |
| Base color textures | No | With `materials` |
| One part per submesh | `g <name>_<i>` group | One triangle primitive |

See [What the OBJ holds](#what-the-obj-holds) and [What the glTF holds](#what-the-gltf-holds)
for the details.

## API reference

| Export | What |
|---|---|
| `meshToObj(mesh)` | A `MeshData` as Wavefront OBJ text, as AssetStudio exports it. |
| `meshToGltf(mesh, options?)` | A `MeshData` as a binary glTF 2.0 file (`.glb`), as a `Uint8Array`. |
| `MeshToGltfOptions` | `{ materials?, allUvChannels? }`: the material of each submesh, and whether to write the UV channels past the first ([details](#materials-and-uv-channels)). |
| `MeshMaterial` | One material: `{ name?, baseColorTexture? }`, the texture as the bytes of a PNG file. |

Full JSDoc is in the package's type declarations, so your editor shows it on hover.

## What the OBJ holds

It is written as AssetStudio's `ExportMesh` writes it:

- `g <name>`, then one `v` line per vertex: the position, with x negated.
- One `vt` line per vertex, from UV channel 0, when the mesh has one.
- One `vn` line per vertex (the normal, x negated) when the mesh has normals.
- Per submesh, `g <name>_<i>` and its triangles as `f a/a/a b/b/b c/c/c`: 1-based, with the
  winding (the order of a triangle's corners) reversed. Triangle strips and quads are written as
  triangles.
- Lines end with `\r\n`.

Floats are written as .NET writes a `float` under the en-US culture:

- the shortest digits that read back as the same value;
- `-0` for negative zero;
- scientific notation (`1E-05`, `1.5E+10`) below 0.0001 and from 10^9 on;
- `∞` for infinity.

Every `NaN` in the text becomes `0`, as AssetStudio replaces it (the mesh name included).

## What the glTF holds

- One `.glb` file (glTF 2.0, binary): one scene, one node and one mesh, each named after the
  `Mesh`. Its data is in the file's own binary chunk.
- One triangle primitive (glTF's name for a part of a mesh) per submesh, all sharing the vertices. A
  submesh without triangles has no primitive.
- `POSITION`, and when the mesh has them `NORMAL`, `TANGENT`, `TEXCOORD_0` (UV channel 0) and
  `COLOR_0` (RGB or RGBA). All are floats.
- Indices are 16-bit when the `Mesh`'s are, else 32-bit. A 16-bit mesh that uses index 65535
  or above, which glTF does not allow in 16 bits, is written 32-bit.

### Materials and UV channels

Without options, the file has no materials and only UV channel 0.

- **`materials`** lists the material of each submesh, in order.
  - An empty (`null`, `undefined`) or missing entry leaves the submesh without one. Viewers then use
    glTF's default material.
  - The PNG is embedded as it is, mapped by UV channel 0 and repeated. The same `Uint8Array` given
    for several submeshes is embedded once.
  - The material is opaque and not metallic. A texture's tiling and offset in Unity (`m_Scale`,
    `m_Offset`) are not applied.
- **`allUvChannels: true`** writes UV channel `n` as `TEXCOORD_n`, for every channel the mesh has.
  - Of a channel with 3 or 4 floats per vertex, the first two are written, as for channel 0.
  - glTF allows no gap in the numbers. A channel the mesh lacks below one it has is written as UV
    (0, 0) for every vertex, so `TEXCOORD_n` is always Unity's channel `n`.

### Coordinate conversion

The mesh is converted to glTF's right-handed space the same way the OBJ is:

- Positions, normals and indices are the OBJ's: x negated, each triangle's winding reversed.
- The tangent's x and its handedness (w) are negated too.
- UV v becomes `1 - v`, since a glTF texture's origin is its top left.

### Attributes left out

An attribute that holds values glTF forbids is left out for the whole mesh. That keeps the file
valid, so it opens in any glTF viewer. Normals are never renormalised.

- `NORMAL`, when a normal is not unit length (within 0.00674, the Khronos validator's
  tolerance), a zero normal included.
- `TANGENT`, when a tangent's xyz is not unit length or its w is not exactly 1 or -1.
- `TANGENT`, whenever `NORMAL` is left out or missing: viewers must ignore tangents without
  normals.
- `COLOR_0`, when a component is outside 0 to 1 (HDR colours).

## Errors

`meshToObj()` throws:

- `UnsupportedError` when the mesh has no vertices or no positions (AssetStudio writes no file
  for it), or an attribute holds too few floats for the vertex count.
- `CorruptError` when the submeshes' index counts reach past the decoded triangles.

`meshToGltf()` throws:

- `UnsupportedError` when:
  - the mesh has no vertices, positions or triangles;
  - an attribute holds a number of floats per vertex glTF cannot take (positions and normals 3
    or 4, tangents 4, colours 3 or 4, UVs 2 to 4);
  - a value of any attribute it writes is NaN or infinite, which glTF does not allow;
  - `materials` has more entries than the mesh has submeshes;
  - a submesh with triangles has a base color texture that is not a PNG file, or the mesh has no UV
    channel 0 to map it by.
- `CorruptError` when a submesh's indices are not whole triangles, or one is past the vertex
  count.

Reading the mesh can throw too, before either function runs. `asset.reader.read()` throws for a mesh
with a submesh of lines or points. To export the rest of such a mesh, read it with
`decodeMesh(asset.reader, { onError: "skip" })` of `unity-asset-reader`. The OBJ then has an empty
group for that submesh, and the glTF has no primitive for it.

## Limitations

- **OBJ:** no materials, tangents, colours, other UV channels, bones or blend shapes.
  AssetStudio's OBJ has none of them.
- **glTF:** no bones or blend shapes. Of a material, only the base color texture and the name: no
  colors, normal maps, transparency, tiling or offset.
- To export a character with its bones, blend shapes and animations, use
  [`unity-asset-reader-animation`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/animation/README.md).

## How it is tested

- **OBJ:** the output is tested against AssetStudio's own OBJ files, from meshes built by Unity
  2019.4, 2020.3, 2022.3 and 6000.3. Among them is a skinned mesh with blend shapes, tangents, colours
  and two UV channels.
- **glTF:** AssetStudio writes no glTF, so the tests check the file with the Khronos glTF
  validator, and compare its geometry with `meshToObj()`'s. One mesh, built by Unity 6000.3 with two
  materials, is exported with its own textures; in the other tests the textures are made by the
  tests.

## Requirements

Node.js 20.19+ or 22.12+ (`engines`: `^20.19.0 || >=22.12.0`), the same as `unity-asset-reader`,
or any browser `unity-asset-reader` runs in.

## Acknowledgements

- [AssetStudio](https://github.com/Razviar/assetstudio) (MIT, © Perfare, RazTools, Razviar):
  `meshToObj()` is hand-ported from `ExportMesh` in its `AssetStudio.CLI/Exporter.cs`, and its
  output is tested against AssetStudio's own OBJ files, from meshes built by Unity 2019.4, 2020.3,
  2022.3 and 6000.3, a skinned one with blend shapes, tangents, colours and two UV channels among them.

The full list is in the [repository README](https://github.com/fatal10110/unity-asset-reader/blob/main/README.md#acknowledgements),
and a comparison with similar npm packages in [COMPARISON.md](https://github.com/fatal10110/unity-asset-reader/blob/main/COMPARISON.md).

## License

MIT. `meshToObj()` ports parts of AssetStudio (MIT); see
[`NOTICE`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/mesh/NOTICE).
