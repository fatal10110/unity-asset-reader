// sceneToGltf with a SkinnedMeshRenderer that lists a bone twice (#420), which glTF
// forbids in a skin. No fixture has one, so the reads of the 2019.4 scene are patched;
// what is expected comes from the patched input.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as gltfValidator from "gltf-validator";
import {
  CorruptError,
  load,
  UnsupportedError,
  type Env,
  type GameObject,
  type MeshData,
  type ObjectReader,
  type SkinnedMeshRenderer,
  type Transform,
} from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { sceneToGltf } from "../src/index.js";

type Skin = NonNullable<MeshData["skin"]>;

/** Make `obj.read()` return its data with `change` applied. */
function patch<T>(obj: ObjectReader, change: Partial<T>): void {
  const patched = { ...obj.read<T>(), ...change };
  Object.defineProperty(obj, "read", { value: () => patched });
}

/** The scene, its skinned renderer and that renderer's mesh, freshly loaded. */
function scene() {
  const env = load(loadFixture("editor/2019.4.41f2/scene/lz4/scene"));
  const root = env.objects.find((o) => o.type === 1 && o.read<GameObject>().m_Name === "scene")!;
  for (const smr of env.objects.filter((o) => o.type === 137)) {
    const renderer = smr.read<SkinnedMeshRenderer>();
    const found = env.resolve(renderer.m_Mesh, smr);
    if (renderer.m_Bones.length > 0 && found.status === "found") {
      const mesh = found.object;
      return { env, root, smr, mesh, bones: renderer.m_Bones, data: mesh.read<MeshData>() };
    }
  }
  throw new Error("no skinned SkinnedMeshRenderer");
}

/** The GameObject name of each entry of `m_Bones`. */
const boneNames = (env: Env, smr: ObjectReader): string[] =>
  smr.read<SkinnedMeshRenderer>().m_Bones.map((bone) => {
    const transform = env.resolve(bone, smr);
    assert.ok(transform.status === "found");
    const go = env.resolve(transform.object.read<Transform>().m_GameObject, transform.object);
    assert.ok(go.status === "found");
    return go.object.read<GameObject>().m_Name;
  });

/** The weight of each bone by name, and nothing for a weight of 0. */
function byName(names: string[], indices: number[], weights: number[]): Record<string, number> {
  const out: Record<string, number> = {};
  weights.forEach((weight, k) => {
    if (weight === 0) return;
    const name = names[indices[k]!]!;
    out[name] = Math.fround((out[name] ?? 0) + weight);
  });
  return out;
}

/** The only skin of a .glb: its joints' names, its matrices, and each vertex's joints and weights. */
function skinOf(glb: Uint8Array) {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const length = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)));
  const read = (index: number, width: number): number[][] => {
    const { bufferView, componentType, count } = json.accessors[index];
    const start = 20 + length + 8 + json.bufferViews[bufferView].byteOffset;
    return Array.from({ length: count }, (_, i) =>
      Array.from({ length: width }, (_, k) =>
        componentType === 5126
          ? view.getFloat32(start + (i * width + k) * 4, true)
          : view.getUint16(start + (i * width + k) * 2, true),
      ),
    );
  };
  assert.equal(json.skins.length, 1);
  const node = json.nodes.find((n: { skin?: number }) => n.skin === 0);
  const { attributes } = json.meshes[node.mesh].primitives[0];
  return {
    joints: json.skins[0].joints.map((j: number) => json.nodes[j].name) as string[],
    matrices: read(json.skins[0].inverseBindMatrices, 16),
    joints0: read(attributes.JOINTS_0, 4),
    weights0: read(attributes.WEIGHTS_0, 4),
  };
}

async function assertValid(glb: Uint8Array): Promise<void> {
  const report = await gltfValidator.validateBytes(glb);
  assert.deepEqual(
    report.issues.messages.filter((m) => m.severity === 0),
    [],
  );
}

test("a bone listed twice with one bind pose is one joint, and each vertex keeps its bone", async () => {
  const { env, root, smr, mesh, bones, data } = scene();
  const unpatched = skinOf(sceneToGltf(env, root));
  // Bone 1 again at index 2, so the later bones move up by one; every other vertex uses the copy.
  const pose = data.m_BindPose;
  patch<SkinnedMeshRenderer>(smr, { m_Bones: [bones[0]!, bones[1]!, ...bones.slice(1)] });
  patch<MeshData>(mesh, {
    m_BindPose: [pose[0]!, pose[1]!, { ...pose[1]! }, ...pose.slice(2)],
    skin: data.skin!.map(({ weight, boneIndex }, v) => ({
      weight,
      boneIndex: boneIndex.map((b) => (b > 1 || (b === 1 && v % 2 === 1) ? b + 1 : b)),
    })) as Skin,
  });
  const skin = mesh.read<MeshData>().skin!;
  const uses = (bone: number) =>
    skin.some((s) => s.boneIndex.some((b, k) => b === bone && s.weight[k] !== 0));
  assert.ok(uses(1) && uses(2), "vertices of both entries");

  const glb = sceneToGltf(env, root);
  await assertValid(glb);
  const out = skinOf(glb);
  const names = boneNames(env, smr);
  assert.deepEqual(out.joints, [...new Set(names)]);
  assert.equal(out.joints.length, bones.length);
  assert.deepEqual(out.matrices, unpatched.matrices);
  skin.forEach(({ boneIndex, weight }, v) => {
    assert.deepEqual(
      byName(out.joints, out.joints0[v]!, out.weights0[v]!),
      byName(names, boneIndex, weight),
      `vertex ${v}`,
    );
  });
});

test("a vertex weighted to both entries of a bone gets one joint with the sum", async () => {
  const { env, root, smr, mesh, bones, data } = scene();
  const copy = bones.length;
  patch<SkinnedMeshRenderer>(smr, { m_Bones: [...bones, bones[0]!] });
  patch<MeshData>(mesh, {
    m_BindPose: [...data.m_BindPose, { ...data.m_BindPose[0]! }],
    skin: data.skin!.map((s, v): Skin[number] =>
      v === 0 ? { weight: [0.25, 0.25, 0.5, 0], boneIndex: [0, 1, copy, 0] } : s,
    ),
  });
  const glb = sceneToGltf(env, root);
  await assertValid(glb);
  const out = skinOf(glb);
  assert.deepEqual(out.joints0[0], [0, 1, 0, 0]);
  assert.deepEqual(out.weights0[0], [0.75, 0.25, 0, 0]);
});

test("a bone listed twice with different bind poses is unsupported, by its index", () => {
  const { env, root, smr, mesh, bones, data } = scene();
  const pose = data.m_BindPose[1]!;
  patch<SkinnedMeshRenderer>(smr, { m_Bones: [...bones, bones[1]!] });
  patch<MeshData>(mesh, { m_BindPose: [...data.m_BindPose, { ...pose, e03: pose.e03 + 1 }] });
  const name = boneNames(env, smr)[1]!;
  assert.throws(
    () => sceneToGltf(env, root),
    (e) => {
      assert.ok(e instanceof UnsupportedError);
      assert.ok(
        e.message.includes(`bone ${bones.length} (path id ${bones[1]!.m_PathID})`),
        e.message,
      );
      assert.ok(e.message.includes(`"${name}" is bone 1 too`), e.message);
      return true;
    },
  );
});

test("a bone index is checked against m_Bones, not the joints", () => {
  const { env, root, smr, mesh, bones, data } = scene();
  patch<SkinnedMeshRenderer>(smr, { m_Bones: [...bones, bones[0]!] });
  patch<MeshData>(mesh, {
    m_BindPose: [...data.m_BindPose, data.m_BindPose[0]!],
    skin: data.skin!.map((s): Skin[number] => ({ ...s, boneIndex: [bones.length + 1, 0, 0, 0] })),
  });
  assert.throws(
    () => sceneToGltf(env, root),
    (e) => {
      assert.ok(e instanceof CorruptError);
      assert.match(
        e.message,
        new RegExp(`bone index ${bones.length + 1} is not one of the ${bones.length + 1} bones`),
      );
      return true;
    },
  );
});
