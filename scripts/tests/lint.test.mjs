// The linter and the format check (#398): what biome.json holds a source file to, what it leaves
// out, and that CI runs it for every path it covers.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const bin = fileURLToPath(new URL("../../node_modules/@biomejs/biome/bin/biome", import.meta.url));
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

/** Runs `biome check <args>` in `cwd`. */
const biome = (cwd, ...args) =>
  spawnSync(process.execPath, [bin, "check", ...args], { cwd, encoding: "utf8" });

test("the check passes formatted code and fails on format and on lint", (t) => {
  // A directory of its own, with our config. It is no git repository, so without the ignore file.
  const dir = mkdtempSync(join(tmpdir(), "uar-lint-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const config = { ...JSON.parse(read("biome.json")), $schema: undefined, vcs: undefined };
  writeFileSync(join(dir, "biome.json"), JSON.stringify(config));
  /** What the check says about `text` as a source file: undefined when it passes. */
  const problem = (text) => {
    writeFileSync(join(dir, "sample.ts"), text);
    const { status, stderr } = biome(dir, "sample.ts");
    return status === 0 ? undefined : stderr;
  };

  const sum = `${"1111 + ".repeat(10)}1`;
  assert.equal(problem(`export const wide = ${sum};\n`), undefined, "92 characters");
  const format = /^sample\.ts format /m;
  assert.match(problem(`export const more_than_100 = ${sum};\n`), format);
  assert.match(problem("export const a = 'x';\n"), format);
  assert.match(problem('export const a = "x"\n'), format);
  assert.match(problem("export function f() {\n\treturn 1;\n}\n"), format);
  assert.match(problem("export const a: any = 1;\n"), /lint\/suspicious\/noExplicitAny/);
  assert.match(problem('import { a } from "./a.js";\n'), /lint\/correctness\/noUnusedImports/);
});

test("generated files, fixtures and examples are left out, sources are not", () => {
  const checked = (path) => !/No files were processed/.test(biome(root, path).stderr);
  for (const path of [
    "packages/shader/src/grammar.ts",
    "fixtures/helpers.ts",
    "examples/serve.mjs",
    "packages/decoder/examples",
  ]) {
    assert.ok(!checked(path), path);
  }
  // fields.ts is the largest source file: a size limit must not skip it.
  for (const path of ["packages/core/src/classes/fields.ts", "docs/demo/app.js"]) {
    assert.ok(checked(path), path);
  }
});

test("Biome is pinned, and CI runs the check for every path it covers", () => {
  const { devDependencies, scripts } = JSON.parse(read("package.json"));
  assert.match(devDependencies["@biomejs/biome"], /^\d+\.\d+\.\d+$/);
  assert.equal(scripts["check:lint"], "biome check");
  assert.match(scripts.verify, /^npm run check:lint && /);

  // `reader` runs verify; `decoder` runs the check itself, for the paths `reader` skips.
  const ci = read(".github/workflows/ci.yml");
  const decoder = ci.slice(ci.indexOf("\n  decoder:\n"));
  assert.match(decoder, /\n {6}- run: npm run check:lint\n/);
  const [reader, other] = [...ci.matchAll(/grep -qE '(.+)'; then/g)].map((m) => new RegExp(m[1]));
  for (const path of ["biome.json", "rollup.reader.mjs", "scripts/a.mjs", "packages/core/a.ts"]) {
    assert.match(path, reader);
  }
  for (const path of ["docs/demo/app.js", "packages/decoder/src/index.ts"]) {
    assert.match(path, other);
  }
});
