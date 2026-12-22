// Two builds of one bundle in one folder hold a file of the same name: `ls` numbers the files, and
// `dump --file-index` picks one (#385).

import assert from "node:assert/strict";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { loadPath } from "unity-asset-reader-node";

import { cli, fixture, tempDir } from "./helpers.js";

interface Row {
  type: string;
  pathId: string;
  size: number;
  file: string;
  fileIndex: number;
}

/** The two builds of the `diff` fixture's `textures` bundle, in the order a scan loads them. */
const BUILDS = ["v1", "v2"].map((build) => fixture(`editor/2019.4.41f2/diff/${build}/textures`));

/** A folder holding both. */
function bothBuilds(): string {
  const dir = tempDir();
  BUILDS.forEach((bundle, i) => copyFileSync(bundle, join(dir, `build${i}`)));
  return dir;
}

/** What `ls --json` and then `dump`, by the row's file index, give for every object of `input`. */
function dumpAll(input: string): string[] {
  const ls = cli("ls", input, "--json");
  assert.equal(ls.status, 0, ls.stderr);
  return (JSON.parse(ls.stdout) as Row[]).map((row) => {
    const args = ["--path-id", row.pathId, "--file", row.file, "--file-index", `${row.fileIndex}`];
    const run = cli("dump", input, ...args);
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  });
}

test("each object of two same-named files can be dumped by the index ls shows", () => {
  const dir = bothBuilds();
  const alone = BUILDS.map(dumpAll);
  assert.notDeepEqual(alone[0], alone[1], "two equal builds would prove nothing");
  assert.deepEqual(dumpAll(dir), alone.flat());
});

test("ls numbers a file by its place in env.files, in the table too", () => {
  const dir = bothBuilds();
  const env = loadPath(dir);
  const rows = JSON.parse(cli("ls", dir, "--json").stdout) as Row[];
  for (const row of rows) assert.equal(env.files[row.fileIndex]!.path, row.file);
  assert.equal(new Set(rows.map((row) => row.file)).size, 1);
  assert.equal(new Set(rows.map((row) => row.fileIndex)).size, 2);

  const [header, ...lines] = cli("ls", dir).stdout.trimEnd().split("\n");
  assert.match(header!, / File +FileIndex$/);
  const last = lines.map((line) => Number(line.split(/ +/).at(-1)));
  assert.deepEqual(
    last,
    rows.map((row) => row.fileIndex),
  );
});

test("dump names the file indexes when --file cannot tell the files apart", () => {
  const dir = bothBuilds();
  const file = (JSON.parse(cli("ls", dir, "--json").stdout) as Row[])[0]!.file;
  const run = cli("dump", dir, "--path-id", "1", "--file", file);
  assert.equal(run.status, 2);
  const both = new RegExp(
    `is in several files \\(${file} at file index 0, ${file} at file index \\d+\\): ` +
      "pick one with --file-index\\n",
  );
  assert.match(run.stderr, both);

  const missing = cli("dump", dir, "--path-id", "1", "--file-index", "99");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no object with path id 1 at file index 99/);
});

test("info counts the objects of two same-named files separately", () => {
  const run = cli("info", bothBuilds());
  assert.equal(run.status, 0, run.stderr);
  const counts = [...run.stdout.matchAll(/^ {2}CAB-\S+: serialized, .*, (\d+) objects$/gm)];
  const alone = BUILDS.map((bundle) => loadPath(bundle).objects.length);
  assert.deepEqual(
    counts.map((match) => Number(match[1])),
    alone,
  );
});
