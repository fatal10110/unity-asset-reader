// A WASM decoder that cannot be loaded, here in a browser that was given no
// wasmPath: no image's own failure, so it throws whatever onError is, and only
// for a texture that needs the decoder (#389, #427). Its own file, so its own
// process: texture2ddecoder-wasm looks at its environment when it is imported.

import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";

/** `images`, imported as a Web Worker would. */
async function importInWorker() {
  const { versions } = process;
  const scope = globalThis as { WorkerGlobalScope?: unknown };
  scope.WorkerGlobalScope = class {};
  Object.defineProperty(process, "versions", { value: {}, configurable: true });
  try {
    return (await import("../src/image.js")).images;
  } finally {
    Object.defineProperty(process, "versions", { value: versions, configurable: true });
    delete scope.WorkerGlobalScope;
  }
}

test("images(): a decoder that does not load throws whatever onError is", async () => {
  const images = await importInWorker();
  const name = "editor/6000.3.25f1/block/windows";
  const env = load([{ name, data: loadFixture(name) }]);
  for (const onError of ["throw", "skip", () => assert.fail("reported")] as const) {
    await assert.rejects(images(env, { onError }).next(), /requires wasmPath/);
  }
  // The plain formats never ask for it.
  const plain = "editor/6000.3.25f1/plain/textures";
  const plainEnv = load([{ name: plain, data: loadFixture(plain) }]);
  let count = 0;
  for await (const image of images(plainEnv)) count += image.rgba.length > 0 ? 1 : 0;
  assert.equal(count, [...plainEnv.assets("Texture2D")].length);
});
