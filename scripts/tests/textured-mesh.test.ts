// A mesh exported with its own base color textures (#402), as packages/mesh/README.md shows:
// the renderer's materials, each `_MainTex` decoded and encoded as PNG, meshToGltf(). The
// fixture is a mesh of two submeshes with a material each (fixtures/BUILDING.md section 37).
// Here and not in packages/mesh, which does not depend on the texture package (R14).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import {
  ClassID,
  load,
  resolveOrThrow,
  type Env,
  type GameObject,
  type Material,
  type MeshData,
  type MeshFilter,
  type ObjectReader,
  type PPtr,
  type Texture2D,
} from "../../packages/core/src/index.js";
import { meshToGltf } from "../../packages/mesh/src/index.js";
import { decodeTexture2D, encodePng } from "../../packages/texture/src/index.js";
import { loadFixture } from "../../fixtures/helpers.js";

const validator = createRequire(import.meta.url)("gltf-validator") as {
  validateBytes(
    data: Uint8Array,
    options: object,
  ): Promise<{ issues: { numErrors: number; numWarnings: number; messages: unknown[] } }>;
};

/** The material `pointer` names and its base color texture, decoded and as PNG. */
async function materialAt(env: Env, pointer: PPtr, renderer: ObjectReader) {
  const object = resolveOrThrow(env, pointer, renderer, "m_Materials", ClassID.Material);
  const { m_Name, m_SavedProperties } = object.read<Material>();
  const slot = m_SavedProperties.m_TexEnvs.find(([name]) => name === "_MainTex")!;
  const texture = resolveOrThrow(env, slot[1].m_Texture, object, "_MainTex", ClassID.Texture2D);
  return {
    name: m_Name,
    baseColorTexture: encodePng(await decodeTexture2D(texture.read<Texture2D>())),
  };
}

/** The pixels of an 8-bit RGBA PNG whose rows have no filter, as encodePng() writes them. */
function pixels(png: Uint8Array): number[][] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16);
  const data: Uint8Array[] = [];
  for (let at = 8; at < png.length; at += 12 + view.getUint32(at)) {
    const type = new TextDecoder().decode(png.subarray(at + 4, at + 8));
    if (type === "IDAT") data.push(png.subarray(at + 8, at + 8 + view.getUint32(at)));
  }
  const raw = inflateSync(Buffer.concat(data));
  const out: number[][] = [];
  for (let row = 0; row < raw.length; row += 1 + width * 4) {
    assert.equal(raw[row], 0, "a row without a filter");
    for (let x = 0; x < width; x++) out.push([...raw.subarray(row + 1 + x * 4, row + 5 + x * 4)]);
  }
  return out;
}

/** What the build script draws: R an x ramp, G a y ramp, B the material's; rows top down. */
const drawn = (blue: number) =>
  Array.from({ length: 16 }, (_, i) => [(i % 4) * 80, (3 - Math.floor(i / 4)) * 80, blue, 255]);

for (const build of ["lz4", "lz4-notypetree"]) {
  test(`${build}: a mesh exports with its own base color textures and no validator error`, async () => {
    const name = `editor/6000.3.26f1/textured-mesh/${build}/textured-mesh`;
    const env = load([{ name, data: loadFixture(name) }]);
    const renderer = env.objects.find((o) => o.type === ClassID.MeshRenderer)!;
    const { m_GameObject, m_Materials } = renderer.read<{
      m_GameObject: PPtr;
      m_Materials: PPtr[];
    }>();
    const go = resolveOrThrow(env, m_GameObject, renderer, "m_GameObject", ClassID.GameObject);
    assert.equal(go.read<GameObject>().m_Name, "crate");
    const filter = env.objects.find((o) => o.type === ClassID.MeshFilter)!;
    const { m_Mesh } = filter.read<MeshFilter>();
    const mesh = resolveOrThrow(env, m_Mesh, filter, "m_Mesh", ClassID.Mesh).read<MeshData>();
    const materials = await Promise.all(m_Materials.map((p) => materialAt(env, p, renderer)));

    const glb = meshToGltf(mesh, { materials, allUvChannels: true });

    const { issues } = await validator.validateBytes(glb, { format: "glb", maxIssues: 0 });
    assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages));
    assert.equal(issues.numWarnings, 0, JSON.stringify(issues.messages));
    const jsonLength = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
    /** The pixels of the texture the primitive at `i` is drawn with, and its material's name. */
    const drawnWith = (i: number) => {
      const material = json.materials[json.meshes[0].primitives[i].material];
      const { index } = material.pbrMetallicRoughness.baseColorTexture;
      const image = json.images[json.textures[index].source];
      const { byteOffset, byteLength } = json.bufferViews[image.bufferView];
      const at = 28 + jsonLength + byteOffset;
      return { name: material.name, pixels: pixels(glb.slice(at, at + byteLength)) };
    };
    assert.equal(json.meshes[0].primitives.length, 2);
    assert.deepEqual(drawnWith(0), { name: "front", pixels: drawn(0) });
    assert.deepEqual(drawnWith(1), { name: "back", pixels: drawn(128) });
    for (const { attributes } of json.meshes[0].primitives) {
      assert.ok("TEXCOORD_0" in attributes && "TEXCOORD_1" in attributes);
    }
  });
}
