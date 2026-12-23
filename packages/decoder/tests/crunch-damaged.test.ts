import assert from "node:assert";
import { dirname, join } from "node:path";
import { beforeEach, describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import { DXT1_CRUNCHED } from "./crunch-file.js";

// Damaged Crunch data (#480). As in dispose.test.ts, each test evaluates its own copy of
// src/index.ts with the real WASM, and a wrapper around WebAssembly.instantiate counts the loads:
// one more says that the unpacker trapped and its module was dropped.

type Decoder = typeof import("../src/index.js");
type Unpacker = "unpack_unity_crunch" | "unpack_crunch";

let instantiations = 0;
const realInstantiate = WebAssembly.instantiate as (
  ...args: unknown[]
) => Promise<WebAssembly.WebAssemblyInstantiatedSource>;
WebAssembly.instantiate = ((...args: unknown[]) => {
  instantiations++;
  return realInstantiate(...args);
}) as typeof WebAssembly.instantiate;

// This package's tests run as CommonJS, so a new copy is one the require cache does not hold.
function freshDecoder(): Decoder {
  const path = require.resolve("../src/index.ts");
  delete require.cache[path];
  return require(path) as Decoder;
}

const samples = new AdmZip(join(dirname(fileURLToPath(import.meta.url)), "samples.zip"));
const sample = (name: string) => new Uint8Array(samples.getEntry(name)!.getData());

const FILES: readonly (readonly [string, Uint8Array, readonly Unpacker[]])[] = [
  ["DXT1", new Uint8Array(DXT1_CRUNCHED), ["unpack_unity_crunch", "unpack_crunch"]],
  ["ETC1", sample("ETC_RGB4Crunched.data"), ["unpack_unity_crunch"]],
  ["ETC2A", sample("ETC2_RGBA8Crunched.data"), ["unpack_unity_crunch"]],
];

/** A copy of `data` with `bytes` written at `offset`. */
function patched(data: Uint8Array, offset: number, ...bytes: number[]): Uint8Array {
  const copy = data.slice();
  copy.set(bytes, offset);
  return copy;
}

/** Header damage: what it is, and the offset and bytes to write. */
const HEADER_DAMAGE: readonly (readonly [string, number, ...number[]])[] = [
  ["no faces", 17, 0],
  ["two faces", 17, 2],
  ["six faces", 17, 6],
  ["no levels", 16, 0],
  ["more levels than a file can have", 16, 17],
  ["width 0", 12, 0, 0],
  ["height 0", 14, 0, 0],
  ["65535 x 65535", 12, 0xff, 0xff, 0xff, 0xff],
  ["an unknown format", 18, 15],
  ["color endpoints past the end", 33, 0xff, 0xff, 0xff],
  ["color endpoints larger than the file", 36, 0xff, 0xff, 0xff],
  ["color endpoints of no bytes", 36, 0, 0, 0],
  ["color selectors past the end", 41, 0xff, 0xff, 0xff],
  ["color selectors larger than the file", 44, 0xff, 0xff, 0xff],
  ["alpha endpoints past the end", 49, 0xff, 0xff, 0xff, 0, 0, 1, 0, 1],
  ["alpha selectors past the end", 49, 0, 0, 94, 0, 0, 1, 0, 1, 0xff, 0xff, 0xff, 0, 0, 1, 0, 1],
  ["tables of no bytes", 65, 0, 0],
  ["tables past the end", 67, 0xff, 0xff, 0xff],
  ["level 0 past the end", 70, 0xff, 0xff, 0xff, 0xff],
];

/** A small seeded generator (mulberry32) of numbers from 0 up to 1. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** `data` with one to three random bytes changed, anywhere, in the header or after the header. */
function mutated(data: Uint8Array, seed: number): Uint8Array {
  const next = random(seed);
  const copy = data.slice();
  const [from, to] = [
    [0, data.length],
    [6, 94],
    [94, data.length],
  ][seed % 3]!;
  for (let n = 1 + Math.floor(next() * 3); n > 0; n--) {
    copy[from! + Math.floor(next() * (to! - from!))] = Math.floor(next() * 256);
  }
  return copy;
}

/** DXT1_CRUNCHED with a byte of the color endpoints' code changed: the unpackers trap on it. */
const TRAPS = patched(new Uint8Array(DXT1_CRUNCHED), 97, 0xff);
const BC1 = new Uint8Array([0x00, 0xf8, 0x1f, 0x00, 0xe4, 0xe4, 0xe4, 0xe4]);

/** Counts what is printed: a failed crnd assertion used to print a line per symbol. */
function countLogs(t: TestContext): () => number {
  const log = t.mock.method(console, "log", () => {});
  const error = t.mock.method(console, "error", () => {});
  return () => log.mock.callCount() + error.mock.callCount();
}

describe("damaged Crunch data (#480)", () => {
  beforeEach(() => {
    instantiations = 0;
  });

  for (const [format, good, unpackers] of FILES) {
    for (const unpacker of unpackers) {
      it(`${unpacker}, ${format}: a header that does not fit the file is null`, async () => {
        const decoder = freshDecoder();
        const want = await decoder[unpacker](good);
        assert.ok(want);
        for (const [damage, offset, ...bytes] of HEADER_DAMAGE) {
          const out = await decoder[unpacker](patched(good, offset, ...bytes));
          assert.strictEqual(out, null, damage);
        }
        assert.strictEqual(await decoder[unpacker](good.subarray(0, 69)), null, "cut header");
        assert.deepStrictEqual(await decoder[unpacker](good), want);
        // All refused before the unpacker ran, so the module is still the first one.
        assert.strictEqual(instantiations, 1);
      });

      it(`${unpacker}, ${format}: random damage is null or blocks`, async (t) => {
        const logs = countLogs(t);
        const decoder = freshDecoder();
        const want = await decoder[unpacker](good);
        const levels = good[16]!;
        let nulls = 0;
        const seeds = 150;
        for (let seed = 0; seed < seeds; seed++) {
          // The good file is called before the damaged one has settled, as Promise.all does.
          const [out, after] = await Promise.all([
            decoder[unpacker](mutated(good, seed), seed % levels),
            decoder[unpacker](good),
          ]);
          assert.ok(out === null || out instanceof Uint8Array, `seed ${seed}`);
          assert.deepStrictEqual(after, want, `the good file after seed ${seed}`);
          if (out === null) nulls++;
        }
        assert.ok(nulls > 0 && nulls < seeds, `${nulls} of ${seeds} are null`);
        assert.ok(instantiations > 1, "no seed trapped");
        assert.strictEqual(logs(), 0);
      });
    }
  }

  it("a level that ends before it starts is null, and the others unpack", async () => {
    const decoder = freshDecoder();
    // Level 2 starts at 0: level 1 ends there, level 2 is as long as the file up to level 3.
    const damaged = patched(new Uint8Array(DXT1_CRUNCHED), 70 + 2 * 4, 0, 0, 0, 0);
    assert.strictEqual(await decoder.unpack_unity_crunch(damaged, 1), null);
    for (const level of [0, 3, 4, 5]) {
      assert.deepStrictEqual(
        await decoder.unpack_unity_crunch(damaged, level),
        await decoder.unpack_unity_crunch(DXT1_CRUNCHED, level),
      );
    }
    assert.strictEqual(instantiations, 1);
  });

  it("a trap drops the module, also for calls already waiting for it", async () => {
    const decoder = freshDecoder();
    // All four wait for the first load.
    const [first, trapped, unpacked, pixels] = await Promise.all([
      decoder.unpack_unity_crunch(DXT1_CRUNCHED),
      decoder.unpack_unity_crunch(TRAPS),
      decoder.unpack_unity_crunch(DXT1_CRUNCHED),
      decoder.decode_bc1(BC1, 4, 4),
    ]);
    assert.strictEqual(trapped, null);
    assert.ok(first);
    assert.deepStrictEqual(unpacked, first);
    assert.strictEqual(pixels?.length, 4 * 4 * 4);
    assert.strictEqual(instantiations, 2);
  });

  it("the module is loaded again with the options of initialize()", async () => {
    const decoder = freshDecoder();
    let located = 0;
    await decoder.initialize({
      locateFile: (path, directory) => {
        located++;
        return directory + path;
      },
    });
    const before = located;
    assert.strictEqual(await decoder.unpack_crunch(TRAPS), null);
    assert.ok(await decoder.unpack_crunch(DXT1_CRUNCHED));
    assert.strictEqual(instantiations, 2);
    assert.ok(before > 0 && located > before);
  });

  it("an argument the binding refuses still rejects, and keeps the module", async () => {
    const decoder = freshDecoder();
    await assert.rejects(decoder.unpack_crunch(DXT1_CRUNCHED, 1n as unknown as number), TypeError);
    assert.ok(await decoder.unpack_crunch(DXT1_CRUNCHED));
    assert.strictEqual(instantiations, 1);
  });
});
