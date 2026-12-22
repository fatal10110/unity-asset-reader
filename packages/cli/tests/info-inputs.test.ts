// `info` reports on the files loadPath() reads for a path, not on a scan of its own (#385).

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";

import { load } from "unity-asset-reader";

import { cli, EDITOR, fixture, tempDir } from "./helpers.js";

const BUNDLE = fixture(`${EDITOR}/lz4/texture`);

/** The lines `info` prints under "Inputs:". */
function inputs(path: string): string[] {
  const run = cli("info", path);
  assert.equal(run.status, 0, run.stderr);
  const lines = run.stdout.split("\n");
  return lines.slice(lines.indexOf("Inputs:") + 1, lines.indexOf("Files:"));
}

/** What `info` says of the bundle itself, after its name. */
const DETAILS = inputs(BUNDLE)[0]!.replace(/^ {2}texture: /, "");

test("info of one split part reports the whole file, merged", () => {
  assert.match(DETAILS, /^UnityFS, format \d+, Unity 2020\.3\.30f1, LZ4HC$/);
  const dir = tempDir();
  const bytes = readFileSync(BUNDLE);
  const cut = Math.floor(bytes.length / 2);
  writeFileSync(join(dir, "shared.split0"), bytes.subarray(0, cut));
  writeFileSync(join(dir, "shared.split1"), bytes.subarray(cut));
  for (const part of ["shared.split0", "shared.split1"]) {
    assert.deepEqual(inputs(join(dir, part)), [`  shared (2 split parts): ${DETAILS}`]);
  }
});

test("info of a gzip-wrapped bundle shows the bundle inside", () => {
  const wrapped = join(tempDir(), "texture.gz");
  writeFileSync(wrapped, gzipSync(readFileSync(BUNDLE)));
  assert.deepEqual(inputs(wrapped), [`  texture.gz: ${DETAILS}`]);
});

test("info of a loose file lists the sidecars and dependencies loaded with it", () => {
  // Unpack bundles into the loose files a player build has.
  const unpack = (dir: string, bundle: string): string[] => {
    const { files } = load(new Uint8Array(readFileSync(fixture(`${EDITOR}/lz4/${bundle}`))));
    for (const { path, data } of files) writeFileSync(join(dir, path), data);
    return files.map((file) => file.path);
  };
  const dir = tempDir();
  const [texture, sidecar] = unpack(dir, "texture") as [string, string];
  const [main] = unpack(dir, "main") as [string];
  const [shared] = unpack(dir, "shared") as [string];

  assert.deepEqual(inputs(join(dir, texture)), [
    `  ${texture}: serialized`,
    `  ${sidecar}: resource`,
  ]);
  // `main` points into `shared`; the texture's files next to them are not its.
  assert.deepEqual(
    inputs(join(dir, main)),
    [main, shared].sort().map((name) => `  ${name}: serialized`),
  );
});
