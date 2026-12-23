// sceneToGltf with skin weights that do not sum to 1 (#483), which glTF forbids. The
// weights of the 2019.4 scene's mesh are patched; the Khronos validator says which
// weights pass, and what is expected comes from the patched input.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as gltfValidator from "gltf-validator";
import {
  CorruptError,
  load,
  type GameObject,
  type MeshData,
  type SkinnedMeshRenderer,
} from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { sceneToGltf } from "../src/index.js";

type Influence = NonNullable<MeshData["skin"]>[number];

/** The scene exported with the first vertices' influences replaced. */
function exportWith(influences: Influence[]): Uint8Array {
  const env = load(loadFixture("editor/2019.4.41f2/scene/lz4/scene"));
  const root = env.objects.find((o) => o.type === 1 && o.read<GameObject>().m_Name === "scene")!;
  const smr = env.objects.find(
    (o) => o.type === 137 && o.read<SkinnedMeshRenderer>().m_Bones.length > 0,
  )!;
  const found = env.resolve(smr.read<SkinnedMeshRenderer>().m_Mesh, smr);
  assert.ok(found.status === "found");
  const data = found.object.read<MeshData>();
  const skin = data.skin!.map((s, v) => influences[v] ?? s);
  assert.ok(influences.length <= skin.length);
  Object.defineProperty(found.object, "read", { value: () => ({ ...data, skin }) });
  return sceneToGltf(env, root);
}

/** The joints and weights of each vertex of the only skin. */
function skinOf(glb: Uint8Array): { joints: number[]; weights: number[] }[] {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const length = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)));
  const node = json.nodes.find((n: { skin?: number }) => n.skin === 0);
  const { JOINTS_0, WEIGHTS_0 } = json.meshes[node.mesh].primitives[0].attributes;
  const start = (index: number): number =>
    20 + length + 8 + json.bufferViews[json.accessors[index].bufferView].byteOffset;
  return Array.from({ length: json.accessors[WEIGHTS_0].count }, (_, v) => ({
    joints: [0, 1, 2, 3].map((k) => view.getUint16(start(JOINTS_0) + (v * 4 + k) * 2, true)),
    weights: [0, 1, 2, 3].map((k) => view.getFloat32(start(WEIGHTS_0) + (v * 4 + k) * 4, true)),
  }));
}

async function assertValid(glb: Uint8Array): Promise<void> {
  const report = await gltfValidator.validateBytes(glb);
  assert.deepEqual(
    report.issues.messages.filter((m) => m.severity === 0),
    [],
  );
}

const f32 = (weights: number[]): number[] => weights.map(Math.fround);

test("a mesh with bone indices only (every weight 0) is on each vertex's first bone", async () => {
  const bones: Influence["boneIndex"][] = [
    [0, 0, 0, 0],
    [1, 0, 0, 0],
    [2, 1, 0, 0],
    [1, 1, 1, 1],
    [0, 1, 2, 3],
    [3, 0, 0, 0],
    [4, 4, 0, 0],
    [2, 2, 2, 2],
  ];
  const glb = exportWith(bones.map((boneIndex) => ({ weight: [0, 0, 0, 0], boneIndex })));
  await assertValid(glb);
  const skin = skinOf(glb);
  assert.equal(skin.length, bones.length, "every vertex patched");
  skin.forEach(({ joints, weights }, v) => {
    assert.equal(joints[0], bones[v]![0]);
    assert.deepEqual(weights, [1, 0, 0, 0]);
  });
});

test("weights the validator would refuse are scaled to a sum of 1", async () => {
  const refused: Influence["weight"][] = [
    [0.5, 0.49998, 0, 0],
    [1, 1, 1, 1],
    [0.1, 0.2, 0.3, 0.1],
    [0, 0.25, 0, 0],
    // Just past the validator's tolerance of 2e-7 per weight that is not 0.
    [1 - 3e-7, 0, 0, 0],
    [0.5, 0.5 - 5e-7, 0, 0],
  ];
  const glb = exportWith(refused.map((weight) => ({ weight, boneIndex: [0, 1, 2, 3] })));
  await assertValid(glb);
  const skin = skinOf(glb);
  refused.forEach((weight, v) => {
    const sum = weight.reduce((a, b) => a + b);
    assert.notDeepEqual(skin[v]!.weights, f32(weight), `vertex ${v} is scaled`);
    skin[v]!.weights.forEach((w, k) => {
      assert.ok(Math.abs(w - weight[k]! / sum) < 2e-7, `vertex ${v} weight ${k}: ${w}`);
    });
  });
});

test("weights the validator accepts stay bit for bit, also when their sum is not exactly 1", async () => {
  const accepted: Influence["weight"][] = [
    [1, 0, 0, 0],
    [1 - 1.2e-7, 0, 0, 0],
    [0.5, 0.5 - 3e-7, 0, 0],
    [0.25, 0.25, 0.25, 0.25 - 5e-7],
    [0.1, 0.2, 0.3, 0.4],
  ];
  const glb = exportWith(accepted.map((weight) => ({ weight, boneIndex: [0, 1, 2, 3] })));
  await assertValid(glb);
  const skin = skinOf(glb);
  accepted.forEach((weight, v) => assert.deepEqual(skin[v]!.weights, f32(weight), `vertex ${v}`));
});

test("weights that no scale brings to a sum of 1 are a CorruptError", () => {
  for (const weight of [
    [0.5, -0.5, 0, 0],
    [-1, 0, 0, 0],
    [Number.NaN, 0, 0, 0],
    [Number.POSITIVE_INFINITY, 0, 0, 0],
  ] as Influence["weight"][]) {
    assert.throws(
      () => exportWith([{ weight, boneIndex: [0, 1, 2, 3] }]),
      (e) => {
        assert.ok(e instanceof CorruptError);
        assert.match(e.message, /vertex 0: its bone weights sum to/);
        return true;
      },
    );
  }
});
