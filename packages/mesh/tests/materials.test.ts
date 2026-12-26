// meshToGltf's options: materials with a base color texture and the UV
// channels past the first (#402). As in gltf.test.ts there is no golden: the
// Khronos glTF validator checks the file, and the values are compared with the
// mesh's. No fixture holds a mesh together with its texture (the scene
// bundles' material is an Unlit/Color one in a bundle that is not committed),
// so the PNG is made here.

import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { ClassID, crc32, load, UnsupportedError, type MeshData } from "unity-asset-reader";
import * as gltfValidator from "gltf-validator";

import { loadFixture } from "../../../fixtures/helpers.js";
import { meshToGltf } from "../src/index.js";

interface Report {
  issues: { numErrors: number; numWarnings: number; messages: { code: string }[] };
}
const validator = gltfValidator as unknown as {
  validateBytes(data: Uint8Array, options: object): Promise<Report>;
};

interface Gltf {
  meshes: {
    primitives: { attributes: Record<string, number>; indices: number; material?: number }[];
  }[];
  materials?: object[];
  textures?: object[];
  images?: { bufferView: number; mimeType: string }[];
  accessors: { bufferView: number; count: number }[];
  bufferViews: { byteOffset: number; byteLength: number }[];
}

/** Validate a .glb (no error, no warning) and split it into its JSON and binary chunk. */
async function read(glb: Uint8Array): Promise<{ json: Gltf; view: (i: number) => Uint8Array }> {
  const { issues } = await validator.validateBytes(glb, { format: "glb", maxIssues: 0 });
  assert.equal(issues.numErrors + issues.numWarnings, 0, JSON.stringify(issues.messages, null, 2));
  const jsonLength = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength))) as Gltf;
  const bin = glb.subarray(28 + jsonLength);
  const view = (i: number) => {
    const { byteOffset, byteLength } = json.bufferViews[i]!;
    return bin.slice(byteOffset, byteOffset + byteLength);
  };
  return { json, view };
}

/** The floats of an attribute of the file's first primitive. */
function floats({ json, view }: Awaited<ReturnType<typeof read>>, key: string): number[] {
  const index = json.meshes[0]!.primitives[0]!.attributes[key];
  assert.notEqual(index, undefined, key);
  return Array.from(new Float32Array(view(json.accessors[index!]!.bufferView).buffer));
}

/** A UV channel as glTF holds it: two floats per vertex, v from the top. */
function flipped(uv: Float32Array, stride = 2): number[] {
  const out: number[] = [];
  for (let at = 0; at < uv.length; at += stride) out.push(uv[at]!, Math.fround(1 - uv[at + 1]!));
  return out;
}

/** A 2 x 2 PNG of one color, 8-bit RGBA. */
function png(...rgba: [number, number, number, number]): Uint8Array {
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "latin1");
    out.set(data, 8);
    out.writeUInt32BE(crc32(out, 4, 8 + data.length), 8 + data.length);
    return out;
  };
  const row = [0, ...rgba, ...rgba];
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
      chunk("IHDR", Uint8Array.of(0, 0, 0, 2, 0, 0, 0, 2, 8, 6, 0, 0, 0)),
      chunk("IDAT", deflateSync(Uint8Array.from([...row, ...row]))),
      chunk("IEND", new Uint8Array(0)),
    ]),
  );
}
const RED = png(255, 0, 0, 255);
const BLUE = png(0, 0, 255, 255);

/** The one Mesh of a scene bundle: one submesh, UV channels 0 and 1. */
function sceneMesh(fixture: string): MeshData {
  const env = load([{ name: fixture, data: loadFixture(fixture) }]);
  return env.objects.find((o) => o.type === ClassID.Mesh)!.read<MeshData>();
}

const SCENES = ["2019.4.41f2", "2020.3.30f1", "2022.3.62f3", "6000.3.26f1", "6000.6.4f1"].flatMap(
  (editor) => ["lz4", "lz4-notypetree"].map((build) => `editor/${editor}/scene/${build}/scene`),
);
for (const fixture of SCENES) {
  test(`${fixture}: its mesh exports with a texture and both UV channels`, async () => {
    const mesh = sceneMesh(fixture);
    const materials = [{ name: "skin", baseColorTexture: RED }];
    const doc = await read(meshToGltf(mesh, { materials, allUvChannels: true }));

    assert.equal(doc.json.meshes[0]!.primitives[0]!.material, 0);
    assert.deepEqual(doc.json.materials, [
      {
        name: "skin",
        pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 },
      },
    ]);
    assert.deepEqual(doc.json.textures, [{ source: 0 }]);
    assert.equal(doc.json.images!.length, 1);
    assert.equal(doc.json.images![0]!.mimeType, "image/png");
    assert.deepEqual(doc.view(doc.json.images![0]!.bufferView), RED);
    assert.deepEqual(floats(doc, "TEXCOORD_0"), flipped(mesh.uv[0]!));
    assert.deepEqual(floats(doc, "TEXCOORD_1"), flipped(mesh.uv[1]!));
  });
}

const SCENE = sceneMesh(SCENES[0]!);

test("without options there are no materials and no UV channel past the first", async () => {
  const glb = meshToGltf(SCENE);
  const { json } = await read(glb);
  assert.equal(json.materials ?? json.textures ?? json.images, undefined);
  assert.equal("material" in json.meshes[0]!.primitives[0]!, false);
  assert.equal("TEXCOORD_1" in json.meshes[0]!.primitives[0]!.attributes, false);
  assert.deepEqual(meshToGltf(SCENE, {}), glb);
  assert.deepEqual(meshToGltf(SCENE, { materials: [], allUvChannels: false }), glb);
});

/** The scene mesh with its triangles in each of `parts` submeshes, but none in the `empty` one. */
function split(parts: number, empty?: number): MeshData {
  const at = Array.from({ length: parts }, (_, i) => i);
  return {
    ...SCENE,
    m_SubMeshes: at.map(() => SCENE.m_SubMeshes[0]!),
    indices: at.map((i) => (i === empty ? new Uint32Array(0) : SCENE.indices[0]!)),
  };
}

test("materials go by submesh, also past an empty one, and a shared PNG is embedded once", async () => {
  const doc = await read(
    meshToGltf(split(6, 1), {
      materials: [
        { name: "a", baseColorTexture: RED },
        { name: "of the empty submesh" },
        { name: "c", baseColorTexture: BLUE },
        null,
        { name: "e", baseColorTexture: RED },
      ],
    }),
  );
  const { primitives } = doc.json.meshes[0]!;
  // Submeshes 0, 2, 3, 4 and 5; the last has no entry.
  assert.deepEqual(
    primitives.map((p) => p.material),
    [0, 1, undefined, 2, undefined],
  );
  const textured = (name: string, index: number) => ({
    name,
    pbrMetallicRoughness: { baseColorTexture: { index }, metallicFactor: 0 },
  });
  assert.deepEqual(doc.json.materials, [textured("a", 0), textured("c", 1), textured("e", 0)]);
  assert.deepEqual(
    doc.json.images!.map((image) => doc.view(image.bufferView)),
    [RED, BLUE],
  );
});

test("a material without a texture needs no UVs", async () => {
  const { json } = await read(meshToGltf({ ...SCENE, uv: [] }, { materials: [{ name: "plain" }] }));
  assert.deepEqual(json.materials, [
    { name: "plain", pbrMetallicRoughness: { metallicFactor: 0 } },
  ]);
  assert.equal(json.images, undefined);
});

test("a UV channel below another that the mesh lacks is written as (0, 0)", async () => {
  const [uv0, uv1] = SCENE.uv as [Float32Array, Float32Array];
  const wide = Float32Array.from({ length: SCENE.vertexCount * 4 }, (_, i) => i / 8);
  const mesh = { ...SCENE, uv: [undefined, uv1, new Float32Array(0), wide, undefined] };
  const doc = await read(meshToGltf(mesh, { allUvChannels: true }));
  const { attributes } = doc.json.meshes[0]!.primitives[0]!;
  assert.deepEqual(
    Object.keys(attributes).filter((key) => key.startsWith("TEXCOORD_")),
    ["TEXCOORD_0", "TEXCOORD_1", "TEXCOORD_2", "TEXCOORD_3"],
  );
  const zeros = flipped(new Float32Array(uv0.length));
  assert.deepEqual(floats(doc, "TEXCOORD_0"), zeros);
  assert.deepEqual(floats(doc, "TEXCOORD_1"), flipped(uv1));
  assert.deepEqual(floats(doc, "TEXCOORD_2"), zeros);
  // Of a channel with 4 floats per vertex, the first two.
  assert.deepEqual(floats(doc, "TEXCOORD_3"), flipped(wide, 4));
});

test("a mesh without UVs has none with allUvChannels either", async () => {
  const { json } = await read(meshToGltf({ ...SCENE, uv: [] }, { allUvChannels: true }));
  const { attributes } = json.meshes[0]!.primitives[0]!;
  assert.equal(
    Object.keys(attributes).some((key) => key.startsWith("TEXCOORD_")),
    false,
  );
});

/** The UnsupportedError a call throws, matching `message`. */
function refused(call: () => unknown, message: RegExp): void {
  assert.throws(call, (e: unknown) => {
    assert.ok(e instanceof UnsupportedError, String(e));
    assert.match(e.message, message);
    return true;
  });
}

test("what the options cannot be written from is refused", () => {
  const textured = (baseColorTexture: Uint8Array) => ({ materials: [{ baseColorTexture }] });
  refused(
    () => meshToGltf(SCENE, { materials: [null, null] }),
    /materials for glTF: 2 for 1 submeshes \(Mesh "skinned"/,
  );
  refused(
    () => meshToGltf(SCENE, textured(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0))),
    /base color texture of Mesh "skinned" submesh 0: bytes ff d8 ff e0\.\.\. \(/,
  );
  refused(() => meshToGltf(SCENE, textured(new Uint8Array(0))), /submesh 0: no bytes/);
  refused(
    () => meshToGltf({ ...SCENE, uv: [undefined, SCENE.uv[1]] }, textured(RED)),
    /base color texture: a mesh without UV channel 0 \(Mesh "skinned" submesh 0/,
  );
  // A bad value in a channel is one only when the channel is written.
  const nan = { ...SCENE, uv: [SCENE.uv[0], new Float32Array(SCENE.uv[1]!.length).fill(NaN)] };
  assert.ok(meshToGltf(nan));
  refused(() => meshToGltf(nan, { allUvChannels: true }), /UV1 value: NaN/);
});
