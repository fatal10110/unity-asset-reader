// extract --spine (#401) on the spine fixtures (fixtures/BUILDING.md section 19). No Spine
// runtime is a dependency, so what one needs is checked instead: the files are those
// AssetStudio exports (its goldens, #233, R12), and lie next to the atlas under the names
// the atlas text gives them.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Asset } from "unity-asset-reader";
import { loadPath } from "unity-asset-reader-node";
import { decodeImage, encodePng } from "unity-asset-reader-texture";

import { sha256 } from "../../../fixtures/helpers.js";
import { cli, fixture, noWasm, tempDir, written, type Run } from "./helpers.js";

const SPINE = "editor/2019.4.41f2/spine";
const SKELETONS = `${SPINE}/lz4/skeletons`;

interface Entry {
  output: string;
  status: string;
  type: string;
  pathId: string;
}
function extract(input: string, ...args: string[]) {
  const dir = tempDir();
  const manifest = join(dir, "manifest.json");
  const run: Run = cli("extract", input, "-o", join(dir, "out"), "--manifest", manifest, ...args);
  const entries = JSON.parse(readFileSync(manifest, "utf8")) as Entry[];
  // Everything written, so that a file outside -o shows too.
  const files = written(dir);
  files.delete("manifest.json");
  return {
    run,
    entries,
    files: new Map([...files].map(([path, bytes]) => [path.replace(/^out\//, ""), bytes])),
  };
}

/** The files of the table of section 19, by skeleton. */
const FILES: Record<string, string[]> = {
  hero_SkeletonData: ["hero.json", "hero.atlas.txt", "hero.png", "hero2.png"],
  imp_SkeletonData: ["imp.json", "imp.atlas.txt", "imp.png", "imp-fx.atlas.txt", "imp-fx.png"],
};

interface Golden {
  png?: { width: number; height: number; rgbaSha256: string };
  bytes?: { size: number; sha256: string };
}
const goldens = (
  JSON.parse(
    readFileSync(
      new URL("../../../fixtures/assetstudio-export-goldens.json", import.meta.url),
      "utf8",
    ),
  ) as { fixtures: Record<string, Record<string, Record<string, Golden>>> }
).fixtures;

test("--spine writes each skeleton's files, as AssetStudio exports them", {
  skip: noWasm,
}, async () => {
  const { run, entries, files } = extract(fixture(SKELETONS), "--spine");
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(
    [...files.keys()].sort(),
    Object.entries(FILES)
      .flatMap(([skeleton, names]) => names.map((name) => `Spine/${skeleton}/${name}`))
      .sort(),
  );
  // One manifest entry per file, naming the object it is from.
  assert.deepEqual(entries.map((e) => e.output).sort(), [...files.keys()].sort());

  const assets = new Map(
    [...loadPath(fixture(SKELETONS)).assets()].map((asset) => [`${asset.pathId}`, asset]),
  );
  for (const { output, type, pathId } of entries) {
    const asset = assets.get(pathId)!;
    assert.equal(asset.type, type);
    const golden = goldens[SKELETONS]![asset.file]![pathId]!;
    const bytes = files.get(output)!;
    if (type === "TextAsset") {
      assert.deepEqual({ size: bytes.length, sha256: sha256(bytes) }, golden.bytes, output);
    } else {
      const { rgba, width, height } = await decodeImage(asset as Asset<"Texture2D">);
      const { png } = golden;
      assert.deepEqual([width, height, sha256(rgba)], [png?.width, png?.height, png?.rgbaSha256]);
      assert.deepEqual(bytes, encodePng({ data: rgba, width, height }), output);
    }
  }

  // What a Spine runtime opens: JSON, and the pages the atlas text names next to it.
  for (const [skeleton, names] of Object.entries(FILES)) {
    for (const name of names) {
      const text = Buffer.from(files.get(`Spine/${skeleton}/${name}`)!).toString();
      if (name.endsWith(".json")) assert.ok("bones" in JSON.parse(text), name);
      if (!name.endsWith(".atlas.txt")) continue;
      const pages = text.split(/\r?\n/).filter((line) => line.endsWith(".png"));
      assert.ok(pages.length > 0, name);
      for (const page of pages) assert.ok(files.has(`Spine/${skeleton}/${page}`), page);
    }
  }
});

test("--spine finds an atlas in another bundle of the directory", { skip: noWasm }, () => {
  const dir = join(tempDir(), "in");
  mkdirSync(dir);
  for (const name of ["split", "splitatlas"]) {
    copyFileSync(fixture(`${SPINE}/lz4/${name}`), join(dir, name));
  }
  const { run, files } = extract(dir, "--spine");
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(
    [...files.keys()].sort(),
    ["wisp.atlas.txt", "wisp.json", "wisp.png"].map((name) => `Spine/wisp_SkeletonData/${name}`),
  );
});

test("--spine reports a skeleton it cannot group, by its SkeletonDataAsset", () => {
  for (const [bundle, status, name, why] of [
    ["lz4/split", "failed", "wisp", /splitatlas/],
    ["lz4/otheratlas", "unsupported", "shade", /not a SpineAtlasAsset/],
    ["lz4/ondemand", "unsupported", "ghost", /OnDemand/],
    ["lz4-notypetree/skeletons", "unsupported", "hero", /without type tree/],
  ] as const) {
    const { run, entries, files } = extract(fixture(`${SPINE}/${bundle}`), "--spine");
    assert.equal(run.status, status === "failed" ? 1 : 0, bundle);
    assert.equal(files.size, 0, bundle);
    const line = run.stderr
      .split("\n")
      .find((l) => l.startsWith(`${status}: Spine skeleton "${name}_SkeletonData" (`));
    assert.match(line ?? "", why, bundle);
    for (const e of entries) assert.deepEqual([e.type, e.status], ["MonoBehaviour", status]);
  }
});

/** The skeletons bundle's serialized file with one text replaced by another of its length. */
function patched(from: string, to: string | Buffer): string {
  const env = loadPath(fixture(SKELETONS));
  const file = env.files.find(({ path }) => env.objects[0]!.fileName === path)!;
  const data = Buffer.from(file.data);
  const at = data.indexOf(from);
  assert.ok(at > 0 && data.indexOf(from, at + 1) === -1, `one "${from}" in the file`);
  assert.equal(Buffer.byteLength(to), from.length);
  data.set(Buffer.from(to), at);
  // With the .resS that holds the pages next to it.
  const dir = tempDir();
  for (const { path, data } of env.files) writeFileSync(join(dir, path), data);
  writeFileSync(join(dir, file.path), data);
  return join(dir, file.path);
}
const inFolder = (files: Map<string, Uint8Array>, folder: string): string[] =>
  [...files.keys()].filter((f) => f.startsWith(`Spine/${folder}/`)).map((f) => f.split("/")[2]!);

test("a page name cannot lead out of the skeleton's folder", { skip: noWasm }, () => {
  // The next line gives up the three characters.
  const { files } = extract(patched("hero.png\nsize", "../hero.png\nz"), "--spine");
  for (const file of files.keys()) assert.match(file, /^Spine\/(hero|imp)_SkeletonData\/[^/]+$/);
  assert.ok(inFolder(files, "hero_SkeletonData").includes("hero.png"));
});

test("a page without a texture, or whose name is taken, fails and leaves the rest", {
  skip: noWasm,
}, () => {
  const missing = extract(patched("hero2.png", "hero3.png"), "--spine");
  assert.equal(missing.run.status, 1);
  assert.match(missing.run.stderr, /^failed: Spine page "hero3.png" .*atlas "hero.atlas" names/m);
  assert.match(missing.run.stderr, /extract: 8 written, 0 skipped, 0 unsupported, 1 failed/);

  // The second atlas of `imp` names the first one's page: trailing spaces are no part of it.
  const taken = extract(patched("imp-fx.png", "imp.png   "), "--spine");
  assert.equal(taken.run.status, 1);
  assert.match(taken.run.stderr, /^failed: Spine page "imp.png" .*has another imp.png/m);
  assert.deepEqual(inFolder(taken.files, "imp_SkeletonData").sort(), [
    "imp-fx.atlas.txt",
    "imp.atlas.txt",
    "imp.json",
    "imp.png",
  ]);
});

test("a skeleton that is not JSON text is written as .skel.bytes", () => {
  const env = loadPath(fixture(SKELETONS));
  const hero = [...env.assets("TextAsset")].find((asset) => asset.name === "hero")!;
  const start = Buffer.from(hero.data.bytes.subarray(0, 40)).toString("latin1");
  const binary = Buffer.from(start, "latin1");
  binary[0] = 0xff;
  const { files } = extract(patched(start, binary), "--spine");
  const names = inFolder(files, "hero_SkeletonData");
  assert.ok(names.includes("hero.skel.bytes"), names.join());
  assert.ok(!names.includes("hero.json"));
});
