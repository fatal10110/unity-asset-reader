// A hierarchy below the exported root that lists one of the root's ancestors (#403).
import assert from "node:assert/strict";
import { test } from "node:test";
import { CorruptError, load, walk, type GameObject, type Transform } from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { sceneToGltf } from "../src/index.js";
import { CLASS } from "../src/tos.js";

test("a child that is an ancestor of the root is a CorruptError from sceneToGltf", () => {
  const env = load(loadFixture("editor/2019.4.41f2/scene/lz4/scene"));
  const nameOf = (go: { read<T>(): T }) => go.read<GameObject>().m_Name;
  const scene = env.objects.find((o) => o.type === CLASS.GameObject && nameOf(o) === "scene")!;
  const nodes = new Map([...walk(env, scene)].map((n) => [nameOf(n.gameObject), n]));
  const setChildren = (name: string, children: string[]) => {
    const { transform } = nodes.get(name)!;
    const m_Children = children.map((child) => ({
      m_FileID: 0,
      m_PathID: nodes.get(child)!.transform.pathId,
    }));
    const data = { ...transform.read<Transform>(), m_Children };
    Object.defineProperty(transform, "read", { value: () => data });
  };
  // Hips' father Armature lists no child, so only the ancestors above the root tell.
  setChildren("Armature", []);
  setChildren("Chest", ["Armature"]);
  const armature = nodes.get("Armature")!.transform.pathId;
  assert.throws(
    () => sceneToGltf(env, nodes.get("Hips")!.gameObject),
    (e: unknown) =>
      e instanceof CorruptError && e.message.includes(`its child ${armature} is in the hierarchy`),
  );
});
