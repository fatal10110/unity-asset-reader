import { beforeEach, describe, it } from "node:test";
import assert from "node:assert";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

// dispose() (#416). Like initialize.test.ts: each test evaluates its own copy of src/index.ts with
// the real WASM, and a wrapper around WebAssembly.instantiate counts the loads. Its browser side is
// in web-worker.test.ts.

type Decoder = typeof import("../src/index.js");

let instantiations = 0;
/** The memory of the last module loaded. */
let memory: WeakRef<WebAssembly.Memory> | undefined;
const realInstantiate = WebAssembly.instantiate as (
  ...args: unknown[]
) => Promise<WebAssembly.WebAssemblyInstantiatedSource>;
WebAssembly.instantiate = (async (...args: unknown[]) => {
  instantiations++;
  const source = await realInstantiate(...args);
  const found = Object.values(source.instance.exports).find(
    (value) => value instanceof WebAssembly.Memory,
  );
  if (found) memory = new WeakRef(found);
  return source;
}) as typeof WebAssembly.instantiate;

// This package's tests run as CommonJS, so a new copy is one the require cache does not hold.
function freshDecoder(): Decoder {
  const path = require.resolve("../src/index.ts");
  delete require.cache[path];
  return require(path) as Decoder;
}

const BLOCK = new Uint8Array(8);
const BLOCK_PIXELS = 4 * 4 * 4;
/** Options that make the load fail. */
const FAILING = {
  locateFile: (): string => {
    throw new Error("no such location");
  },
};

describe("dispose() (#416)", () => {
  beforeEach(() => {
    instantiations = 0;
  });

  it("makes the next decode load a new module", async () => {
    const { decode_bc1, dispose } = freshDecoder();
    const before = await decode_bc1(BLOCK, 4, 4);
    dispose();
    assert.deepStrictEqual(await decode_bc1(BLOCK, 4, 4), before);
    assert.strictEqual(instantiations, 2);
  });

  it("makes the next initialize() load a new module", async () => {
    const { initialize, decode_bc1, dispose } = freshDecoder();
    await initialize();
    dispose();
    await initialize();
    assert.ok(await decode_bc1(BLOCK, 4, 4));
    assert.strictEqual(instantiations, 2);
  });

  it("does nothing without a loaded module", async () => {
    const { decode_bc1, dispose } = freshDecoder();
    dispose();
    dispose();
    assert.strictEqual(instantiations, 0);
    assert.ok(await decode_bc1(BLOCK, 4, 4));
    assert.strictEqual(instantiations, 1);
  });

  it("lets a decode that was already called finish", async () => {
    const { initialize, decode_bc1, dispose } = freshDecoder();
    await initialize();
    const decoding = decode_bc1(BLOCK, 4, 4);
    dispose();
    assert.strictEqual((await decoding)?.length, BLOCK_PIXELS);
    assert.strictEqual(instantiations, 1);
  });

  it("during a load, lets the waiting calls finish and does not keep the module", async () => {
    const { initialize, decode_bc1, dispose } = freshDecoder();
    const waiting = [initialize(), decode_bc1(BLOCK, 4, 4), decode_bc1(BLOCK, 4, 4)] as const;
    dispose();
    const [, ...results] = await Promise.all(waiting);
    for (const result of results) assert.strictEqual(result?.length, BLOCK_PIXELS);
    assert.strictEqual(instantiations, 1);

    assert.ok(await decode_bc1(BLOCK, 4, 4));
    assert.strictEqual(instantiations, 2);
  });

  it("during a load, does not mix it with the load of a later call", async () => {
    const { decode_bc1, dispose } = freshDecoder();
    const before = decode_bc1(BLOCK, 4, 4);
    dispose();
    const after = decode_bc1(BLOCK, 4, 4);
    assert.ok(await before);
    assert.ok(await after);
    assert.strictEqual(instantiations, 2);
    // The later call's module is the one kept.
    assert.ok(await decode_bc1(BLOCK, 4, 4));
    assert.strictEqual(instantiations, 2);
  });

  it("during a load that fails, does not keep the module a waiting call loads", async () => {
    const { initialize, decode_bc1, dispose } = freshDecoder();
    const failing = assert.rejects(initialize(FAILING), /no such location/);
    const waiting = decode_bc1(BLOCK, 4, 4);
    dispose();
    await failing;
    assert.ok(await waiting);
    assert.strictEqual(instantiations, 1);

    assert.ok(await decode_bc1(BLOCK, 4, 4));
    assert.strictEqual(instantiations, 2);
  });

  it("lets the WASM memory be garbage collected", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const collect = async (): Promise<void> => {
      // A WeakRef keeps its target until the end of the current task.
      await new Promise((resolve) => setImmediate(resolve));
      gc();
    };
    const { decode_bc1, dispose } = freshDecoder();
    memory = undefined;
    await decode_bc1(BLOCK, 4, 4);
    await collect();
    assert.ok(memory, "the WASM memory was not seen");
    const ref = memory as WeakRef<WebAssembly.Memory>;
    assert.ok(ref.deref(), "the loaded module lost its memory");
    dispose();
    await collect();
    assert.strictEqual(ref.deref(), undefined);
  });

  it("is in the default export too", () => {
    const decoder = freshDecoder();
    assert.strictEqual(decoder.default.dispose, decoder.dispose);
  });
});
