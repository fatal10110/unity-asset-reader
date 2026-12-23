// sceneToGltf with statically batched renderers (#482). No fixture is statically
// batched, so the reads of the 2019.4 scene are patched. What is expected comes from
// the patched input, and which submeshes are written from AssetStudio's
// ConvertMeshRenderer (ModelConverter.cs:278). Where the mesh is placed is the
// owner's decision (plan revision 2026-12-23c), not upstream's.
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
  type MeshFilter,
  type MeshRenderer,
  type ObjectReader,
  type PPtr,
  type SkinnedMeshRenderer,
  type Transform,
} from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { sceneToGltf } from "../src/index.js";

const NULL: PPtr = { m_FileID: 0, m_PathID: 0n };
/** The two submeshes the patched mesh has. */
const SUBMESHES = [new Uint32Array([0, 2, 1]), new Uint32Array([1, 2, 3, 2, 4, 3])];

interface Node {
  name: string;
  mesh?: number;
  children?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  weights?: number[];
}

/** Make `obj.read()` return its data with `change` applied. */
function patch<T>(obj: ObjectReader, change: Partial<T>): void {
  const patched = { ...obj.read<T>(), ...change };
  Object.defineProperty(obj, "read", { value: () => patched });
}

/** The component of class `type` on the only GameObject `name`. */
function component(env: Env, name: string, type: number): ObjectReader {
  const go = env.objects.find((o) => o.type === 1 && o.read<GameObject>().m_Name === name)!;
  for (const { component } of go.read<GameObject>().m_Component) {
    const found = env.resolve(component, go);
    if (found.status === "found" && found.object.type === type) return found.object;
  }
  throw new Error(`no component ${type} on ${name}`);
}

const pointer = (obj: ObjectReader): PPtr => ({ m_FileID: 0, m_PathID: obj.pathId });

/**
 * The scene, its mesh in two submeshes, `scene` and `Armature` moved. `Prop` is
 * moved in the fixture already; `Hidden` is its child, `Skin` and `Armature` its
 * siblings.
 */
function scene() {
  const env = load(loadFixture("editor/2019.4.41f2/scene/lz4/scene"));
  const root = env.objects.find((o) => o.type === 1 && o.read<GameObject>().m_Name === "scene")!;
  const filter = component(env, "Prop", 33);
  const found = env.resolve(filter.read<MeshFilter>().m_Mesh, filter);
  assert.ok(found.status === "found");
  patch<MeshData>(found.object, { indices: SUBMESHES });
  patch<Transform>(component(env, "scene", 4), { m_LocalPosition: { x: 5, y: 6, z: 7 } });
  patch<Transform>(component(env, "Armature", 4), { m_LocalPosition: { x: 1, y: 2, z: 3 } });
  const mesh = found.object.read<MeshData>();
  return { env, root, renderer: component(env, "Prop", 23), mesh };
}

/** A .glb's JSON and the values of an accessor of floats or 16-bit indices. */
function parse(glb: Uint8Array) {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const length = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)));
  const data = (index: number): number[] => {
    const { bufferView, componentType, count, type } = json.accessors[index];
    const start = 20 + length + 8 + json.bufferViews[bufferView].byteOffset;
    return Array.from({ length: count * (type === "VEC3" ? 3 : 1) }, (_, i) =>
      componentType === 5126
        ? view.getFloat32(start + i * 4, true)
        : view.getUint16(start + i * 2, true),
    );
  };
  const nodes = json.nodes as Node[];
  const holders = nodes.flatMap((n, i) => (n.name === "Prop" && n.mesh !== undefined ? [i] : []));
  assert.equal(holders.length, 1, "one node Prop with a mesh");
  const holder = holders[0]!;
  return { json, data, nodes, holder, primitives: json.meshes[nodes[holder]!.mesh!].primitives };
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

/** The nodes' names and transforms. */
const transforms = (nodes: Node[]) =>
  nodes.map(({ name, translation, rotation, scale }) => ({ name, translation, rotation, scale }));

test("a renderer of submesh 1 of 2 is written with one primitive, that submesh's", async () => {
  const { env, root, renderer } = scene();
  const all = parse(sceneToGltf(env, root));
  assert.equal(all.primitives.length, 2, "not batched: every submesh");
  patch<MeshRenderer>(renderer, { m_StaticBatchInfo: { firstSubMesh: 1, subMeshCount: 1 } });
  const glb = sceneToGltf(env, root);
  await assertValid(glb);
  const { data, primitives } = parse(glb);
  assert.equal(primitives.length, 1);
  assert.deepEqual(data(primitives[0].indices), reversed(SUBMESHES[1]!));
});

test("without m_StaticBatchInfo, m_SubsetIndices name the submeshes (before Unity 5.5)", async () => {
  const { env, root, renderer } = scene();
  const old = { m_StaticBatchInfo: undefined, m_SubsetIndices: [1] };
  patch<object>(renderer, old);
  const glb = sceneToGltf(env, root);
  await assertValid(glb);
  const { data, primitives, json, holder } = parse(glb);
  assert.equal(primitives.length, 1);
  assert.deepEqual(data(primitives[0].indices), reversed(SUBMESHES[1]!));
  assert.ok(json.scenes[0].nodes.includes(holder), "batched: at the scene's root");
});

for (const [title, batchRoot] of [
  ["its batch root's node", "Armature"],
  ["the glTF scene's root without a batch root", undefined],
] as const) {
  test(`a batched mesh is at ${title}, and no other node moves`, async () => {
    const { env, root, renderer, mesh } = scene();
    const before = parse(sceneToGltf(env, root));
    patch<MeshRenderer>(renderer, {
      m_StaticBatchInfo: { firstSubMesh: 0, subMeshCount: 1 },
      m_StaticBatchRoot: batchRoot ? pointer(component(env, batchRoot, 4)) : NULL,
    });
    const glb = sceneToGltf(env, root);
    await assertValid(glb);
    const { json, data, nodes, holder, primitives } = parse(glb);

    // The mesh's node has no transform, so its vertices keep their place under its parent.
    assert.deepEqual(Object.keys(nodes[holder]!).sort(), ["mesh", "name"]);
    const parents = nodes.filter((n) => n.children?.includes(holder)).map((n) => n.name);
    assert.deepEqual(parents, batchRoot ? [batchRoot] : []);
    assert.deepEqual(json.scenes[0].nodes, batchRoot ? [0] : [0, holder]);
    const stride = mesh.vertices!.length / mesh.vertexCount;
    const expected = Array.from({ length: mesh.vertexCount }, (_, v) => [
      -mesh.vertices![v * stride]!,
      mesh.vertices![v * stride + 1]!,
      mesh.vertices![v * stride + 2]!,
    ]).flat();
    const positions = data(primitives[0].attributes.POSITION);
    // + 0: -0 and 0 are one position.
    assert.deepEqual(
      positions.map((p) => p + 0),
      expected.map((p) => p + 0),
    );

    // Prop itself, its child, its siblings and its parent: the nodes of the unbatched
    // export, with the same transforms and children, the new node aside.
    assert.equal(nodes.length, before.nodes.length + 1);
    const others = nodes.slice(0, -1);
    assert.equal(holder, nodes.length - 1);
    assert.deepEqual(transforms(others), transforms(before.nodes));
    assert.deepEqual(
      others.map((n) => (n.children ?? []).filter((c) => c !== holder)),
      before.nodes.map((n) => n.children ?? []),
    );
    assert.equal(nodes[before.holder]!.mesh, undefined, "Prop's own node has no mesh");
  });
}

test("a batched mesh under an ancestor of the exported root", async () => {
  const { env, renderer } = scene();
  patch<MeshRenderer>(renderer, {
    m_StaticBatchInfo: { firstSubMesh: 0, subMeshCount: 1 },
    m_StaticBatchRoot: pointer(component(env, "scene", 4)),
  });
  const prop = env.objects.find((o) => o.type === 1 && o.read<GameObject>().m_Name === "Prop")!;
  const glb = sceneToGltf(env, prop);
  await assertValid(glb);
  const { nodes, holder } = parse(glb);
  assert.deepEqual(
    nodes.map((n) => n.name),
    ["scene", "Prop", "Hidden", "Prop"],
  );
  assert.deepEqual(nodes[0]!.children, [1, holder]);
});

test("a batched blend shape renderer's weights are animated on the mesh's node", async () => {
  const { env, root } = scene();
  const clips = env.objects.filter((o) => o.type === 74);
  const weighted = (glb: Uint8Array) => {
    const { json, nodes } = parse(glb);
    const targets = json.animations
      .flatMap((a: { channels: { target: { node: number; path: string } }[] }) => a.channels)
      .filter((c: { target: { path: string } }) => c.target.path === "weights")
      .map((c: { target: { node: number } }) => nodes[c.target.node]!);
    assert.ok(targets.length > 0, "a weights channel");
    return targets as Node[];
  };
  const before = weighted(sceneToGltf(env, root, { clips }));
  patch<SkinnedMeshRenderer>(component(env, "Skin", 137), {
    m_StaticBatchInfo: { firstSubMesh: 0, subMeshCount: 2 },
  });
  const glb = sceneToGltf(env, root, { clips });
  await assertValid(glb);
  const after = weighted(glb);
  assert.equal(after.length, before.length);
  for (const node of after) {
    assert.notEqual(node.mesh, undefined);
    assert.deepEqual(node.weights, before[0]!.weights);
  }
});

test("a submesh the mesh does not have is a CorruptError", () => {
  for (const change of [
    { m_StaticBatchInfo: { firstSubMesh: 1, subMeshCount: 2 } },
    { m_StaticBatchInfo: undefined, m_SubsetIndices: [0, 2] },
  ]) {
    const { env, root, renderer } = scene();
    patch<object>(renderer, change);
    assert.throws(
      () => sceneToGltf(env, root),
      (e) => {
        assert.ok(e instanceof CorruptError);
        assert.match(e.message, /submesh 2, past the 2 submeshes/);
        return true;
      },
    );
  }
});

test("a batch root that is no node of the hierarchy, or not loaded, is unsupported", () => {
  for (const missing of [false, true]) {
    const { env, root, renderer } = scene();
    // `humanoid` is the scene bundle's other root GameObject.
    const outside = missing
      ? { m_FileID: 0, m_PathID: 12345n }
      : pointer(component(env, "humanoid", 4));
    patch<MeshRenderer>(renderer, {
      m_StaticBatchInfo: { firstSubMesh: 0, subMeshCount: 1 },
      m_StaticBatchRoot: outside,
    });
    assert.throws(
      () => sceneToGltf(env, root),
      (e) => {
        assert.ok(e instanceof UnsupportedError);
        assert.match(e.message, /static batch root/);
        assert.ok(e.message.includes(`path id ${outside.m_PathID}`), e.message);
        return true;
      },
    );
  }
});
