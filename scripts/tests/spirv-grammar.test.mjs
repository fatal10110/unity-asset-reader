// packages/shader/src/grammar.ts is generated from AssetStudio's C# (scripts/make-spirv-grammar.py).
// The C# is not in this repo (R2), so the comparison runs only where a clone of Razviar/assetstudio
// is: the one ASSETSTUDIO_CLONE names, or the shared one next to the primary checkout
// (docs/agents/tooling.md). Elsewhere, as in CI today, it is skipped.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "../..");

/** The clone to compare with, or undefined when there is none. */
function clone() {
  // A path given by name must work: a wrong one fails the test instead of skipping it.
  if (process.env.ASSETSTUDIO_CLONE) return process.env.ASSETSTUDIO_CLONE;
  const git = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: root,
    encoding: "utf8",
  });
  if (git.status !== 0) return undefined;
  const primary = dirname(git.stdout.trim());
  const shared = join(dirname(primary), "unity-asset-reader-ref", "assetstudio");
  return existsSync(shared) ? shared : undefined;
}

const source = clone();

test(
  "grammar.ts is what make-spirv-grammar.py generates from AssetStudio",
  { skip: source === undefined && "no AssetStudio clone (set ASSETSTUDIO_CLONE)" },
  () => {
    const script = join(root, "scripts/make-spirv-grammar.py");
    const result = spawnSync("python3", [script, "--source", source, "--check"], {
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  },
);
