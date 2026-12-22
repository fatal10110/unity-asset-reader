// extract --scene (#401) on the fixtures with GameObjects of fixtures/BUILDING.md: the
// files against sceneToGltf() and the Khronos validator, and which clips each holds
// against what the section of its fixture says the Animator or Animation plays.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import * as gltfValidator from "gltf-validator";
import type { Env, GameObject, ObjectReader, Transform } from "unity-asset-reader";
import { sceneToGltf } from "unity-asset-reader-animation";
import { loadPath } from "unity-asset-reader-node";

import { cli, EDITOR, fixture, tempDir, written, type Run } from "./helpers.js";

function extract(input: string, ...args: string[]): { run: Run; files: Map<string, Uint8Array> } {
  const out = join(tempDir(), "out");
  const run = cli("extract", input, "-o", out, ...args);
  return { run, files: written(out) };
}

interface Gltf {
  nodes: { name: string }[];
  scenes: { nodes: number[] }[];
  meshes?: unknown[];
  animations?: { name: string }[];
}
function json(glb: Uint8Array): Gltf {
  const length = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))) as Gltf;
}
const clipNames = (glb: Uint8Array): string[] =>
  (json(glb).animations ?? []).map((animation) => animation.name).sort();

async function assertValid(glb: Uint8Array, what: string): Promise<void> {
  const report = await gltfValidator.validateBytes(glb);
  assert.deepEqual(
    report.issues.messages.filter((message) => message.severity === 0),
    [],
    what,
  );
}

/** The clips each file must hold: those of the controller or Animation, by fixture bundle. */
const CONTROLLER = ["idle", "jump", "left", "right", "run", "walk", "wave"];
const CLIPS: Record<string, Record<string, string[]>> = {
  "scene/lz4": { scene: ["move", "smile"], humanoid: ["muscle"] },
  "scene/lz4-notypetree": { scene: ["move", "smile"], humanoid: ["muscle"] },
  // Its second clip, "unlisted", is not in the Animation's list.
  "legacy-animation/lz4": { legacy: ["walk"] },
  "ui-animation/lz4": { ui: ["ui"] },
  // `generic` has the override controller: the clips of the controller below it, and its own.
  "animator/lz4": { humanoid: CONTROLLER, generic: [...CONTROLLER, "override"].sort() },
};

for (const editor of ["2020.3.30f1", "6000.6.4f1"]) {
  test(`extract --scene writes ${editor} roots with their clips as valid .glb files`, async () => {
    for (const [bundle, expected] of Object.entries(CLIPS)) {
      const { run, files } = extract(fixture(`editor/${editor}/${bundle}`), "--scene");
      assert.equal(run.status, 0, run.stderr);
      const names = Object.keys(expected);
      assert.deepEqual([...files.keys()].sort(), names.map((n) => `Scene/${n}.glb`).sort());
      for (const name of names) {
        const glb = files.get(`Scene/${name}.glb`)!;
        assert.deepEqual(clipNames(glb), expected[name], `${bundle} ${name}`);
        await assertValid(glb, `${bundle} ${name}`);
      }
    }
  });
}

test("extract --scene skips a root with no mesh and no animation to write", () => {
  // Its Animators have no controller, so its clips belong to neither.
  const { run, files } = extract(fixture(`${EDITOR}/humanoid2/lz4`), "--scene");
  assert.equal(run.status, 0, run.stderr);
  assert.equal(files.size, 0);
  assert.match(
    run.stderr,
    /^skipped: scene "humanoid2" \(.*\): no mesh and no animation to write$/m,
  );
  assert.match(run.stderr, /extract: 0 written, 2 skipped, 0 unsupported, 0 failed/);
});

test("--scene writes only what --type names besides, and the default stays as it was", () => {
  const input = fixture(`${EDITOR}/scene/lz4`);
  const folders = (...args: string[]) =>
    [...new Set([...extract(input, ...args).files.keys()].map((f) => f.split("/")[0]))].sort();
  assert.deepEqual(folders(), ["Mesh"]);
  assert.deepEqual(folders("--scene"), ["Scene"]);
  assert.deepEqual(folders("--scene", "--type", "Mesh"), ["Mesh", "Scene"]);
  assert.match(cli("ls", input, "--scene").stderr, /ls does not take --scene/);
});

/** The scene bundle's serialized file, to patch and load as a loose file. */
function sceneFile() {
  const env = loadPath(fixture(`${EDITOR}/scene/lz4`));
  const file = env.files.find(({ path }) => env.objects[0]!.fileName === path)!;
  const data = Buffer.from(file.data);
  const transform = (name: string): ObjectReader => {
    const go = named(env, name).read<GameObject>();
    return env.objects.find((o) => o.pathId === go.m_Component[0]!.component.m_PathID)!;
  };
  /** Set a Transform's m_Father, its last field. */
  const setFather = (child: ObjectReader, father: bigint): void => {
    data.writeBigInt64LE(father, child.byteStart + child.byteSize - 8);
  };
  const save = (): string => {
    const path = join(tempDir(), file.path);
    writeFileSync(path, data);
    return path;
  };
  return { env, data, transform, setFather, save };
}
const named = (env: Env, name: string): ObjectReader =>
  env.objects.find((o) => o.type === 1 && o.read<GameObject>().m_Name === name)!;

test("a GameObject below the root that plays clips of its own gets its own file", async () => {
  // No fixture nests an Animator: put `humanoid` where `Hidden` is, below `scene`.
  const { env, data, transform, setFather, save } = sceneFile();
  const [hidden, humanoid] = [transform("Hidden"), transform("humanoid")];
  const above = hidden.read<Transform>().m_Father.m_PathID;
  const { byteStart, byteSize } = env.objects.find((o) => o.pathId === above)!;
  const from = Buffer.alloc(8);
  from.writeBigInt64LE(hidden.pathId);
  const at = data.indexOf(from, byteStart);
  assert.ok(at > 0 && at < byteStart + byteSize - 8, "a child of its parent");
  data.writeBigInt64LE(humanoid.pathId, at);
  setFather(humanoid, above);
  setFather(hidden, 0n);

  const input = save();
  const { run, files } = extract(input, "--scene");
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual([...files.keys()].sort(), ["Scene/humanoid.glb", "Scene/scene.glb"]);
  assert.match(run.stderr, /^skipped: scene "Hidden"/m);

  assert.deepEqual(clipNames(files.get("Scene/scene.glb")!), ["move", "smile"]);
  assert.ok(json(files.get("Scene/scene.glb")!).nodes.some((node) => node.name === "humanoid"));
  const nested = files.get("Scene/humanoid.glb")!;
  assert.deepEqual(clipNames(nested), ["muscle"]);
  const saved = loadPath(input);
  const clips = saved.objects.filter((o) => o.type === 74);
  assert.deepEqual(nested, sceneToGltf(saved, named(saved, "humanoid"), { clips }));
  await assertValid(nested, "nested");
});

test("a damaged hierarchy fails the scenes, and the other assets are still written", () => {
  const { transform, setFather, save } = sceneFile();
  setFather(transform("scene"), transform("Hidden").pathId);
  const { run, files } = extract(save(), "--scene", "--type", "Mesh");
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^failed: scenes: .*\(a cycle\)$/m);
  assert.match(run.stderr, /, 1 failed \(/);
  assert.ok(files.size > 0);
  for (const file of files.keys()) assert.match(file, /^Mesh\//);
});
