import assert from "node:assert/strict";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { diff, readTypeTree, type Asset, type Env } from "unity-asset-reader";
import { loadPath } from "unity-asset-reader-node";

import { cli, fixture, tempDir } from "./helpers.js";

// Two builds of one project (fixtures/BUILDING.md, the `diff` bundles): v2
// changes `changed.png` and `repainted.png`, removes `removed.png`, adds
// `added.png`, and moves `moved.png` from the bundle `oldname` into `newname`.
// `same.png` and `note.txt` do not change. The expected entries are known by
// construction (R12), as in core's tests/diff.test.ts.
const V1 = fixture("editor/2019.4.41f2/diff/v1");
const V2 = fixture("editor/2019.4.41f2/diff/v2");
const DIRS = "assets/fixtures/diff/";

const EXPECTED = [
  "added AssetBundle newname",
  `added Texture2D ${DIRS}added.png`,
  "modified AssetBundle textures",
  `modified Texture2D ${DIRS}changed.png`,
  `modified Texture2D ${DIRS}repainted.png`,
  "removed AssetBundle oldname",
  `removed Texture2D ${DIRS}removed.png`,
].sort();

/** `<file>/<path id>` of each AssetBundle object of `env`, to its bundle name. */
function bundleNames(env: Env): Map<string, string> {
  const names = new Map<string, string>();
  for (const asset of env.assets()) {
    if (asset.typeName === "AssetBundle") names.set(`${asset.file}/${asset.pathId}`, asset.name);
  }
  return names;
}

test("diff prints one line per entry: change, class, path, size, places, fields", () => {
  const run = cli("diff", V1, V2);
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.stderr, "");
  const bundles = new Map([...bundleNames(loadPath(V1)), ...bundleNames(loadPath(V2))]);
  const lines = run.stdout
    .trimEnd()
    .split("\n")
    .map((line) => line.split(/ {2,}/));
  assert.equal(lines.length, 7);
  const summary = lines.map(([change, type, where]) => {
    // An AssetBundle object has no container path: it is named by file/path id.
    const name = type === "AssetBundle" ? bundles.get(where!) : where;
    assert.ok(name, `no bundle at ${where}`);
    return `${change} ${type} ${name}`;
  });
  assert.deepEqual(summary.sort(), EXPECTED);

  const line = (path: string): string[] => {
    const found = lines.find((cells) => cells[2] === DIRS + path);
    assert.ok(found, `no line for ${path}`);
    return found;
  };
  // Same texture on both sides of add / remove, so the size moves by its bytes.
  const added = Number(line("added.png")[3]);
  assert.ok(line("added.png")[3]!.startsWith("+") && added > 0);
  assert.equal(Number(line("removed.png")[3]), -added);
  // 32x32 RGBA32 became 64x32 RGB24: 4096 bytes of pixels to 6144.
  assert.equal(line("changed.png")[3], "+2048");
  assert.ok(line("changed.png")[5]!.split(",").includes("m_Width"));
  assert.equal(line("repainted.png")[3], "0");
  assert.deepEqual(line("repainted.png").slice(5), ["m_StreamData"]);
  // Which build an object is in: `old:`, `new:` or both.
  assert.match(line("added.png")[4]!, /^new:\d+\/-?\d+$/);
  assert.match(line("removed.png")[4]!, /^old:\d+\/-?\d+$/);
  assert.match(line("changed.png")[4]!, /^old:\d+\/-?\d+,new:\d+\/-?\d+$/);
});

test("diff --json prints core diff()'s entries, with places for their assets", () => {
  const run = cli("diff", V1, V2, "--json");
  assert.equal(run.status, 1, run.stderr);
  const rows = JSON.parse(run.stdout) as Record<string, unknown>[];
  const [v1, v2] = [loadPath(V1), loadPath(V2)];
  // No two files of one build share a name here, so the name finds the index.
  const place = (env: Env, asset: Asset) => ({
    fileIndex: env.files.findIndex((file) => file.path === asset.file),
    pathId: asset.pathId.toString(),
  });
  const expected = diff(v1, v2).map((e) => {
    const row: Record<string, unknown> = {
      change: e.change,
      type: e.type,
      name: e.name,
      path: e.path ?? "",
      file: e.file,
      pathId: e.pathId.toString(),
      sizeDelta: e.sizeDelta,
    };
    if (e.before) row.old = place(v1, e.before);
    if (e.after) row.new = place(v2, e.after);
    if (e.fields !== undefined) row.fields = e.fields;
    return row;
  });
  assert.deepEqual(rows, expected);
  const summary = rows.map((r) => `${r.change} ${r.type} ${r.path === "" ? r.name : r.path}`);
  assert.deepEqual(summary.sort(), EXPECTED);
  for (const row of rows) {
    assert.ok(!("before" in row) && !("after" in row));
    assert.match(row.pathId as string, /^-?\d+$/);
  }
});

interface Place {
  fileIndex: number;
  pathId: string;
}

/** A build: a folder of its own with a copy of each of `bundles`, under the names given. */
function build(bundles: Record<string, string>): string {
  const dir = tempDir();
  for (const [name, bundle] of Object.entries(bundles)) {
    copyFileSync(fixture(`editor/2019.4.41f2/diff/${bundle}`), join(dir, name));
  }
  return dir;
}

/**
 * Check that no two rows of `diff oldDir newDir` are the same, in text and in JSON, and that
 * `dump` by a row's file index and path id prints the object core `diff()` found.
 *
 * @returns the JSON rows' places
 */
function checkPlaces(oldDir: string, newDir: string): { old?: Place; new?: Place }[] {
  const text = cli("diff", oldDir, newDir);
  const json = cli("diff", oldDir, newDir, "--json");
  assert.equal(text.status, 1, text.stderr);
  assert.equal(json.status, 1, json.stderr);
  const lines = text.stdout.trimEnd().split("\n");
  const rows = JSON.parse(json.stdout) as { old?: Place; new?: Place }[];
  assert.equal(new Set(lines).size, lines.length, text.stdout);
  assert.equal(new Set(rows.map((row) => JSON.stringify(row))).size, rows.length);

  const entries = diff(loadPath(oldDir), loadPath(newDir));
  assert.equal(rows.length, entries.length);
  assert.equal(lines.length, entries.length);
  entries.forEach(({ before, after }, i) => {
    const inText = new Map(
      lines[i]!.split(/ {2,}/)[4]!
        .split(",")
        .map((place) => place.split(":") as [string, string]),
    );
    for (const [side, dir, asset] of [
      ["old", oldDir, before],
      ["new", newDir, after],
    ] as const) {
      const place = rows[i]![side];
      assert.equal(inText.get(side), place && `${place.fileIndex}/${place.pathId}`, lines[i]);
      assert.equal(place === undefined, asset === undefined, lines[i]);
      if (!place || !asset) continue;
      const run = cli("dump", dir, "--file-index", `${place.fileIndex}`, "--path-id", place.pathId);
      assert.equal(run.status, 0, run.stderr);
      const tree = JSON.stringify(readTypeTree(asset.reader), (_key, value: unknown) => {
        if (typeof value === "bigint") return value.toString();
        return value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value;
      });
      assert.deepEqual(JSON.parse(run.stdout), JSON.parse(tree), lines[i]);
    }
  });
  return rows;
}

test("diff tells the objects of same-named files apart, and dump finds them (#418)", () => {
  const oldDir = build({ a: "v1/textures", b: "v1/textures" });
  const newDir = build({ a: "v2/textures", b: "v2/textures" });
  assert.equal(new Set(loadPath(oldDir).objects.map((obj) => obj.fileName)).size, 1);
  assert.ok(checkPlaces(oldDir, newDir).length > 0);
});

test("diff gives a modified asset's file index in each build, where the two differ", () => {
  // The same-named files differ within a build, so a wrong index dumps another object; a file
  // only the new build has comes first there and moves its indexes on.
  const oldDir = build({ a: "v1/textures", b: "v2/textures" });
  const newDir = build({ "0": "v2/newname", a: "v2/textures", b: "v1/textures" });
  const modified = checkPlaces(oldDir, newDir).filter((row) => row.old && row.new);
  assert.ok(modified.length > 0);
  for (const row of modified) assert.notEqual(row.old!.fileIndex, row.new!.fileIndex);
});

test("diff of a build with itself prints nothing and exits 0", () => {
  const run = cli("diff", V1, V1);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, "");
  const json = cli("diff", V1, V1, "--json");
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), []);
});

test("diff exits 2 on an error: an input it cannot read, or a wrong command line", () => {
  const missing = fixture("editor/2019.4.41f2/diff/missing");
  const run = cli("diff", V1, missing);
  assert.equal(run.status, 2);
  assert.equal(run.stdout, "");
  assert.ok(run.stderr.startsWith(`error: ${missing}: `), run.stderr);
  for (const args of [
    ["diff", V1],
    ["diff", V1, V2, V2],
    ["diff", V1, V2, "--type", "Mesh"],
  ]) {
    const usage = cli(...args);
    assert.equal(usage.status, 2, args.join(" "));
    assert.match(usage.stderr, /--help for usage/);
  }
});
