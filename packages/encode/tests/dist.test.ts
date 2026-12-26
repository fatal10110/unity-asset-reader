import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { TextureFormat } from "unity-asset-reader";
import { skip } from "./pictures.js";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const dist = (file: string) => fileURLToPath(new URL(`../dist/${file}`, import.meta.url));
const require = createRequire(import.meta.url);
const pixel = { data: new Uint8Array([1, 2, 3, 4]), width: 1, height: 1 };

test("emits dist/index.mjs, dist/index.cjs and dist/index.d.ts", () => {
  for (const file of ["index.mjs", "index.cjs", "index.d.ts"]) {
    assert.ok(existsSync(dist(file)), `missing dist/${file}`);
  }
});

for (const [how, entry] of [
  ["import()", () => import(dist("index.mjs"))],
  ["require()", async () => require(dist("index.cjs"))],
] as const) {
  test(`${how} of the build encodes a plain format without the WASM`, async () => {
    const { encodeTexture } = await entry();
    assert.deepEqual(
      await encodeTexture(pixel, TextureFormat.ARGB32),
      new Uint8Array([4, 1, 2, 3]),
    );
  });

  test(`${how} of the build loads the WASM by itself in Node.js`, { skip }, async () => {
    const { encodeTexture } = await entry();
    for (const format of [TextureFormat.ETC2_RGBA8, TextureFormat.ASTC_RGB_4x4]) {
      assert.equal((await encodeTexture(pixel, format)).length, 16);
    }
  });
}

test("the published tarball holds dist, wasm, the licenses, NOTICE and README only", () => {
  const result = spawnSync("npm", ["pack", "--dry-run", "--json"], {
    cwd: packageRoot,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  assert.strictEqual(result.status, 0, result.stderr);

  const files: string[] = JSON.parse(result.stdout)[0].files.map((f: { path: string }) => f.path);
  const built = [
    "wasm/astcenc.js",
    "wasm/astcenc.wasm",
    "wasm/etcpak.js",
    "wasm/etcpak.wasm",
  ].filter((f) => existsSync(join(packageRoot, f)));
  assert.deepStrictEqual(files.filter((path) => !path.startsWith("dist/")).sort(), [
    "LICENSE",
    "LICENSE-APACHE",
    "LICENSE-BC7ENC",
    "LICENSE-ETCPAK",
    "NOTICE",
    "README.md",
    "package.json",
    ...built,
  ]);
  assert.deepStrictEqual(
    files.filter((path) => path.endsWith(".tsbuildinfo") || /(?<!\.d)\.ts$/.test(path)),
    [],
  );
});

for (const [file, submodule] of [
  ["LICENSE-ETCPAK", "etcpak"],
  ["LICENSE-APACHE", "astc-encoder"],
] as const) {
  const upstream = join(packageRoot, submodule, "LICENSE.txt");
  test(`${file} is the license of ${submodule}`, { skip: !existsSync(upstream) }, () => {
    assert.equal(readFileSync(join(packageRoot, file), "utf8"), readFileSync(upstream, "utf8"));
  });
}

const bc7enc = join(packageRoot, "etcpak/bc7enc.cpp");
test("LICENSE-BC7ENC is the license at the end of bc7enc.cpp", {
  skip: !existsSync(bc7enc),
}, () => {
  const license = readFileSync(join(packageRoot, "LICENSE-BC7ENC"), "utf8");
  assert.match(license, /^This software is available under 2 licenses/);
  assert.ok(readFileSync(bc7enc, "utf8").includes(license));
});
