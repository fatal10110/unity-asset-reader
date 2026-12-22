import { beforeEach, describe, it } from "node:test";
import assert from "node:assert";

// Concurrent first calls (#387). Each test evaluates its own copy of src/index.ts, so it starts with
// nothing loaded. The WASM is the real one; a wrapper around WebAssembly.instantiate, which the
// glue calls in Node.js, counts the loads.

type Decoder = typeof import("../src/index.js");

let instantiations = 0;
const realInstantiate = WebAssembly.instantiate;
WebAssembly.instantiate = ((...args: Parameters<typeof realInstantiate>) => {
  instantiations++;
  return realInstantiate(...args);
}) as typeof realInstantiate;

// This package's tests run as CommonJS, so a new copy is one the require cache does not hold.
function freshDecoder(): Decoder {
  const path = require.resolve("../src/index.ts");
  delete require.cache[path];
  return require(path) as Decoder;
}

const BLOCK = new Uint8Array(8);
/** Options that make the load fail. */
const FAILING = {
  locateFile: (): string => {
    throw new Error("no such location");
  },
};

describe("initialize() called concurrently (#387)", () => {
  beforeEach(() => {
    instantiations = 0;
  });

  it("concurrent first decodes instantiate the module once", async () => {
    const { decode_bc1 } = freshDecoder();
    const results = await Promise.all([1, 2, 3, 4].map(() => decode_bc1(BLOCK, 4, 4)));
    for (const result of results) assert.strictEqual(result?.length, 4 * 4 * 4);
    assert.strictEqual(instantiations, 1);
  });

  it("a failing call does not fail or unload the calls beside it", async () => {
    const { initialize, decode_bc1 } = freshDecoder();
    const [failed, ...others] = await Promise.allSettled([
      initialize(FAILING),
      initialize(),
      decode_bc1(BLOCK, 4, 4),
    ]);
    assert.strictEqual(failed.status, "rejected");
    assert.deepStrictEqual(
      others.map((other) => other.status),
      ["fulfilled", "fulfilled"],
    );
    assert.ok(await decode_bc1(BLOCK, 4, 4));
    assert.strictEqual(instantiations, 1);
  });

  it("a failing call after a successful one keeps the module", async () => {
    const { initialize, decode_bc1 } = freshDecoder();
    await Promise.allSettled([initialize(), initialize(FAILING)]);
    assert.ok(await decode_bc1(BLOCK, 4, 4));
    assert.strictEqual(instantiations, 1);
  });

  it("can be retried after a failure", async () => {
    const { initialize, decode_bc1 } = freshDecoder();
    await assert.rejects(initialize(FAILING), /no such location/);
    await initialize();
    assert.ok(await decode_bc1(BLOCK, 4, 4));
    assert.strictEqual(instantiations, 1);
  });
});
