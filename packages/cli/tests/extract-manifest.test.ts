import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { loadPath } from "unity-asset-reader-node";

import { cli, EDITOR, fixture, noWasm, tempDir, written, type Run } from "./helpers.js";

/** An entry of the `--manifest` file. */
interface Entry {
  output: string;
  status: string;
  type: string;
  path: string;
  pathId: string;
  file: string;
  fileIndex: number;
}

/** Run `extract --manifest` on `input`. */
function extract(input: string, ...args: string[]): { run: Run; out: string; entries: Entry[] } {
  const dir = tempDir();
  const out = join(dir, "out");
  // In a directory that does not exist yet, as -o may be.
  const manifest = join(dir, "reports", "manifest.json");
  const run = cli("extract", input, "-o", out, "--manifest", manifest, ...args);
  return { run, out, entries: JSON.parse(readFileSync(manifest, "utf8")) as Entry[] };
}

/** The outputs in the manifest are the files on disk and those printed, each once. */
function assertListsFiles({ run, out, entries }: ReturnType<typeof extract>): void {
  const outputs = entries
    .filter((e) => e.status === "written")
    .map((e) => e.output)
    .sort();
  assert.deepEqual(outputs, [...written(out).keys()].sort());
  assert.deepEqual(
    outputs,
    run.stdout
      .split("\n")
      .filter((line) => line !== "")
      .sort(),
  );
  for (const e of entries) assert.equal(e.output === "", e.status !== "written", e.output);
}

/** The uncompressed bundle holding the TextAsset "hello", for tests that patch it. */
const SHARED = readFileSync(fixture(`${EDITOR}/uncompressed/shared`));
const HELLO = [...loadPath(fixture(`${EDITOR}/uncompressed/shared`)).assets("TextAsset")][0]!;

/** `bytes` with every `from` replaced by `to`, of the same length. */
function patch(bytes: Buffer, from: Buffer, to: Buffer): Buffer {
  assert.equal(from.length, to.length);
  const result = Buffer.from(bytes);
  let at = result.indexOf(from);
  assert.ok(at >= 0, `${from.toString("latin1")} not in the bundle`);
  for (; at >= 0; at = result.indexOf(from, at + to.length)) to.copy(result, at);
  return result;
}

/** A string as Unity stores it: its length, then its bytes. */
function unityString(text: string | Uint8Array, length = Buffer.from(text).length): Buffer {
  const prefix = Buffer.alloc(4);
  prefix.writeInt32LE(length);
  return Buffer.concat([prefix, Buffer.from(text)]);
}

/** `SHARED` with the TextAsset named `name`, five characters as "hello". */
const renamed = (name: string): Buffer => patch(SHARED, unityString("hello"), unityString(name));

/** A directory holding `files`. */
function inputDir(files: Record<string, Uint8Array>): string {
  const dir = join(tempDir(), "in");
  mkdirSync(dir);
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes);
  return dir;
}

test("--manifest lists every asset of the fixtures with its file, source and status", () => {
  const types = ["TextAsset", "AudioClip", "Mesh", "Shader", "MonoBehaviour"] as const;
  for (const dir of ["lz4", "lz4-notypetree", "mesh/lz4", "shader/lz4/windows"]) {
    const input = fixture(`${EDITOR}/${dir}`);
    const result = extract(input, "--type", types.join(","));
    assert.equal(result.run.status, 0, result.run.stderr);
    assertListsFiles(result);

    const env = loadPath(input);
    const expected = [...env.assets(...types)].map((asset) => ({
      type: asset.typeName,
      path: asset.path ?? "",
      pathId: asset.pathId.toString(),
      file: asset.file,
    }));
    assert.ok(expected.length > 0);
    assert.deepEqual(
      result.entries.map(({ type, path, pathId, file }) => ({ type, path, pathId, file })),
      expected,
    );
    for (const e of result.entries) assert.equal(env.files[e.fileIndex]!.path, e.file);
  }
});

test("--manifest lists images and an atlas's packed sprites", { skip: noWasm }, () => {
  for (const input of [`${EDITOR}/lz4`, "editor/6000.6.4f1/sprite-v2/sprites"]) {
    const result = extract(fixture(input));
    assert.equal(result.run.status, 0, result.run.stderr);
    assertListsFiles(result);
    assert.ok(result.entries.some((e) => e.type === "Sprite" || e.type === "Texture2D"));
  }
});

test("extract reports Direct3D shaders as unsupported and exits 0", () => {
  const { run, out, entries } = extract(fixture(`${EDITOR}/shader/lz4/windows`));
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /^unsupported: Shader "UAR\/ShaderFixture" \(.*DX11VertexSM40/m);
  assert.match(run.stderr, /extract: 0 written, 0 skipped, 2 unsupported, 0 failed/);
  assert.deepEqual(
    entries.map((e) => [e.type, e.status]),
    [
      ["Shader", "unsupported"],
      ["Shader", "unsupported"],
    ],
  );
  assert.equal(written(out).size, 0);
});

test("extract exits 1 when an asset is corrupt, and writes the others", () => {
  // The TextAsset's bytes claim to be far longer than the object.
  const script = HELLO.reader.read<{ m_Script: Uint8Array }>().m_Script;
  const corrupt = patch(SHARED, unityString(script), unityString(script, 0x7fffffff));
  const main = readFileSync(fixture(`${EDITOR}/uncompressed/main`));
  const { run, entries } = extract(inputDir({ corrupt, main }), "--type", "TextAsset,Mesh");
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^failed: TextAsset "hello" /m);
  assert.match(run.stderr, /extract: 1 written, 0 skipped, 0 unsupported, 1 failed/);
  assert.deepEqual(
    entries.map((e) => [e.type, e.status, e.output]),
    [
      ["TextAsset", "failed", ""],
      ["Mesh", "written", "Mesh/tri.obj"],
    ],
  );
});

test("a container path that cannot be read is reported, and the asset still written", () => {
  const path = HELLO.path!;
  const broken = patch(SHARED, unityString(path), unityString(path, 0x7fffffff));
  const input = inputDir({ broken });
  const { run, entries } = extract(input);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^failed: TextAsset path \(/m);
  assert.deepEqual(
    entries.map((e) => [e.output, e.path]),
    [["TextAsset/hello.txt", ""]],
  );
  // Nothing asks for the path without a manifest.
  assert.equal(cli("extract", input, "-o", join(tempDir(), "out")).status, 0);
});

test("a container path the packages refuse by design does not fail the run", () => {
  // No AssetBundle layout is known before Unity 3.4.
  const old = patch(SHARED, Buffer.from("2020.3.30f1"), Buffer.from("3.3.30f0001"));
  const { run, entries } = extract(inputDir({ old }));
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /^unsupported: TextAsset path \(.*3\.3\.30f0001/m);
  assert.doesNotMatch(run.stderr, /^failed: /m);
  assert.deepEqual(
    entries.map((e) => [e.type, e.path]),
    [["TextAsset", ""]],
  );
});

test("a manifest that cannot be written fails the run", () => {
  const dir = tempDir();
  const input = inputDir({ shared: SHARED });
  const run = cli("extract", input, "-o", join(dir, "out"), "--manifest", dir);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^error: EISDIR/m);
});

test("the names of assets that share one do not depend on the order they are read in", () => {
  const cab = HELLO.file;
  const otherCab = `CAB-${"0".repeat(cab.length - 4)}`;
  const id = Buffer.alloc(8);
  id.writeBigInt64LE(HELLO.pathId);
  const otherId = Buffer.alloc(8);
  otherId.writeBigInt64LE(12345n);
  const thirdCab = `CAB-${"1".repeat(cab.length - 4)}`;
  const inCab = (bytes: Buffer, to: string): Buffer =>
    patch(bytes, Buffer.from(cab), Buffer.from(to));

  // Three "hello" (one in capitals), two of them with the same path id too.
  const first = SHARED;
  const second = inCab(renamed("HELLO"), otherCab);
  const third = inCab(patch(SHARED, id, otherId), thirdCab);
  const expected = {
    [cab]: `TextAsset/hello_${HELLO.pathId}_${cab}.txt`,
    [otherCab]: `TextAsset/HELLO_${HELLO.pathId}_${otherCab}.txt`,
    [thirdCab]: "TextAsset/hello_12345.txt",
  };
  for (const files of [
    { a: first, b: second, c: third },
    { a: third, b: second, c: first },
  ]) {
    const { run, entries } = extract(inputDir(files));
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(Object.fromEntries(entries.map((e) => [e.file, e.output])), expected);
  }
});

test("extract prefixes the device names Windows reserves", () => {
  for (const [name, file] of [
    ["CON  ", "_CON"],
    ["nul..", "_nul"],
    ["aux.x", "_aux.x"],
    ["COM1.", "_COM1"],
    ["LPT\u00b9", "_LPT\u00b9"],
    ["COM10", "COM10"],
    ["cons.", "cons"],
  ] as const) {
    const { run, out } = extract(inputDir({ shared: renamed(name) }));
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual([...written(out).keys()], [`TextAsset/${file}.txt`]);
  }
});

test("help names --manifest and points to glb for meshes without UVs or normals", () => {
  const { stdout } = cli("help");
  assert.match(stdout, /--manifest <file>/);
  assert.match(stdout, /without UVs or normals[^]*use glb/);
});
