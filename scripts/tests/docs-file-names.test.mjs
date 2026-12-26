// Runs the examples in the docs that write a file named after an asset, on a stubbed library whose
// assets have a hostile name (#536). The examples with `safePath` write the paths of `env.files`:
// docs-unpack.test.mjs runs those.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "../..");

const docs = execFileSync("git", ["ls-files", "*.md"], { cwd: root, encoding: "utf8" })
  .trim()
  .split("\n");

/** Every js or ts block of the docs that writes a file whose name is not a fixed string. */
const EXAMPLES = docs.flatMap((doc) =>
  [...readFileSync(join(root, doc), "utf8").matchAll(/^```[jt]s\n([\s\S]*?)^```$/gm)]
    .map((match) => match[1])
    .filter((code) => /writeFile(Sync)?\((?!"[^"]*",)/.test(code))
    .filter((code) => !code.includes("function safePath("))
    .map((code) => ({ doc, code })),
);

/** What the examples import or take as given, with `name` for every name of the game's file. */
function stubs(name, written) {
  const bytes = new Uint8Array(1);
  const pixels = { rgba: bytes, width: 1, height: 1 };
  const asset = {
    name,
    pathId: 1n,
    data: { bytes, audioData: bytes },
    reader: { read: () => ({}) },
  };
  const env = { assets: () => [asset] };
  return {
    console: { log() {} },
    mkdirSync() {},
    readFileSync: () => bytes,
    writeFileSync: (file) => written.push(file),
    load: () => env,
    loadPath: () => env,
    basename,
    images: async function* () {
      yield { kind: "Texture2D", name, pathId: 1n, ...pixels };
    },
    decodeImage: async () => pixels,
    encodePng: () => bytes,
    diff: () => [{ change: "modified", type: "Texture2D", name, path: name }],
    diffTexture: async () => ({ sizeChanged: false, changedShare: 0, image: {} }),
    meshToObj: () => "",
    meshToGltf: () => bytes,
    fsb5ToWav: () => bytes,
    shaderToText: () => "",
    spineSkeletons: () => [
      {
        name,
        skeleton: asset,
        atlases: [{ atlas: asset, namedPages: [{ name, texture: asset }] }],
      },
    ],
    bundleBytes: bytes,
    oldEnv: env,
    newEnv: env,
    asset,
    clip: asset,
  };
}

/** Runs an example and returns the files it writes. */
async function run(code, name) {
  const written = [];
  const given = stubs(name, written);
  const body = code.replace(/^import .*$/gm, "");
  const AsyncFunction = (async () => {}).constructor;
  // In a block of its own, so that the example can declare a name that is also given.
  await new AsyncFunction(...Object.keys(given), `{${body}}`)(...Object.values(given));
  return written;
}

test("the examples that name a file after an asset are found", () => {
  assert.deepEqual(
    EXAMPLES.map(({ doc }) => doc),
    [
      "README.md",
      "packages/audio/README.md",
      "packages/mesh/README.md",
      "packages/shader/README.md",
      "packages/spine/README.md",
      "packages/texture/README.md",
      "packages/texture/README.md",
    ],
  );
});

for (const [i, { doc, code }] of EXAMPLES.entries()) {
  test(`${doc}: example ${i + 1} makes the asset's name a safe file name`, async () => {
    for (const name of ["../../evil", "..\\..\\evil", "C:\\evil", "C:evil", "/evil", 'a*?"<>|b']) {
      const files = await run(code, name);
      assert.ok(files.length > 0, "the example writes a file");
      for (const file of files) {
        // The root README writes into the folder out/, which it creates.
        assert.doesNotMatch(file.replace(/^out\//, ""), /[\\/:*?"<>|]/, name);
      }
    }
    for (const file of await run(code, "hero.atlas")) assert.match(file, /hero\.atlas/);
  });
}
