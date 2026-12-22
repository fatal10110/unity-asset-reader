// Crafted Vulkan programs that used to take seconds, gigabytes or the call
// stack (#377): each ends in a DisassemblyError, quickly. Upstream has no such
// limits, so there is no golden; the fixture goldens (shader.test.ts,
// smolv.test.ts) check that real programs are not refused.

import assert from "node:assert/strict";
import { test } from "node:test";

import { stageWords, subProgramText } from "../src/convert.js";
import { DisassemblyError, StreamReader } from "../src/net.js";
import { decodeSmolv } from "../src/smolv.js";
import { disassemble } from "../src/spirv.js";

/** `ShaderGpuProgramType.SPIRV`. */
const SPIRV = 25;

/** Far above what a refusal takes (tens of milliseconds), far below the old seconds. */
const QUICK_MS = 2000;

/** Little-endian 32-bit words. */
function bytesOf(words: number[]): Uint8Array {
  const bytes = new Uint8Array(words.length * 4);
  const view = new DataView(bytes.buffer);
  words.forEach((w, i) => view.setUint32(i * 4, w >>> 0, true));
  return bytes;
}

/** A SPIR-V 1.0 module of the instructions. */
const module = (...instructions: number[][]): Uint8Array =>
  bytesOf([0x07230203, 0x00010000, 0, 10, 0, ...instructions.flat()]);

/** An instruction: its word count and opcode, then its operands. */
const op = (opcode: number, ...operands: number[]): number[] => [
  ((operands.length + 1) << 16) | opcode,
  ...operands,
];

const typeFloat = op(22, 1, 32); // %1 = OpTypeFloat 32
const undef = (type: number): number[] => op(1, type, 100_000); // OpUndef

/** `depth` types: a float, then pointers, each to the one before. */
const pointers = (depth: number): Uint8Array =>
  module(
    typeFloat,
    ...Array.from({ length: depth - 1 }, (_, i) => op(32, i + 2, 7, i + 1)), // OpTypePointer
    undef(depth),
  );

/** A SMOL-V header of an encoding version and decoded size, then `body`. */
const smolv = (encoding: number, decodedSize: number, body: number[] = []): Uint8Array =>
  new Uint8Array([
    ...bytesOf([0x534d4f4c, (encoding << 24) | 0x00010000, 0, 10, 0, decodedSize]),
    ...body,
  ]);

/** A Vulkan program of one stage, which its table says has `size` bytes. */
function program(stage: Uint8Array, size = stage.length): Uint8Array {
  return new Uint8Array([...bytesOf([0, 12, size]), ...stage]);
}

/** `run` throws a DisassemblyError with `message`, quickly. */
function refuses(run: () => unknown, message: RegExp): void {
  const start = performance.now();
  assert.throws(run, (e) => e instanceof DisassemblyError && message.test(e.message));
  const ms = performance.now() - start;
  assert.ok(ms < QUICK_MS, `took ${ms.toFixed(0)} ms`);
}

test("24 nested structs of two members, 432 bytes, do not print 251,660,143 characters", () => {
  const typeInt = op(21, 1, 32, 1); // %1 = OpTypeInt 32 1
  const structs = Array.from({ length: 24 }, (_, i) => op(30, i + 2, i + 1, i + 1));
  const bytes = module(typeInt, ...structs, undef(25));
  assert.equal(bytes.length, 432);
  refuses(() => disassemble(bytes), /print more than 1076224 characters/);
});

test("a debug name used by every instruction counts towards the text's limit", () => {
  const name = new Array<number>(20_000).fill(0x78787878); // OpName %1 "xxxx..."
  const uses = Array.from({ length: 20_000 }, () => op(254, 1)); // OpReturnValue %1
  refuses(() => disassemble(module(typeFloat, op(5, 1, ...name, 0), ...uses)), /characters/);
});

test("a module of more than 1,032,192 bytes gets no higher limit than 67,108,864 characters", () => {
  const name = op(5, 1, ...new Array<number>(60_000).fill(0x78787878), 0); // OpName %1 "xxxx..."
  const uses = Array.from({ length: 1000 }, () => op(254, 1)); // OpReturnValue %1
  const bytes = module(typeFloat, name, name, name, name, name, ...uses);
  assert.ok(bytes.length > 1_032_192);
  refuses(() => disassemble(bytes), /print more than 67108864 characters/);
});

test("types nest up to 1024 deep; a chain of 20000 pointers is no RangeError", () => {
  assert.match(
    disassemble(pointers(1024)),
    /\nFunction Function .* f32\*{1023} %100000 = OpUndef \n$/,
  );
  refuses(() => disassemble(pointers(1025)), /nests more than 1024 types deep/);
  refuses(() => disassemble(pointers(20_000)), /nests more than 1024 types deep/);
});

for (const encoding of [0, 1]) {
  test(`encoding ${encoding}: a decoded size over 8 times the stage's bytes is not allocated`, () => {
    // 56 bytes of stage: with its table, a 68-byte program.
    const stage = smolv(encoding, 0x7ffffffc, new Array<number>(32).fill(0));
    const code = program(stage);
    assert.equal(code.length, 68);
    const before = process.memoryUsage().arrayBuffers;
    // The size the table gives does not raise the limit past the code's end.
    for (const size of [stage.length, 0x7fffffff]) {
      refuses(() => stageWords(program(stage, size), 12, size), /^Unable to decode SMOL-V shader$/);
    }
    assert.ok(process.memoryUsage().arrayBuffers - before < 2 ** 20);
    const text = subProgramText({ type: SPIRV, keywords: [], localKeywords: undefined, code });
    assert.match(text, /\n\/\/ disassembly error Unable to decode SMOL-V shader\n"$/);
  });
}

test("the densest encoding, a run of member decorations, is under the limit", () => {
  // OpMemberDecorate, target delta 0, 255 members: each a member delta of 1 and Block (2).
  const run = [0x37, 0, 255, ...Array.from({ length: 255 }, () => [1, 2]).flat()];
  const stage = smolv(1, 20 + 255 * 16, run);
  assert.ok(stageWords(program(stage), 12, stage.length).length > 7 * stage.length);
});

test("an encoding 0 stage whose size runs past the code ends where the code does", () => {
  // Upstream's message, but upstream fills the output with made-up instructions first.
  const stage = smolv(0, 8 * 24);
  const output = new Uint8Array(8 * 24);
  refuses(() => decodeSmolv(new StreamReader(stage), 1000, output), /^Memory stream is not/);
  assert.ok(output.subarray(20).every((b) => b === 0));
  refuses(() => stageWords(program(stage, 1000), 12, 1000), /^Memory stream is not expandable\.$/);
});
