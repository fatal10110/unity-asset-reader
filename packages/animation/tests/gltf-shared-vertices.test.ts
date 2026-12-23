// sceneToGltf writes a mesh's vertices once for the renderers that use them alike (#493).
// No fixture is statically batched and none has two such renderers, so the reads of the
// 2019.4 scene are patched and renderers added. What is expected comes from the patched input.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as gltfValidator from "gltf-validator";
import {
  load,
  type Env,
  type GameObject,
  type MeshData,
  type MeshFilter,
  type MeshRenderer,
  type ObjectReader,
  type PPtr,
  type SkinnedMeshRenderer,
} from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { sceneToGltf } from "../src/index.js";

const MESH_RENDERER = 23;
const MESH_FILTER = 33;
const SKINNED_MESH_RENDERER = 137;

const NULL: PPtr = { m_FileID: 0, m_PathID: 0n };
/** The two submeshes the patched mesh has. */
const SUBMESHES = [new Uint32Array([0, 2, 1]), new Uint32Array([1, 2, 3, 2, 4, 3])];

interface Primitive {
  attributes: Record<string, number>;
  targets: Record<string, number>[];
  indices: number;
}

/** Make `obj.read()` return its data with `change` applied. */
function patch<T>(obj: ObjectReader, change: Partial<T>): void {
  const patched = { ...obj.read<T>(), ...change };
  Object.defineProperty(obj, "read", { value: () => patched, configurable: true });
}

const gameObject = (env: Env, name: string): ObjectReader =>
  env.objects.find((o) => o.type === 1 && o.read<GameObject>().m_Name === name)!;

/** The component of class `type` on the first GameObject `name`. */
function component(env: Env, name: string, type: number): ObjectReader {
  const go = gameObject(env, name);
  for (const { component } of go.read<GameObject>().m_Component) {
    const found = env.resolve(component, go);
    if (found.status === "found" && found.object.type === type) return found.object;
  }
  throw new Error(`no component ${type} on ${name}`);
}

/**
 * Give the GameObject `name` one more component, of class `type` and with `data`.
 * The object is a Transform of `humanoid`, the bundle's other hierarchy, which is
 * not exported here.
 */
function addComponent(env: Env, name: string, type: number, spare: string, data: object): void {
  const obj = component(env, spare, 4);
  Object.defineProperty(obj, "type", { value: type });
  Object.defineProperty(obj, "read", { value: () => data, configurable: true });
  const go = gameObject(env, name);
  const added = { component: { m_FileID: 0, m_PathID: obj.pathId } };
  patch<GameObject>(go, { m_Component: [...go.read<GameObject>().m_Component, added] });
}

/** The scene, its mesh in two submeshes. `Prop` and `Skin` render that mesh; `Hidden` is Prop's child. */
function scene() {
  const env = load(loadFixture("editor/2019.4.41f2/scene/lz4/scene"));
  const filter = component(env, "Prop", MESH_FILTER);
  const found = env.resolve(filter.read<MeshFilter>().m_Mesh, filter);
  assert.ok(found.status === "found");
  patch<MeshData>(found.object, { indices: SUBMESHES });
  return { env, mesh: found.object, filter, skin: component(env, "Skin", SKINNED_MESH_RENDERER) };
}

/** A .glb's JSON, the mesh nodes by name, and the values of an accessor of 16-bit integers. */
function parse(glb: Uint8Array) {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const length = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)));
  const integers = (index: number): number[] => {
    const { bufferView, componentType, count, type } = json.accessors[index];
    assert.equal(componentType, 5123);
    const start = 20 + length + 8 + json.bufferViews[bufferView].byteOffset;
    return Array.from({ length: count * (type === "VEC4" ? 4 : 1) }, (_, i) =>
      view.getUint16(start + i * 2, true),
    );
  };
  const node = (name: string) => {
    const found = json.nodes.filter(
      (n: { name: string; mesh?: number }) => n.name === name && n.mesh !== undefined,
    );
    assert.equal(found.length, 1, `one node ${name} with a mesh`);
    return found[0] as { mesh: number; skin: number; weights: number[] };
  };
  const primitives = (name: string): Primitive[] => json.meshes[node(name).mesh].primitives;
  return { json, integers, node, primitives };
}

async function assertValid(glb: Uint8Array): Promise<void> {
  const report = await gltfValidator.validateBytes(glb);
  assert.deepEqual(
    report.issues.messages.filter((m) => m.severity === 0),
    [],
  );
}

/** A submesh's indices as the export writes them: each triangle reversed. */
const reversed = (indices: Uint32Array): number[] =>
  Array.from(indices, (_, i) => indices[i - (i % 3) + 2 - (i % 3)]!);

test("two batched renderers of one mesh share its vertices, each with its own indices", async () => {
  const { env, filter } = scene();
  const batch = (firstSubMesh: number): Partial<MeshRenderer> => ({
    m_StaticBatchInfo: { firstSubMesh, subMeshCount: 1 },
    m_StaticBatchRoot: NULL,
  });
  const renderer = component(env, "Prop", MESH_RENDERER);
  addComponent(env, "Hidden", MESH_FILTER, "LeftToes", filter.read<MeshFilter>());
  const second = { ...renderer.read<MeshRenderer>(), ...batch(1) };
  addComponent(env, "Hidden", MESH_RENDERER, "RightToes", second);
  patch<MeshRenderer>(renderer, batch(0));

  const glb = sceneToGltf(env, gameObject(env, "Prop"));
  await assertValid(glb);
  const { json, integers, primitives } = parse(glb);
  const [first, ...rest] = [...primitives("Prop"), ...primitives("Hidden")];
  assert.equal(rest.length, 1, "one submesh each");
  assert.deepEqual(Object.keys(first!.attributes), ["POSITION", "NORMAL", "TEXCOORD_0"]);
  assert.deepEqual(rest[0]!.attributes, first!.attributes);
  assert.equal(first!.targets.length, 2);
  assert.deepEqual(rest[0]!.targets, first!.targets);
  assert.deepEqual(integers(first!.indices), reversed(SUBMESHES[0]!));
  assert.deepEqual(integers(rest[0]!.indices), reversed(SUBMESHES[1]!));

  // Nothing is written that no primitive uses, a second copy of the vertices say.
  const used = [first!, ...rest].flatMap((p) => [
    p.indices,
    ...[p.attributes, ...p.targets].flatMap((a) => Object.values(a)),
  ]);
  assert.equal(json.accessors.length, new Set(used).size);
});

test("renderers share a mesh's vertices only when their joints are the same", async () => {
  const { env, mesh, skin } = scene();
  const { m_Bones: bones } = skin.read<SkinnedMeshRenderer>();
  // Bones 0 and 1 with one bind pose, so that a renderer may have one Transform as both.
  const [pose, , ...poses] = mesh.read<MeshData>().m_BindPose;
  patch<MeshData>(mesh, { m_BindPose: [pose!, { ...pose! }, ...poses] });
  patch<SkinnedMeshRenderer>(skin, { m_BlendShapeWeights: [100, 0] });
  const add = (name: string, spare: string, change: Partial<SkinnedMeshRenderer>) => {
    const data = { ...skin.read<SkinnedMeshRenderer>(), ...change };
    addComponent(env, name, SKINNED_MESH_RENDERER, spare, data);
  };
  add("Hidden", "LeftToes", { m_Bones: [...bones].reverse(), m_BlendShapeWeights: [0, 50] });
  add("Armature", "RightToes", { m_Bones: [bones[0]!, bones[0]!, ...bones.slice(2)] });

  const glb = sceneToGltf(env, gameObject(env, "scene"));
  await assertValid(glb);
  const { json, integers, node, primitives } = parse(glb);
  const vertices = (name: string) => {
    const [{ attributes, targets }, ...others] = primitives(name) as [Primitive, ...Primitive[]];
    for (const p of others) assert.deepEqual([p.attributes, p.targets], [attributes, targets]);
    return { attributes, targets };
  };
  const accessors = (name: string) => {
    const { attributes, targets } = vertices(name);
    return [attributes, ...targets].flatMap((a) => Object.values(a));
  };

  // Other bones in the same slots: one JOINTS_0, a skin and blend shape weights of its own.
  assert.deepEqual(vertices("Hidden"), vertices("Skin"));
  const joints = (name: string): number[] => json.skins[node(name).skin].joints;
  assert.deepEqual(joints("Hidden"), [...joints("Skin")].reverse());
  assert.ok(node("Skin").weights[0]! > 0 && node("Hidden").weights[0] === 0);

  // One bone in two slots: other joint numbers, so vertices of its own.
  const slots = (name: string) => integers(vertices(name).attributes.JOINTS_0!);
  assert.notDeepEqual(slots("Armature"), slots("Skin"));
  // No skin: no JOINTS_0 and WEIGHTS_0, so vertices of its own too.
  assert.equal(vertices("Prop").attributes.JOINTS_0, undefined);
  const all = ["Skin", "Armature", "Prop"].flatMap(accessors);
  assert.equal(new Set(all).size, all.length, "no accessor in common");
});
