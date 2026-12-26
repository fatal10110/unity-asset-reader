// Loading the WASM files in a page, imitated in Node.js by a `location` global. In a file of its own:
// an encoder stays loaded for the rest of the process.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TextureFormat } from "unity-asset-reader";
import { encodeTexture, initAstcEncoder, initEncoder } from "../src/index.js";
import { skip } from "./pictures.js";

for (const [file, init, format] of [
  ["etcpak.js", initEncoder, TextureFormat.ETC2_RGBA8],
  ["astcenc.js", initAstcEncoder, TextureFormat.ASTC_RGB_4x4],
] as const) {
  test(`in a page, wasmPath says where ${file} is, and a failed load can be retried`, {
    skip,
  }, async (t) => {
    const packageRoot = fileURLToPath(new URL("..", import.meta.url));
    const scope = globalThis as { location?: unknown };
    scope.location = { href: pathToFileURL(join(packageRoot, "index.html")).href };
    // A folder with the glue but no .wasm: the glue itself then fails.
    const half = mkdtempSync(join(tmpdir(), "encode-load-"));
    copyFileSync(join(packageRoot, `wasm/${file}`), join(half, file));
    t.after(() => {
      delete scope.location;
      rmSync(half, { recursive: true, force: true });
    });
    t.mock.method(console, "error", () => {}); // the glue logs its failure

    await assert.rejects(
      init({ wasmPath: "nowhere" }),
      new RegExp(`/packages/encode/nowhere/${file}`),
    );
    await assert.rejects(init({ wasmPath: pathToFileURL(half).href }), /cannot load/);
    // Of two calls at once, the good path wins, whatever the other one's was.
    const [bad, good] = await Promise.allSettled([
      init({ wasmPath: "nowhere" }),
      init({ wasmPath: "./wasm/" }),
    ]);
    assert.equal(bad.status, "rejected");
    assert.equal(good.status, "fulfilled");

    const image = { data: new Uint8Array(64), width: 4, height: 4 };
    assert.equal((await encodeTexture(image, format)).length, 16);
    await init({ wasmPath: "nowhere" }); // loaded already: nothing to do
  });
}
