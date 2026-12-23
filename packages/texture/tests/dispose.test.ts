// disposeTexture(), and loads that fail or that it overtakes (#475), in a browser: Node.js finds
// the WASM files itself. Its own file, so its own process: texture2ddecoder-wasm looks at its
// environment when it is imported. One module, so each test starts with a disposeTexture().

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Asset, load } from "unity-asset-reader";
import { golden, loadFixture, reverseRows, sha256 } from "../../../fixtures/helpers.js";

// As in decode.test.ts (#119).
const WASM = "decoder/wasm/texture2ddecoder.wasm";
const skip = existsSync(fileURLToPath(new URL(`../../${WASM}`, import.meta.url)))
  ? false
  : `packages/${WASM} not built (npm run build:wasm)`;
if (skip && process.env.REQUIRE_WASM === "1") {
  throw new Error(`REQUIRE_WASM=1 but ${skip}; the decode tests must not skip here`);
}

const FIXTURE = "editor/6000.3.25f1/block/windows";
const wasmPath = new URL("../../decoder/wasm", import.meta.url).href;
const env = load([{ name: FIXTURE, data: loadFixture(FIXTURE) }]);
const [dxt1, dxt5] = ["10_DXT1", "12_DXT5"].map(
  (name) => [...env.assets("Texture2D")].find((a) => a.name === name)!,
) as [Asset<"Texture2D">, Asset<"Texture2D">];

let texture: typeof import("../src/index.js");

/** The package, imported as a Web Worker would. */
before(async () => {
  const { versions } = process;
  const scope = globalThis as { WorkerGlobalScope?: unknown };
  scope.WorkerGlobalScope = class {};
  Object.defineProperty(process, "versions", { value: {}, configurable: true });
  try {
    texture = await import("../src/index.js");
  } finally {
    Object.defineProperty(process, "versions", { value: versions, configurable: true });
    delete scope.WorkerGlobalScope;
  }
});
beforeEach(() => texture.disposeTexture());

/** Check an image against UnityPy's RGBA, whose rows are as stored. */
function assertGolden(asset: Asset, image: { rgba: Uint8Array; width: number }): void {
  const expected = golden(FIXTURE).serialized![asset.file]!.textures![String(asset.pathId)]!;
  assert.equal(sha256(reverseRows(image.rgba, image.width)), expected.rgbaSha256);
}

test("after disposeTexture(), decodeTexture2D asks for initTexture() again", { skip }, async () => {
  const data = dxt1.reader.read();
  await texture.initTexture({ wasmPath });
  await texture.decodeTexture2D(data);
  assert.equal(texture.disposeTexture(), undefined);
  await assert.rejects(texture.decodeTexture2D(data), /call `await initTexture\(\)`/);
  await texture.initTexture({ wasmPath });
  const { data: rgba, width } = await texture.decodeTexture2D(data);
  assertGolden(dxt1, { rgba, width });
});

test("after disposeTexture(), decodeImage loads the decoder again", { skip }, async () => {
  assertGolden(dxt1, await texture.decodeImage(dxt1, { wasmPath }));
  texture.disposeTexture();
  // The decoder is gone, and so are its options.
  await assert.rejects(texture.decodeImage(dxt1), /requires wasmPath/);
  assertGolden(dxt5, await texture.decodeImage(dxt5, { wasmPath }));
});

test("disposeTexture() during a load: initTexture() is needed again", { skip }, async () => {
  const loading = texture.initTexture({ wasmPath });
  texture.disposeTexture();
  await loading;
  await assert.rejects(texture.decodeTexture2D(dxt1.reader.read()), /not initialized/);
});

test("disposeTexture() during decodeImage's load: it still decodes", { skip }, async () => {
  const decoding = texture.decodeImage(dxt1, { wasmPath });
  texture.disposeTexture();
  assertGolden(dxt1, await decoding);
});

test("a call waiting for a load that fails tries its own wasmPath", { skip }, async () => {
  const wrong = new URL("./no-such-folder", import.meta.url).href;
  for (const options of [{}, { wasmPath: wrong }]) {
    texture.disposeTexture();
    const [failed, image, next] = await Promise.allSettled([
      texture.decodeImage(dxt1, options),
      texture.decodeImage(dxt5, { wasmPath }),
      texture.images(env, { wasmPath }).next(),
    ]);
    assert.equal(failed.status, "rejected");
    assert.ok(image.status === "fulfilled", "decodeImage took the other call's failure");
    assertGolden(dxt5, image.value);
    assert.equal(next.status, "fulfilled");
  }
});
