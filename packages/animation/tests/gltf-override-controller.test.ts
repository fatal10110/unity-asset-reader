// sceneToGltf() of clips played through an AnimatorOverrideController (#472). No fixture
// has one on an Animator, so the #305 scene bundles are patched in memory: the Animator's
// controller resolves to an object of class 221. What the plain controller gives is the
// expected output; gltf.test.ts checks that against AssetStudio.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  load,
  type AnimationClip,
  type Animator,
  type Avatar,
  type Env,
  type GameObject,
  type ObjectReader,
} from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { clipCurves, sceneToGltf } from "../src/index.js";

const EDITORS = ["2019.4.41f2", "2020.3.30f1", "2022.3.62f3", "6000.3.26f1", "6000.6.4f1"];
const FIXTURES = EDITORS.flatMap((editor) =>
  ["lz4", "lz4-notypetree"].map((variant) => `editor/${editor}/scene/${variant}/scene`),
);
const ANIMATOR_OVERRIDE_CONTROLLER = 221;

/** The Animator on the GameObject `scene`. */
function animatorOf(env: Env): ObjectReader {
  const animator = env.objects.find((o) => {
    if (o.type !== 95) return false;
    const go = env.resolve(o.read<Animator>().m_GameObject, o);
    return go.status === "found" && go.object.read<GameObject>().m_Name === "scene";
  });
  if (!animator) throw new Error("no Animator on the GameObject scene");
  return animator;
}

/** Make every Animator's controller resolve to an AnimatorOverrideController. */
function overrideControllers(env: Env): void {
  const resolve = env.resolve.bind(env);
  let overridden = 0;
  const patched: Env["resolve"] = (pptr, from) => {
    const found = resolve(pptr, from);
    if (found.status !== "found" || found.object.type !== 91) return found;
    overridden++;
    const object = Object.create(found.object, { type: { value: ANIMATOR_OVERRIDE_CONTROLLER } });
    return { ...found, object };
  };
  Object.defineProperty(env, "resolve", { value: patched });
  env.resolve(animatorOf(env).read<Animator>().m_Controller, animatorOf(env));
  assert.equal(overridden, 1, "the scene's Animator has a controller to override");
}

/** Leave the Avatars out of the loaded objects. */
function dropAvatars(env: Env): void {
  const objects = env.objects.filter((o) => o.type !== 90);
  assert.ok(objects.length < env.objects.length);
  Object.defineProperty(env, "objects", { value: objects });
}

const clipsOf = (env: Env) => env.objects.filter((o) => o.type === 74);

const exportScene = (env: Env): Uint8Array =>
  sceneToGltf(env, animatorOf(env), { clips: clipsOf(env) });

/** Each animation's channels as `<node>.<path>`. */
function channels(glb: Uint8Array): Record<string, string[]> {
  const length = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))) as {
    nodes: { name: string }[];
    animations?: { name: string; channels: { target: { node: number; path: string } }[] }[];
  };
  return Object.fromEntries(
    (json.animations ?? []).map((a) => [
      a.name,
      a.channels.map(({ target }) => `${json.nodes[target.node]!.name}.${target.path}`),
    ]),
  );
}

for (const fixture of FIXTURES) {
  test(`${fixture}: an override controller writes what the plain controller does, with and without Avatars`, () => {
    const plain = exportScene(load(loadFixture(fixture)));
    const expected = channels(plain);
    assert.equal(expected.move?.length, 3);
    assert.equal(expected.smile?.length, 1);
    assert.match(expected.smile[0]!, /\.weights$/);

    for (const avatars of [true, false]) {
      const env = load(loadFixture(fixture));
      overrideControllers(env);
      if (!avatars) dropAvatars(env);
      const glb = exportScene(env);
      assert.deepEqual(channels(glb), expected, `Avatars loaded: ${avatars}`);
      assert.ok(Buffer.from(glb).equals(Buffer.from(plain)), `Avatars loaded: ${avatars}`);
    }
  });
}

test("the root's hierarchy wins over an Avatar that names the same hash otherwise", () => {
  const fixture = FIXTURES[0]!;
  const env = load(loadFixture(fixture));
  for (const avatar of env.objects.filter((o) => o.type === 90)) {
    const data = avatar.read<Avatar>();
    const renamed = {
      ...data,
      m_TOS: data.m_TOS.map(([hash, path]): [number, string] => [hash, path && `other/${path}`]),
    };
    Object.defineProperty(avatar, "read", { value: () => renamed });
  }
  overrideControllers(env);
  const move = clipsOf(env).find((c) => c.read<AnimationClip>().m_Name === "move")!;
  assert.ok(clipCurves(env, move).position.some((c) => c.path.startsWith("other/")));
  assert.deepEqual(channels(exportScene(env)), channels(exportScene(load(loadFixture(fixture)))));
});

test("clipCurves() has no exported root: an override controller's clip keeps its hashes", () => {
  const env = load(loadFixture(FIXTURES[0]!));
  overrideControllers(env);
  dropAvatars(env);
  const smile = clipsOf(env).find((c) => c.read<AnimationClip>().m_Name === "smile")!;
  const [curve] = clipCurves(env, smile).float;
  assert.match(curve!.path, /^path_\d+$/);
  assert.match(curve!.attribute, /^blendShape\.\d+$/);
});
