// The two WASM packages share no code, only the build recipe (plan §2, #543).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "../..");

test("the encode package builds its WASM with the Emscripten image the decoder pins", () => {
  const image = (pkg) => {
    const script = readFileSync(join(root, `packages/${pkg}/scripts/build-wasm.sh`), "utf8");
    const match = /^EMSDK_IMAGE="(emscripten\/emsdk:[\d.]+@sha256:[0-9a-f]{64})"$/m.exec(script);
    assert.ok(match, `packages/${pkg}/scripts/build-wasm.sh pins no image by digest`);
    return match[1];
  };
  assert.equal(image("encode"), image("decoder"));
});
