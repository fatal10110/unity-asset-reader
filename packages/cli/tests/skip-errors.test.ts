// `--skip-errors`: a file that cannot be read is left out, named on standard error, and the
// exit status is 1 (#435).

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { load } from "unity-asset-reader";

import { cli, EDITOR, fixture, tempDir, written } from "./helpers.js";

const BUNDLE = new Uint8Array(readFileSync(fixture(`${EDITOR}/lz4/shared`)));
const ZIP = Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4);
const ENV = load(BUNDLE);
const [FILE] = ENV.files as [{ path: string; data: Uint8Array }];
const TEXT = [...ENV.assets("TextAsset")][0]!;

/** A new folder with `files` in it, by name. */
function folder(files: Record<string, Uint8Array>): string {
  const dir = tempDir();
  mkdirSync(join(dir, "sub"));
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
  return dir;
}

/** The bundle alone, which every command reads. */
const CLEAN = folder({ "a.bundle": BUNDLE });
/**
 * The bundle with one file for each step that can fail: a gzip stream that does not inflate
 * (reading), a zip and a bundle cut short (unpacking), a SerializedFile that does not parse
 * (first use).
 */
const MIXED = folder({
  "a.bundle": BUNDLE,
  "sub/broken.gz": Uint8Array.of(0x1f, 0x8b, 1, 2, 3),
  "sub/cut.bundle": BUNDLE.subarray(0, 100),
  "sub/notes.zip": ZIP,
  "z.assets": Uint8Array.from(FILE.data).fill(0xff, 48),
});
const BAD = ["sub/broken.gz", "sub/cut.bundle", "sub/notes.zip", "z.assets"];

/** The "left out" lines of `stderr`, without that start. */
function leftOut(stderr: string): string[] {
  const start = "left out: ";
  const lines = stderr.split("\n").filter((line) => line.startsWith(start));
  return lines.map((line) => line.slice(start.length));
}

/** Check that `stderr` names each file of {@link BAD} once, by its path on disk, with an error. */
function assertBadNamed(stderr: string): void {
  const lines = leftOut(stderr);
  assert.equal(lines.length, BAD.length, stderr);
  for (const name of BAD) {
    const start = `${join(MIXED, name)}: `;
    const line = lines.find((l) => l.startsWith(start));
    assert.ok(line, `${name} in ${stderr}`);
    const why = line.slice(start.length);
    assert.notEqual(why, "");
    assert.ok(!why.startsWith(start), line);
  }
}

test("ls --skip-errors lists the bundle next to a zip and names the zip on stderr", () => {
  const dir = folder({ "a.bundle": BUNDLE, "notes.zip": ZIP });
  const zip = join(dir, "notes.zip");
  const run = cli("ls", dir, "--skip-errors");
  assert.equal(run.status, 1);
  assert.equal(run.stdout, cli("ls", CLEAN).stdout);
  assert.ok(run.stdout.includes(TEXT.pathId.toString()));
  assert.equal(leftOut(run.stderr).length, 1);
  assert.ok(run.stderr.startsWith(`left out: ${zip}: `), run.stderr);
  assert.match(run.stderr, /unsupported container: zip/);

  // Alone, it leaves nothing to list.
  const alone = cli("ls", zip, "--skip-errors", "--json");
  assert.deepEqual([alone.status, alone.stdout], [1, "[]\n"]);
  assert.ok(alone.stderr.startsWith(`left out: ${zip}: `), alone.stderr);
});

test("every command names each file it leaves out by its path, and exits 1", () => {
  const list = cli("ls", MIXED, "--skip-errors", "--json");
  assert.equal(list.status, 1);
  assertBadNamed(list.stderr);
  assert.equal(list.stdout, cli("ls", CLEAN, "--json").stdout);

  const info = cli("info", MIXED, "--skip-errors");
  assert.equal(info.status, 1);
  assertBadNamed(info.stderr);
  const counts = (text: string) => text.slice(text.indexOf("Unity version: "));
  assert.equal(counts(info.stdout), counts(cli("info", CLEAN).stdout));

  const [mixed, clean] = [tempDir(), tempDir()];
  const type = ["--type", "TextAsset"];
  const extract = cli("extract", MIXED, "-o", mixed, ...type, "--skip-errors");
  assert.equal(extract.status, 1);
  assertBadNamed(extract.stderr);
  assert.match(extract.stderr, /, 0 failed /);
  assert.equal(cli("extract", CLEAN, "-o", clean, ...type).status, 0);
  assert.ok(written(clean).size > 0);
  assert.deepEqual(written(mixed), written(clean));

  const id = ["--path-id", TEXT.pathId.toString()];
  const dump = cli("dump", MIXED, ...id, "--skip-errors");
  assert.equal(dump.status, 1);
  assertBadNamed(dump.stderr);
  assert.equal(dump.stdout, cli("dump", CLEAN, ...id).stdout);
});

test("info of one file names a sidecar it leaves out by its path", () => {
  const dir = folder({ [FILE.path]: FILE.data, [`${FILE.path}.resS.split1`]: ZIP });
  const run = cli("info", join(dir, FILE.path), "--skip-errors");
  assert.equal(run.status, 1);
  const [line, ...more] = leftOut(run.stderr);
  assert.deepEqual(more, []);
  assert.ok(line?.startsWith(`${join(dir, `${FILE.path}.resS`)}: split file is missing`), line);
  // And one load() refuses, where the names are relative to the file's folder.
  const zip = join(folder({ "notes.zip": ZIP }), "notes.zip");
  assert.ok(cli("info", zip, "--skip-errors").stderr.startsWith(`left out: ${zip}: `));
});

test("ls and info name a file inside a bundle by the bundle and its path in there", () => {
  const damaged = readFileSync(fixture(`${EDITOR}/uncompressed/shared`));
  const [inner] = load(new Uint8Array(damaged)).files as [{ path: string; data: Uint8Array }];
  const start = damaged.indexOf(inner.data);
  assert.ok(start > 0);
  // Its metadata, as in z.assets above; the bundle around it still unpacks.
  damaged.fill(0xff, start + 48, start + inner.data.length);
  const dir = folder({ "a.bundle": BUNDLE, "bad.bundle": damaged });

  const clean = cli("ls", CLEAN);
  const list = cli("ls", dir, "--skip-errors");
  assert.equal(list.stdout, clean.stdout);
  for (const run of [list, cli("info", dir, "--skip-errors")]) {
    assert.equal(run.status, 1);
    const [line, ...more] = leftOut(run.stderr);
    assert.deepEqual(more, []);
    const name = `bad.bundle: ${inner.path}: `;
    assert.ok(line?.startsWith(name), line);
    assert.ok(line.length > name.length && !line.slice(name.length).startsWith(name), line);
  }
});

test("without --skip-errors each command fails on the first such file", () => {
  const dir = folder({ "a.bundle": BUNDLE, "notes.zip": ZIP });
  const out = join(tempDir(), "out");
  const id = ["--path-id", TEXT.pathId.toString()];
  const commands = [
    ["ls", dir],
    ["info", dir],
    ["extract", dir, "-o", out],
    ["dump", dir, ...id],
  ];
  for (const args of commands) {
    const run = cli(...args);
    assert.deepEqual([run.status, run.stdout], [1, ""], args[0]);
    assert.match(run.stderr, /^error: .*notes\.zip: unsupported container: zip/, args[0]);
  }
  assert.equal(written(out).size, 0);
});

test("--skip-errors changes nothing when every file reads", () => {
  const id = ["--path-id", TEXT.pathId.toString()];
  for (const args of [
    ["ls", CLEAN],
    ["info", CLEAN],
    ["dump", CLEAN, ...id],
  ]) {
    const run = cli(...args, "--skip-errors");
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run, cli(...args), args[0]);
  }
  const gone = cli("ls", join(CLEAN, "gone"), "--skip-errors");
  assert.equal(gone.status, 1);
  assert.match(gone.stderr, /^error: .*ENOENT/);
});

test("an AssetBundle object that cannot be read is named where its paths are needed", () => {
  const { reader } = [...ENV.assets("AssetBundle")][0]!;
  const data = Uint8Array.from(FILE.data);
  data.fill(0xff, reader.byteStart, reader.byteStart + 16);
  const dir = folder({ [FILE.path]: data });
  const run = cli("ls", dir, "--type", "TextAsset", "--json", "--skip-errors");
  assert.equal(run.status, 1);
  const rows = JSON.parse(run.stdout) as { path: string }[];
  assert.ok(rows.length > 0);
  assert.ok(rows.every((row) => row.path === ""));
  const [line, ...more] = leftOut(run.stderr);
  assert.deepEqual(more, []);
  assert.ok(line?.startsWith(`${join(dir, FILE.path)}, path id ${reader.pathId}: `), line);
  // dump reads no container path, with the flag or without.
  const dump = cli("dump", dir, "--path-id", TEXT.pathId.toString(), "--skip-errors");
  assert.deepEqual([dump.status, dump.stderr], [0, ""]);
});

test("diff refuses --skip-errors", () => {
  const run = cli("diff", CLEAN, MIXED, "--skip-errors");
  assert.deepEqual([run.status, run.stdout], [2, ""]);
  assert.match(run.stderr, /diff does not take --skip-errors/);
});
