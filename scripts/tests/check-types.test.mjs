// The declarations `import` and `require()` consumers get (#393). `npm run check:types` runs the
// checker on every packed package; these rows cover what it does not look at: the files behind
// each entry point. Runs after `npm run build`, like rollup-reader.test.mjs.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { after, test } from "node:test";
import ts from "typescript";
import { PACKAGE_DIRS } from "../check-release.mjs";
import { checkTypes } from "../check-types.mjs";

const repo = resolve(import.meta.dirname, "../..");
const tmp = mkdtempSync(join(tmpdir(), "check-types-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const LIBRARIES = PACKAGE_DIRS.filter((dir) => dir !== "cli");
const NAMES = LIBRARIES.map(
  (dir) => JSON.parse(readFileSync(join(repo, "packages", dir, "package.json"), "utf8")).name,
);

/**
 * Type-check a consumer of every library under node16 resolution, declaration files included.
 *
 * @param {"mts" | "cts"} ext the consumer's module kind
 * @returns {{ errors: string[], files: string[] }} the diagnostics, and the packages' own
 *   declaration files the program loaded, relative to `packages/`
 */
function consume(ext) {
  const consumer = join(repo, `consumer.${ext}`);
  const options = {
    module: ts.ModuleKind.Node16,
    moduleResolution: ts.ModuleResolutionKind.Node16,
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    types: ["node"],
    strict: true,
    esModuleInterop: false,
    allowSyntheticDefaultImports: false,
    noEmit: true,
  };
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile, getSourceFile } = host;
  // The decoder has a default export, which `export *` in a declaration file would lose (#446).
  // `esModuleInterop` is off, or TypeScript makes one up for a CommonJS module without it.
  const text =
    NAMES.map((name, i) => `export * as lib${i} from "${name}";\n`).join("") +
    'import decoder from "texture2ddecoder-wasm";\nexport const decode = decoder.decode_bc1;\n';
  host.fileExists = (file) => file === consumer || fileExists(file);
  host.readFile = (file) => (file === consumer ? text : readFile(file));
  host.getSourceFile = (file, target, ...rest) =>
    file === consumer
      ? ts.createSourceFile(file, text, target)
      : getSourceFile(file, target, ...rest);
  const program = ts.createProgram([consumer], options, host);
  return {
    errors: ts
      .getPreEmitDiagnostics(program)
      .map((d) => `${d.file?.fileName}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`),
    files: program
      .getSourceFiles()
      .map((file) => relative(join(repo, "packages"), file.fileName).replaceAll("\\", "/"))
      .filter((file) => LIBRARIES.some((dir) => file.startsWith(`${dir}/dist/`))),
  };
}

test("an ESM consumer loads .d.mts files only", () => {
  const { errors, files } = consume("mts");
  assert.deepEqual(errors, []);
  for (const dir of LIBRARIES) assert.ok(files.includes(`${dir}/dist/index.d.mts`), dir);
  assert.deepEqual(
    files.filter((file) => !file.endsWith(".d.mts")),
    [],
  );
});

test("a CommonJS consumer loads no .d.mts file", () => {
  const { errors, files } = consume("cts");
  assert.deepEqual(errors, []);
  for (const dir of LIBRARIES) assert.ok(files.includes(`${dir}/dist/index.d.cts`), dir);
  assert.deepEqual(
    files.filter((file) => file.endsWith(".d.mts")),
    [],
  );
});

test("the checker refuses one index.d.ts for both import and require", () => {
  mkdirSync(join(tmp, "dist"));
  writeFileSync(join(tmp, "dist/index.mjs"), "export const a = 1;\n");
  writeFileSync(join(tmp, "dist/index.cjs"), "exports.a = 1;\n");
  writeFileSync(join(tmp, "dist/index.d.ts"), "export declare const a: number;\n");
  const entry = {
    types: "./dist/index.d.ts",
    import: "./dist/index.mjs",
    require: "./dist/index.cjs",
  };
  const pkg = { name: "masquerading", version: "1.0.0", exports: { ".": entry } };
  writeFileSync(join(tmp, "package.json"), JSON.stringify(pkg));
  const { ok, output } = checkTypes(tmp);
  assert.equal(ok, false);
  assert.match(output, /Masquerading as CJS/);
});
