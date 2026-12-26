// loadPath() with `unityVersion`: the editor of files that do not record one (#528).

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { UnsupportedError } from "unity-asset-reader";

import { loadPath } from "../src/index.js";

const fixture = (path: string) =>
  fileURLToPath(new URL(`../../../fixtures/bundles/editor/${path}`, import.meta.url));
const STRIPPED = fixture("2019.4.41f2/stripped/font");
const unityVersion = "2019.4.41f2";

test("unityVersion reaches load(), with and without onError", () => {
  const [refused] = loadPath(STRIPPED).assets("Texture2D");
  assert.throws(
    () => refused!.data,
    (error) => error instanceof UnsupportedError && error.kind === "Unity version",
  );
  for (const options of [{ unityVersion }, { unityVersion, onError: "skip" as const }]) {
    const env = loadPath(STRIPPED, options);
    const [texture] = env.assets("Texture2D");
    assert.equal(texture!.reader.unityVersion, unityVersion);
    assert.equal(texture!.data.name, "Font Texture");
  }
});

test("a version the file records wins over unityVersion", () => {
  const env = loadPath(fixture("2020.3.30f1/lz4/texture"), { unityVersion });
  assert.deepEqual([...new Set(env.objects.map((obj) => obj.unityVersion))], ["2020.3.30f1"]);
});

test("a bad unityVersion throws before anything is read", () => {
  const missing = join(STRIPPED, "missing");
  assert.throws(() => loadPath(missing, { unityVersion: "latest" }), RangeError);
  // @ts-expect-error a number is not a version
  assert.throws(() => loadPath(missing, { unityVersion: 2019 }), TypeError);
});
