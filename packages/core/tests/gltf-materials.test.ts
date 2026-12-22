// GltfWriter's textures and materials (#402). That a file with them passes the
// Khronos validator is tested here on the smallest one, and on real meshes in
// packages/mesh/tests/materials.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import * as gltfValidator from "gltf-validator";

import { GltfWriter, UnsupportedError, type GltfMaterial } from "../src/index.js";

const validator = gltfValidator as unknown as {
  validateBytes(
    data: Uint8Array,
    options: object,
  ): Promise<{ issues: { numErrors: number; numWarnings: number; messages: object[] } }>;
};

/** A 1 x 1 PNG, 8-bit greyscale (67 bytes, so its buffer view needs padding). */
const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

/** A writer with one triangle using `material`, with `TEXCOORD_0` unless `uvs` is false. */
function triangle(material: GltfMaterial, { uvs = true, use = 0 } = {}): GltfWriter {
  const gltf = new GltfWriter("test");
  gltf.addTexture(PNG);
  gltf.addMaterial(material);
  const POSITION = gltf.addAccessor({
    data: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    type: "VEC3",
    target: "ARRAY_BUFFER",
    bounds: true,
  });
  const attributes: Record<string, number> = { POSITION };
  if (uvs) {
    attributes.TEXCOORD_0 = gltf.addAccessor({
      data: new Float32Array(6),
      type: "VEC2",
      target: "ARRAY_BUFFER",
    });
  }
  gltf.addScene([
    gltf.addNode({ mesh: gltf.addMesh({ primitives: [{ attributes, material: use }] }) }),
  ]);
  return gltf;
}

test("a texture added before the accessors, of a length not a multiple of 4, is valid", async () => {
  assert.notEqual(PNG.length % 4, 0);
  const glb = triangle({ name: "m", baseColorTexture: 0, metallicFactor: 0.5 }).toGlb();
  const { issues } = await validator.validateBytes(glb, { format: "glb", maxIssues: 0 });
  assert.equal(issues.numErrors + issues.numWarnings, 0, JSON.stringify(issues.messages, null, 2));

  const jsonLength = new DataView(glb.buffer).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
  assert.deepEqual(json.images, [{ bufferView: 0, mimeType: "image/png" }]);
  assert.deepEqual(json.textures, [{ source: 0 }]);
  assert.deepEqual(json.materials, [
    {
      name: "m",
      pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0.5 },
    },
  ]);
  assert.deepEqual(json.bufferViews[0], { buffer: 0, byteOffset: 0, byteLength: PNG.length });
  assert.deepEqual(glb.subarray(28 + jsonLength, 28 + jsonLength + PNG.length), PNG);
});

const REFUSED: [what: string, call: () => unknown, message: RegExp][] = [
  [
    "a texture that is not a PNG file",
    () => new GltfWriter("test").addTexture(new TextEncoder().encode("GIF89a")),
    /glTF texture 0: bytes 47 49 46 38 39 61\.\.\. \(a texture is embedded as a PNG file\)/,
  ],
  [
    "a PNG file cut inside its first 16 bytes",
    () => new GltfWriter("test").addTexture(PNG.subarray(0, 15), "the texture"),
    /unsupported the texture: bytes 89 50 4e 47 0d 0a 1a 0a/,
  ],
  [
    "a material with a texture that was not added",
    () => triangle({ baseColorTexture: 1 }).toGlb(),
    /material 0 baseColorTexture: 1 \(1 textures were added\)/,
  ],
  [
    "a metallicFactor above 1",
    () => triangle({ metallicFactor: 1.5 }).toGlb(),
    /material 0 metallicFactor: 1\.5 \(0 to 1\)/,
  ],
  [
    "a NaN metallicFactor",
    () => triangle({ metallicFactor: NaN }).toGlb(),
    /material 0 metallicFactor: NaN/,
  ],
  [
    "a primitive with a material that was not added",
    () => triangle({}, { use: 1 }).toGlb(),
    /mesh 0 primitive 0 material: 1 \(1 materials were added\)/,
  ],
  [
    "a textured primitive without TEXCOORD_0",
    () => triangle({ baseColorTexture: 0 }, { uvs: false }).toGlb(),
    /mesh 0 primitive 0 material: 0 \(its texture needs TEXCOORD_0\)/,
  ],
];
for (const [what, call, message] of REFUSED) {
  test(`refuses ${what}`, () => {
    assert.throws(call, (e: unknown) => {
      assert.ok(e instanceof UnsupportedError, String(e));
      assert.match(e.message, message);
      return true;
    });
  });
}

test("a material without a texture needs no TEXCOORD_0", () => {
  assert.ok(triangle({ name: "plain" }, { uvs: false }).toGlb());
});
