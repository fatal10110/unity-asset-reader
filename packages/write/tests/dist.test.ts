import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const dist = (file: string) => fileURLToPath(new URL(`../dist/${file}`, import.meta.url));
const require = createRequire(import.meta.url);

test("emits dist/index.mjs, dist/index.cjs and dist/index.d.ts", () => {
  for (const file of ["index.mjs", "index.cjs", "index.d.ts"]) {
    assert.ok(existsSync(dist(file)), `missing dist/${file}`);
  }
});

test("the ESM entry point exports the writers via import()", async () => {
  const { edit, writeBundle, writeSerializedFile, writeTypeTree } = await import(dist("index.mjs"));
  assert.equal(typeof edit, "function");
  assert.equal(typeof writeBundle, "function");
  assert.equal(typeof writeSerializedFile, "function");
  assert.equal(typeof writeTypeTree, "function");
});

test("the CJS entry point exports the writers via require()", () => {
  const { edit, writeBundle, writeSerializedFile, writeTypeTree } = require(dist("index.cjs"));
  assert.equal(typeof edit, "function");
  assert.equal(typeof writeBundle, "function");
  assert.equal(typeof writeSerializedFile, "function");
  assert.equal(typeof writeTypeTree, "function");
});

test("the published tarball holds dist, LICENSE, NOTICE and README only", () => {
  const result = spawnSync("npm", ["pack", "--dry-run", "--json"], {
    cwd: packageRoot,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  assert.strictEqual(result.status, 0, result.stderr);

  const files: string[] = JSON.parse(result.stdout)[0].files.map((f: { path: string }) => f.path);
  assert.deepStrictEqual(files.filter((path) => !path.startsWith("dist/")).sort(), [
    "LICENSE",
    "NOTICE",
    "README.md",
    "package.json",
  ]);
  assert.deepStrictEqual(
    files.filter((path) => path.endsWith(".tsbuildinfo") || /(?<!\.d)\.ts$/.test(path)),
    [],
  );
});
