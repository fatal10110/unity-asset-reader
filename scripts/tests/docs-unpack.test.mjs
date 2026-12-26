// Runs the examples in the docs that write the files of `env.files` to disk, on bundles whose inner
// file has a hostile name (#529). Runs after `npm run build`, like rollup-reader.test.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "../..");
const read = (path) => readFileSync(join(root, path), "utf8");

/** The one ```js block of a Markdown file that defines `safePath`. */
function example(path) {
  const blocks = [...read(path).matchAll(/^```js\n([\s\S]*?)^```$/gm)].map((m) => m[1]);
  const found = blocks.filter((code) => code.includes("function safePath("));
  assert.equal(found.length, 1, path);
  return found[0];
}

const EXAMPLES = {
  "QUICK_START.md": example("QUICK_START.md"),
  // The README's block goes on from an `env` that is already loaded.
  "packages/core/README.md": `import { loadPath } from "unity-asset-reader-node";
const env = loadPath(process.argv[2]);
${example("packages/core/README.md")}`,
};

const BUNDLE = "fixtures/bundles/editor/6000.3.25f1/uncompressed/main";
const INNER = "CAB-ba01e3c16ba268ec36e9543a39dc83ad";

/** The fixture with its inner file renamed to `prefix`, filled up to the same length. */
function craft(prefix) {
  const bytes = readFileSync(join(root, BUNDLE));
  const at = bytes.indexOf(INNER);
  assert.ok(at > 0 && bytes.indexOf(INNER, at + 1) === -1, "the name is there once");
  const name = prefix.padEnd(INNER.length, "x");
  assert.equal(name.length, INNER.length);
  bytes.write(name, at, "latin1");
  return { bytes, name };
}

/** Every file below `dir`, as a path relative to it with `/`. */
function filesBelow(dir, prefix = "") {
  return readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    const path = `${prefix}${entry.name}`;
    return entry.isDirectory() ? filesBelow(dir, `${path}/`) : [path];
  });
}

for (const [doc, code] of Object.entries(EXAMPLES)) {
  // No absolute path here: an example that breaks would write it outside the temporary folder.
  for (const prefix of ["../../evil", "..\\..\\evil", "C:\\evil"]) {
    test(`${doc}: writes a file named ${prefix}... inside out/`, (t) => {
      const tmp = mkdtempSync(join(tmpdir(), "docs-unpack-"));
      t.after(() => rmSync(tmp, { recursive: true, force: true }));
      // The script runs deep enough that a path that leaves out/ still ends in `tmp`.
      const cwd = join(tmp, "a/b/c");
      mkdirSync(cwd, { recursive: true });
      symlinkSync(join(root, "node_modules"), join(tmp, "node_modules"), "junction");
      const { bytes, name } = craft(prefix);
      writeFileSync(join(tmp, "bundle"), bytes);
      writeFileSync(join(tmp, "extract.mjs"), code);

      const args = [join(tmp, "extract.mjs"), join(tmp, "bundle")];
      const run = spawnSync(process.execPath, args, { cwd, encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);

      const files = filesBelow(tmp);
      const outside = files.filter((file) => !file.startsWith("a/b/c/out/"));
      assert.deepEqual(outside.sort(), ["bundle", "extract.mjs", "node_modules"]);
      const inner = files.filter((file) => file.endsWith(name.slice(-20)));
      assert.equal(inner.length, 1, `the inner file is in out/: ${files}`);
    });
  }
}

// The runs above cover the system the tests run on; Windows paths are checked by path arithmetic.
test("safePath() in the docs keeps every path in its folder, on Windows too", () => {
  const sources = Object.values(EXAMPLES).map(
    (code) => code.match(/^function safePath\([\s\S]*?^}$/m)[0],
  );
  assert.equal(sources[0], sources[1], "both docs show the same function");
  for (const [doc, code] of Object.entries(EXAMPLES)) {
    // join() keeps an absolute path below "out", resolve() would not.
    assert.match(code, /= join\("out", safePath\(path\)\);/, doc);
  }
  const safePath = new Function(`${sources[0]}\nreturn safePath;`)();

  for (const path of [
    "CAB-1234",
    "CAB-1234.resS",
    "bundles/main",
    "Resources/unity_builtin_extra",
  ]) {
    assert.equal(safePath(path), path, "a name Unity writes stays as it is");
  }
  for (const path of [
    "../../x",
    "..\\..\\x",
    "a/../../x",
    ".../x",
    ".\0./x",
    "/etc/x",
    "\\x",
    "C:\\x",
    "C:/x",
    "C:x",
    "C:..\\x",
    "//srv/share/x",
    "\\\\srv\\share\\x",
    "\\\\?\\C:\\x",
    "x:stream",
  ]) {
    const safe = safePath(path);
    assert.doesNotMatch(safe, /\.\.|[\\:*?"<>|\0]/, path);
    for (const { join, relative, resolve, isAbsolute, sep } of [win32, posix]) {
      const inside = relative(resolve("out"), resolve(join("out", safe)));
      assert.ok(!isAbsolute(inside) && inside.split(sep)[0] !== "..", `${path} -> ${inside}`);
    }
  }
  // Windows opens the device, whatever the folder and the extension.
  for (const [path, expected] of [
    ["CON", "_CON"],
    ["a/nul.txt", "a/_nul.txt"],
    ["COM1/x", "_COM1/x"],
    ["lpt¹ .x", "_lpt¹ .x"],
    ["conout$", "_conout$"],
    ["console", "console"],
    ["falcon", "falcon"],
  ]) {
    assert.equal(safePath(path), expected);
  }
});
