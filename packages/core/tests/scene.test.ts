// The scene hierarchy helper (#403): the roots, the tree order, the components, and the errors
// of a damaged hierarchy.
import assert from "node:assert/strict";
import { test } from "node:test";

import { golden, loadFixture } from "../../../fixtures/helpers.js";
import {
  classIdName,
  ClassID,
  CorruptError,
  load,
  sceneRoots,
  walk,
  type Env,
  type GameObject,
  type ObjectReader,
  type PPtr,
  type Transform,
} from "../src/index.js";

// Prefabs `scene` and `humanoid` (fixtures/BUILDING.md section 24), and a UI one (section 26).
const SCENE = "editor/2019.4.41f2/scene/lz4/scene";
const UI = "editor/2019.4.41f2/ui-animation/lz4/ui-animation";

const nameOf = (go: ObjectReader): string => go.read<GameObject>().m_Name;
const ptr = (obj: ObjectReader): PPtr => ({ m_FileID: 0, m_PathID: obj.pathId });
const NOWHERE: PPtr = { m_FileID: 0, m_PathID: 12345n };

function rootNamed(env: Env, name: string): ObjectReader {
  const root = sceneRoots(env).find((go) => nameOf(go) === name);
  assert.ok(root, `no root ${name}`);
  return root;
}

/** The node of the GameObject `name` in the `scene` prefab. */
function nodeNamed(env: Env, name: string) {
  const node = [...walk(env, rootNamed(env, "scene"))].find((n) => nameOf(n.gameObject) === name);
  assert.ok(node, `no GameObject ${name}`);
  return node;
}

/** Make `obj.read()` return its data with `change` applied. */
function patch<T>(obj: ObjectReader, change: Partial<T>): void {
  const patched = { ...obj.read(), ...change };
  Object.defineProperty(obj, "read", { value: () => patched, configurable: true });
}

/** `fn` throws a `CorruptError` whose message has `part` in it. */
function throwsCorrupt(fn: () => unknown, part: string): void {
  assert.throws(fn, (e: unknown) => e instanceof CorruptError && e.message.includes(part));
}

type Dumped = { m_PathID: string };
type DumpedFields = {
  m_Component: { component: Dumped }[];
  m_GameObject: Dumped;
  m_Children: Dumped[];
  m_Father: Dumped;
};

for (const fixture of [SCENE, UI]) {
  test(`${fixture}: the roots, tree order and components of UnityPy's dump`, () => {
    const env = load(loadFixture(fixture));
    const [file] = Object.values(golden(fixture).serialized ?? {});
    assert.ok(file);
    const dump = (id: string) => file.typetrees[id]!.value as unknown as DumpedFields;
    const listed = (go: string) => dump(go).m_Component.map((c) => c.component.m_PathID);
    /** The GameObject `go` with its father, then its children's hierarchies. */
    const expected = (go: string, father?: string): unknown[] => {
      const transform = listed(go).find((id) => dump(id).m_Children)!;
      const children = dump(transform).m_Children.map((c) => dump(c.m_PathID).m_GameObject);
      return [
        { go, father, transform, components: listed(go) },
        ...children.flatMap((child) => expected(child.m_PathID, go)),
      ];
    };

    const roots = sceneRoots(env);
    const dumpedRoots = env.objects
      .filter((o) => o.type === ClassID.Transform || o.type === ClassID.RectTransform)
      .map((o) => dump(String(o.pathId)))
      .filter((t) => t.m_Father.m_PathID === "0")
      .map((t) => t.m_GameObject.m_PathID);
    assert.ok(dumpedRoots.length > 0);
    assert.deepEqual(
      roots.map((go) => String(go.pathId)),
      dumpedRoots,
    );
    for (const root of roots) {
      const walked = [...walk(env, root)].map((n) => ({
        go: String(n.gameObject.pathId),
        father: n.parent && String(n.parent.gameObject.pathId),
        transform: String(n.transform.pathId),
        components: n.components.map((c) => String(c.pathId)),
      }));
      assert.deepEqual(walked, expected(String(root.pathId)));
    }
  });
}

test("walk goes depth first, a parent before its children, from any GameObject", () => {
  const env = load(loadFixture(SCENE));
  const names = (root: ObjectReader) => [...walk(env, root)].map((n) => nameOf(n.gameObject));
  const armature = ["Armature", "Hips", "Spine", "Chest", "Neck", "Head"];
  const root = rootNamed(env, "scene");
  assert.deepEqual(names(root), ["scene", ...armature, "Skin", "Prop", "Hidden"]);
  assert.deepEqual(names(nodeNamed(env, "Armature").gameObject), armature);
  assert.deepEqual(
    nodeNamed(env, "Prop").components.map((c) => classIdName(c.type)),
    ["Transform", "MeshFilter", "MeshRenderer"],
  );
});

test("walk reads through options.read, each object once", () => {
  const env = load(loadFixture(SCENE));
  const root = rootNamed(env, "scene");
  const reads: ObjectReader[] = [];
  const read = (obj: ObjectReader) => {
    reads.push(obj);
    return obj.read();
  };
  assert.equal([...walk(env, root, { read })].length, 10);
  assert.equal(reads.length, 20);
  assert.equal(new Set(reads).size, 20);
});

test("a cycle in m_Children, or a child listed twice, is a CorruptError from walk", () => {
  const env = load(loadFixture(SCENE));
  const root = rootNamed(env, "scene");
  const [hips, chest, prop] = ["Hips", "Chest", "Prop"].map((n) => nodeNamed(env, n).transform);
  patch<Transform>(chest!, { m_Children: [ptr(hips!)] });
  const walked: string[] = [];
  throwsCorrupt(() => {
    for (const { gameObject } of walk(env, root)) walked.push(nameOf(gameObject));
  }, `Transform ${chest!.pathId} in ${chest!.fileName}: its child ${hips!.pathId} is in the hierarchy`);
  assert.deepEqual(walked, ["scene", "Armature", "Hips", "Spine", "Chest"]);

  patch<Transform>(chest!, { m_Children: [] });
  const [hidden] = prop!.read<Transform>().m_Children;
  patch<Transform>(prop!, { m_Children: [hidden!, hidden!] });
  throwsCorrupt(() => [...walk(env, root)], "a child listed twice");
});

test("a cycle in m_Father, which no root leads to, is a CorruptError from sceneRoots", () => {
  const env = load(loadFixture(SCENE));
  const root = nodeNamed(env, "scene").transform;
  const chest = nodeNamed(env, "Chest").transform;
  patch<Transform>(root, { m_Father: ptr(chest) });
  throwsCorrupt(() => sceneRoots(env), "is below it already (a cycle)");
  patch<Transform>(root, { m_Father: ptr(root) });
  throwsCorrupt(() => sceneRoots(env), `its m_Father ${root.pathId} is below it`);
});

test("a hierarchy may be 1024 levels deep, one more is a CorruptError", () => {
  /** A chain of `levels` Transforms below a root, holding only what the walk reads. */
  const chain = (levels: number): { env: Env; root: ObjectReader } => {
    const at = (m_PathID: number): PPtr => ({ m_FileID: 0, m_PathID: BigInt(m_PathID) });
    const objects: ObjectReader[] = [];
    const add = (type: number, data: unknown) =>
      objects.push({
        pathId: BigInt(objects.length + 1),
        type,
        fileName: "chain",
        read: () => data,
      } as ObjectReader);
    for (let i = 0; i <= levels; i++) {
      add(ClassID.GameObject, { m_Component: [{ component: at(2 * i + 2) }] });
      const m_Children = i < levels ? [at(2 * i + 4)] : [];
      add(ClassID.Transform, { m_GameObject: at(2 * i + 1), m_Children });
    }
    const resolve = (p: PPtr) => ({ status: "found", object: objects[Number(p.m_PathID) - 1] });
    return { env: { resolve } as unknown as Env, root: objects[0]! };
  };
  const deepest = chain(1024);
  assert.equal([...walk(deepest.env, deepest.root)].length, 1025);
  const over = chain(1025);
  throwsCorrupt(() => [...walk(over.env, over.root)], "over 1024 levels deep");
});

test("pointers that lead nowhere: a father makes a root, a child or component is left out", () => {
  const env = load(loadFixture(SCENE));
  const root = rootNamed(env, "scene");
  const prop = nodeNamed(env, "Prop");
  const { m_Component } = prop.gameObject.read<GameObject>();
  patch<GameObject>(prop.gameObject, { m_Component: [...m_Component, { component: NOWHERE }] });
  patch<Transform>(prop.transform, { m_Father: NOWHERE, m_Children: [NOWHERE] });
  assert.ok(sceneRoots(env).includes(prop.gameObject));
  assert.equal([...walk(env, root)].length, 9);
  assert.equal(nodeNamed(env, "Prop").components.length, 3);
});

test("a Transform whose GameObject is not loaded: a father makes a root, a child is left out", () => {
  const env = load(loadFixture(SCENE));
  const root = rootNamed(env, "scene");
  const spine = nodeNamed(env, "Spine");
  const chest = nodeNamed(env, "Chest");
  assert.ok(!sceneRoots(env).includes(chest.gameObject));
  patch<Transform>(spine.transform, { m_GameObject: NOWHERE });
  assert.ok(sceneRoots(env).includes(chest.gameObject));
  assert.deepEqual(
    [...walk(env, root)].map((n) => nameOf(n.gameObject)),
    ["scene", "Armature", "Hips", "Skin", "Prop", "Hidden"],
  );
});

test("of two Transforms in m_Component the last one counts, as in AssetStudio", () => {
  const env = load(loadFixture(SCENE));
  const { gameObject } = nodeNamed(env, "Prop");
  const chest = nodeNamed(env, "Chest").transform;
  const { m_Component } = gameObject.read<GameObject>();
  patch<GameObject>(gameObject, { m_Component: [...m_Component, { component: ptr(chest) }] });
  const walked = [...walk(env, gameObject)];
  assert.equal(walked[0]!.transform, chest);
  assert.deepEqual(
    walked.map((n) => nameOf(n.gameObject)),
    ["Prop", "Neck", "Head"],
  );
});

test("walk refuses a root that is no GameObject, and a GameObject without a Transform", () => {
  const env = load(loadFixture(SCENE));
  const { gameObject, transform } = nodeNamed(env, "Prop");
  assert.throws(() => [...walk(env, transform)], TypeError);
  patch<GameObject>(gameObject, { m_Component: [] });
  assert.throws(() => [...walk(env, gameObject)], /GameObject -?\d+ has no Transform/);
});
