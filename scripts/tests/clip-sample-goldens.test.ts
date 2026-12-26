// The clip sampling golden (#379): what the Unity editor plays at and between the keys of
// Mecanim clips, recorded by scripts/make-clip-sample-goldens.py (plan section 5) in
// fixtures/clip-sample-unity-goldens.json. Checks that it was made from the committed
// bundles; packages/animation/tests/clip-samples.test.ts compares the export with it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

interface Source {
  file: string;
  sha256: string;
}

const fixture = (path: string) => new URL(`../../fixtures/${path}`, import.meta.url);
const golden = JSON.parse(readFileSync(fixture("clip-sample-unity-goldens.json"), "utf8")) as {
  _generator: string;
  editors: Record<
    string,
    {
      clips: Record<
        string,
        {
          bundle: Source;
          prefab?: Source;
          samples: { time: number; values: Record<string, number[]> }[];
        }
      >;
    }
  >;
};

test("the clip sampling golden was made from the committed bundles", () => {
  assert.equal(golden._generator, "scripts/make-clip-sample-goldens.py");
  assert.deepEqual(Object.keys(golden.editors), ["6000.3.26f1"]);
  for (const [editor, { clips }] of Object.entries(golden.editors)) {
    for (const [name, { bundle, prefab, samples }] of Object.entries(clips)) {
      for (const source of prefab ? [bundle, prefab] : [bundle]) {
        assert.ok(source.file.startsWith(`editor/${editor}/`), `${name}: ${source.file}`);
        const sha256 = createHash("sha256")
          .update(readFileSync(fixture(`bundles/${source.file}`)))
          .digest("hex");
        assert.equal(source.sha256, sha256, `${name}: ${source.file}`);
      }
      assert.ok(samples.length >= 24, `${name}: ${samples.length} samples`);
      for (const { time, values } of samples) {
        assert.ok(Object.values(values).flat().every(Number.isFinite), `${name} at ${time}`);
      }
    }
  }
});
