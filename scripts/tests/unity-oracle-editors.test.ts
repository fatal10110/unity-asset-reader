// The two Unity editor oracles record the editors given and keep the committed entries of the others
// (plan section 5, revision 2026-12-26d). A golden with an editor the script does not know must stop
// it, or the rewrite would drop that entry. Each case runs a copy of the script beside its goldens.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ORACLES = {
  "make-humanoid-goldens.py": ["humanoid-unity-goldens.json", "humanoid2-unity-goldens.json"],
  "make-texture-pixel-goldens.py": [
    "texture-pixel-unity-goldens.json",
    "texture-layer-pixel-unity-goldens.json",
  ],
};

for (const [script, goldens] of Object.entries(ORACLES)) {
  for (const golden of goldens) {
    test(`${script} stops before any editor runs when ${golden} has an unknown editor`, () => {
      const dir = mkdtempSync(join(tmpdir(), "uar-oracle-"));
      try {
        mkdirSync(join(dir, "scripts"));
        mkdirSync(join(dir, "fixtures"));
        copyFileSync(join(ROOT, "scripts", script), join(dir, "scripts", script));
        for (const file of goldens)
          copyFileSync(join(ROOT, "fixtures", file), join(dir, "fixtures", file));
        const path = join(dir, "fixtures", golden);
        const data = JSON.parse(readFileSync(path, "utf8"));
        data.editors["9999.1.0f1"] = {};
        const text = JSON.stringify(data);
        writeFileSync(path, text);
        const work = join(dir, "work");
        const args = ["--work", work, "--settings", dir, "--unity", "2022.3.62f3=no-such-editor"];
        const run = spawnSync("python3", [join(dir, "scripts", script), ...args], {
          encoding: "utf8",
        });
        assert.equal(run.error, undefined);
        assert.equal(run.stderr.trim(), `${golden} has entries of 9999.1.0f1, not in EDITORS`);
        assert.equal(run.status, 1);
        assert.ok(!existsSync(work), "no oracle project was made");
        assert.equal(readFileSync(path, "utf8"), text);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}
