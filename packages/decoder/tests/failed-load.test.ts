// A failed load in Node.js (#415). It runs in a child process, with the package as a consumer
// gets it, because the failure it guards against ends the process. Reads dist/ and wasm/, so it
// needs `npm run build:rollup` and `npm run build:wasm` first.
import { it } from "node:test";
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// No unhandledRejection listener: Node.js then ends the process with exit code 1 on one. The
// timer gives it a turn of the event loop to do so before the retry.
const CALLER = `
import { decode_bc1, initialize } from "texture2ddecoder-wasm";
try {
  await initialize({ locateFile: () => "/nonexistent.wasm" });
  console.log("initialized");
} catch (error) {
  console.log("caught", /nonexistent\\.wasm/.test(error.message));
}
await new Promise((resolve) => setTimeout(resolve, 10));
await initialize();
console.log("decoded", (await decode_bc1(new Uint8Array(8), 4, 4)).length);
`;

it("a caller that catches a missing .wasm keeps running and can retry (#415)", () => {
  const child = spawnSync(
    process.execPath,
    ["--unhandled-rejections=throw", "--input-type=module", "--eval", CALLER],
    // The package can name itself from its own directory.
    { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8" },
  );
  assert.strictEqual(child.stdout, "caught true\ndecoded 64\n", child.stderr);
  assert.strictEqual(child.status, 0, child.stderr);
});
