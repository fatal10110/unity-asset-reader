// What the published package gives a consumer (#388): the paths `exports` allows, the files in
// the tarball, and snippets that work in a browser. Reads dist/ and wasm/, so it needs
// `npm run build:rollup` and `npm run build:wasm` first.
import { describe, it } from "node:test";
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const file = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
// The package can name itself, which goes through its `exports` like a consumer's import.
const { resolve } = createRequire(import.meta.url);

describe("package exports", () => {
  for (const name of ["texture2ddecoder.wasm", "texture2ddecoder.js"]) {
    it(`resolves wasm/${name}`, () => {
      assert.strictEqual(resolve(`texture2ddecoder-wasm/wasm/${name}`), file(`wasm/${name}`));
    });
  }

  it("keeps the main entry and nothing else", () => {
    assert.strictEqual(resolve("texture2ddecoder-wasm"), file("dist/index.cjs"));
    assert.throws(() => resolve("texture2ddecoder-wasm/dist/index.cjs"), {
      code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
    });
  });
});

// R13 pins this list. Its one exception is the two type files of #446.
it("the tarball holds the files of 1.2.6, index.d.mts and index.d.cts", () => {
  const json = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: file("."),
    encoding: "utf8",
  });
  const [pack] = JSON.parse(json) as [{ files: { path: string }[] }];
  assert.deepStrictEqual(pack.files.map((f) => f.path).sort(), [
    "LICENSE",
    "README.md",
    "dist/index.cjs",
    "dist/index.cjs.map",
    "dist/index.d.cts",
    "dist/index.d.mts",
    "dist/index.d.ts",
    "dist/index.d.ts.map",
    "dist/index.mjs",
    "dist/index.mjs.map",
    "package.json",
    "scripts/copy-wasm.js",
    "wasm/texture2ddecoder.js",
    "wasm/texture2ddecoder.wasm",
  ]);
});

describe("documented browser snippets pass wasmPath", () => {
  it("the one texture2ddecoder-copy-wasm prints", () => {
    const cwd = mkdtempSync(join(tmpdir(), "texture2ddecoder-copy-"));
    try {
      const out = execFileSync(process.execPath, [file("scripts/copy-wasm.js"), "public/wasm"], {
        cwd,
        encoding: "utf8",
      });
      assert.ok(out.includes("await initialize({ wasmPath: '/wasm' });"), out);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  for (const path of ["src/index.ts", "README.md", "BUNDLER_GUIDE.md"]) {
    it(`every locateFile example in ${path}`, () => {
      const calls = readFileSync(file(path), "utf8").match(/await initialize\(\{[^]*?\}\);/g) ?? [];
      const examples = calls.filter((call) => call.includes("locateFile"));
      assert.ok(examples.length > 0, "no locateFile example");
      for (const example of examples) assert.match(example, /\bwasmPath:/);
    });
  }
});
