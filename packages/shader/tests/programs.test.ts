// shaderPrograms and shaderToText's onError (#390). What a program's text and
// SPIR-V are is checked against the goldens AssetStudio and smol-v wrote
// (fixtures/assetstudio-export-goldens.json, R12): shaderToText's default
// output is byte-identical to them (shader.test.ts), so a program's text must
// be in it; what is left out is checked against the same shader without it.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ClassID,
  CorruptError,
  decompressLz4,
  load,
  UnsupportedError,
  type Failure,
  type ObjectReader,
  type OnError,
  type Shader,
} from "unity-asset-reader";

import { loadFixture, sha256 } from "../../../fixtures/helpers.js";
import { shaderPrograms, shaderToText, type ShaderProgram } from "../src/index.js";

interface ExportEntry {
  class: string;
  shader?: { size: number; sha256: string; spirv?: Record<string, { sha256?: string }> };
}

const GOLDENS = new URL("../../../fixtures/assetstudio-export-goldens.json", import.meta.url);
const goldens = JSON.parse(readFileSync(GOLDENS, "utf8")) as {
  fixtures: Record<string, Record<string, Record<string, ExportEntry>>>;
};

/** Every fixture Shader the export goldens list. */
const SHADERS = Object.entries(goldens.fixtures).flatMap(([fixture, files]) =>
  Object.entries(files).flatMap(([file, objects]) =>
    Object.entries(objects)
      .filter(([, entry]) => entry.class === "Shader")
      .map(([pathId, entry]) => ({ fixture, file, pathId: BigInt(pathId), entry })),
  ),
);
const WINDOWS = SHADERS.filter((s) => s.fixture.endsWith("/windows"));
const WITH_TEXT = SHADERS.filter((s) => s.entry.shader);

function reader({ fixture, file, pathId }: (typeof SHADERS)[number]): ObjectReader {
  const env = load([{ name: fixture, data: loadFixture(fixture) }]);
  const found = env.objects.find((o) => o.fileName === file && o.pathId === pathId);
  assert.equal(found?.type, ClassID.Shader, `${fixture} ${pathId}`);
  return found!;
}

/** A fixture's `UAR/ShaderFixture` or `UAR/ShaderFixtureSecond`. */
function named(fixture: string, name: string): ObjectReader {
  const found = SHADERS.filter((s) => s.fixture === fixture)
    .map(reader)
    .find((r) => r.read<Shader>().m_ParsedForm.m_Name === name);
  assert.ok(found, `${fixture}: ${name}`);
  return found;
}

const at = (s: (typeof SHADERS)[number]): string => `${s.fixture} Shader ${s.pathId}`;
const count = (text: string, part: string): number => text.split(part).length - 1;
const isDirect3D = (error: unknown): boolean =>
  error instanceof UnsupportedError &&
  error.kind === "shader program type" &&
  /^DX11/.test(String(error.found));

const ANDROID = "editor/2020.3.30f1/shader/lz4/android";
const SECOND = "UAR/ShaderFixtureSecond";

/** A shader with the platforms and sub-shaders of both, `a`'s first. */
function merge(a: Shader, b: Shader): Shader {
  const compressedBlob = new Uint8Array(a.compressedBlob.length + b.compressedBlob.length);
  compressedBlob.set(a.compressedBlob);
  compressedBlob.set(b.compressedBlob, a.compressedBlob.length);
  const moved = (offset: number | number[]): number | number[] =>
    Array.isArray(offset)
      ? offset.map((o) => o + a.compressedBlob.length)
      : offset + a.compressedBlob.length;
  return {
    ...a,
    platforms: [...a.platforms, ...b.platforms],
    offsets: [
      ...a.offsets,
      ...(b.offsets as (number | number[])[]).map(moved),
    ] as Shader["offsets"],
    compressedLengths: [
      ...a.compressedLengths,
      ...b.compressedLengths,
    ] as Shader["compressedLengths"],
    decompressedLengths: [
      ...a.decompressedLengths,
      ...b.decompressedLengths,
    ] as Shader["decompressedLengths"],
    compressedBlob,
    m_ParsedForm: {
      ...a.m_ParsedForm,
      m_SubShaders: [...a.m_ParsedForm.m_SubShaders, ...b.m_ParsedForm.m_SubShaders],
    },
  };
}

/** An LZ4 block of literals only. */
function lz4Literals(bytes: Uint8Array): Uint8Array {
  const rest = bytes.length - 15;
  assert.ok(rest >= 0);
  const extra = [...Array<number>(Math.floor(rest / 255)).fill(255), rest % 255];
  return new Uint8Array([0xf0, ...extra, ...bytes]);
}

/** A shader with the first segment of its `i`-th platform's programs edited, decompressed. */
function editBlob(shader: Shader, i: number, edit: (bytes: Uint8Array) => void): Shader {
  const offset = (shader.offsets[i] as number[])[0]!;
  const packed = (shader.compressedLengths[i] as number[])[0]!;
  const size = (shader.decompressedLengths[i] as number[])[0]!;
  const bytes = decompressLz4(shader.compressedBlob.subarray(offset, offset + packed), size);
  edit(bytes);
  const block = lz4Literals(bytes);
  const change = (list: Shader["offsets"], value: number): Shader["offsets"] =>
    (list as number[][]).map((v, k) => (k === i ? [value, ...v.slice(1)] : v));
  return {
    ...shader,
    compressedBlob: new Uint8Array([...shader.compressedBlob, ...block]),
    offsets: change(shader.offsets, shader.compressedBlob.length),
    compressedLengths: change(shader.compressedLengths, block.length),
  };
}

/** A shader whose `i`-th platform has the program of a blob index start at the segment's end. */
function damageEntry(shader: Shader, i: number, blobIndex: number): Shader {
  return editBlob(shader, i, (bytes) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // A count, then each entry's offset, length and segment.
    const entry = 4 + 12 * blobIndex;
    assert.ok(blobIndex < view.getInt32(0, true));
    assert.equal(view.getInt32(entry + 8, true), 0);
    view.setInt32(entry, bytes.length, true);
  });
}

test("every windows fixture shader lists its programs and marks the Direct3D ones unsupported", () => {
  assert.ok(WINDOWS.length > 0);
  for (const s of WINDOWS) {
    const programs = shaderPrograms(reader(s));
    assert.ok(programs.length >= 2, at(s));
    assert.deepEqual([...new Set(programs.map((p) => p.stage))].slice(0, 2), ["vp", "fp"], at(s));
    for (const p of programs) {
      assert.equal(p.platform, "d3d11", at(s));
      assert.equal(p.kind, "direct3d", at(s));
      assert.match(p.type, /^DX11(Vertex|Pixel|Geometry)SM[45]0$/, at(s));
      assert.ok(isDirect3D(p.error), at(s));
      assert.equal(p.text, undefined, at(s));
      // Its bytecode is there: a DXBC container, after Unity's own header.
      assert.ok(Buffer.from(p.code!).includes("DXBC"), at(s));
    }
  }
});

test("a windows shader built for Vulkan too gives the Vulkan programs and marks the Direct3D ones", () => {
  const d3d = named("editor/2020.3.30f1/shader/lz4/windows", SECOND).read<Shader>();
  const gl = named(ANDROID, SECOND).read<Shader>();
  const both = merge(d3d, gl);
  const readable = shaderPrograms(gl);
  assert.ok(readable.some((p) => p.kind === "spirv"));

  const programs = shaderPrograms(both);
  const subShaders = d3d.m_ParsedForm.m_SubShaders.length;
  assert.deepEqual(
    programs.filter((p) => !p.error),
    readable.map((p) => ({ ...p, subShader: p.subShader + subShaders })),
  );
  const refused = programs.filter((p) => p.error);
  assert.equal(refused.length, shaderPrograms(d3d).length);
  assert.ok(refused.every((p) => p.platform === "d3d11" && isDirect3D(p.error)));

  // The text: AssetStudio's failure by default, the readable programs under "skip".
  assert.throws(() => shaderToText(both), isDirect3D);
  const text = shaderToText(both, { onError: "skip" });
  assert.equal(count(text, 'SubProgram "'), readable.length);
  assert.ok(!text.includes('SubProgram "d3d11'));
  for (const p of readable) assert.ok(text.includes(p.text!));
});

for (const s of WITH_TEXT) {
  test(`${at(s)}: shaderPrograms gives the programs of the golden text, in its order`, () => {
    const object = reader(s);
    const text = shaderToText(object);
    assert.equal(sha256(new TextEncoder().encode(text)), s.entry.shader!.sha256);
    assert.equal(shaderToText(object, { onError: () => assert.fail() }), text);

    const programs = shaderPrograms(object);
    assert.equal(programs.length, count(text, '\nSubProgram "'));
    let position = 0;
    for (const p of programs) {
      const start = text.indexOf(`\nSubProgram "${p.platform} `, position);
      assert.ok(start >= 0, `${p.platform} ${p.type}`);
      assert.equal(p.error, undefined);
      // The program starts with a quote at the start of a line, then its hash line.
      const quote = text.indexOf('\n"', start);
      const head = text.slice(start, quote);
      position = p.code!.length > 0 ? text.indexOf("\n", quote + 1) + 1 : quote + 2;
      assert.ok(text.startsWith(`${p.text!}"\n}`, position), `${p.platform} ${p.type}`);
      const quoted = (list: string[]) => list.map((k) => `"${k}" `).join("");
      if (p.keywords.length > 0) assert.ok(head.includes(`\nKeywords { ${quoted(p.keywords)}}`));
      else assert.ok(!head.includes("\nKeywords"));
      if (p.localKeywords.length > 0) {
        assert.ok(head.includes(`Local Keywords { ${quoted(p.localKeywords)}}`));
      }
    }

    // The SPIR-V modules are the oracle's.
    const modules = programs.flatMap((p) => p.spirv ?? []).map(sha256);
    const expected = Object.values(s.entry.shader!.spirv ?? {}).map((stage) => stage.sha256);
    assert.deepEqual([...new Set(modules)].sort(), [...new Set(expected)].sort());
    assert.ok(programs.every((p) => (p.kind === "spirv") === (p.spirv !== undefined)));
  });
}

for (const platform of ["android", "ios"]) {
  test(`6000.3 ${platform}: an Int property is left out and reported, the programs are written`, () => {
    const object = named(`editor/6000.3.26f1/shader/lz4/${platform}`, "UAR/ShaderFixture");
    const shader = object.read<Shader>();
    const props = shader.m_ParsedForm.m_PropInfo.m_Props;
    const index = props.findIndex((p) => p.m_Name === "_Count");
    assert.equal(props[index]!.m_Type, 5);
    // The oracle for the rest: the default text of the shader without the property.
    const m_PropInfo = { m_Props: props.filter((_, i) => i !== index) };
    const expected = shaderToText({
      ...shader,
      m_ParsedForm: { ...shader.m_ParsedForm, m_PropInfo },
    });

    const failures: Failure[] = [];
    const text = shaderToText(object, { onError: (failure) => failures.push(failure) });
    assert.equal(text, expected);
    assert.ok(text.includes('SubProgram "'));
    assert.equal(failures.length, 1);
    const { where, error } = failures[0]!;
    assert.deepEqual(where, {
      file: object.fileName,
      pathId: object.pathId,
      part: { kind: "property", index },
    });
    assert.ok(error instanceof UnsupportedError && error.found === "Int");
    assert.throws(() => shaderToText(object), { name: error.name, message: error.message });

    assert.equal(shaderToText(object, { onError: "skip" }), expected);
    // A Shader alone does not say which object it is.
    shaderToText(shader, {
      onError: (failure) => assert.deepEqual(failure.where, { part: { kind: "property", index } }),
    });
  });
}

test("a program left out is reported by its index in shaderPrograms", () => {
  const object = named("editor/2019.4.41f2/shader/lz4/windows", SECOND);
  const failures: Failure[] = [];
  const text = shaderToText(object, { onError: (failure) => failures.push(failure) });
  const programs = shaderPrograms(object);
  assert.deepEqual(
    failures.map((f) => f.where.part),
    programs.map((_, index) => ({ kind: "program", index })),
  );
  failures.forEach((f, i) => assert.equal(f.error.message, programs[i]!.error!.message));
  // The ShaderLab around them stays.
  assert.match(text, /Program "vp" \{\n\}\nProgram "fp" \{\n\}\n/);
  assert.ok(!text.includes("SubProgram"));
});

test("a program with damaged bytes fails alone, with the error the default throws", () => {
  const shader = named(ANDROID, SECOND).read<Shader>();
  const all = shaderPrograms(shader);
  const first = all.findIndex((p) => p.kind === "spirv");
  assert.equal(all[first]!.stage, "vp");
  const { m_SubPrograms } = shader.m_ParsedForm.m_SubShaders[0]!.m_Passes[0]!.progVertex;
  const { m_BlobIndex } = m_SubPrograms.find((v) => v.m_GpuProgramType === 25)!;
  const changed = damageEntry(shader, shader.platforms.indexOf(18), m_BlobIndex);

  let thrown: Error | undefined;
  assert.throws(
    () => shaderToText(changed),
    (error: Error) => {
      thrown = error;
      return error instanceof CorruptError && /past the end/.test(error.message);
    },
  );
  const failures: Failure[] = [];
  const text = shaderToText(changed, { onError: (failure) => failures.push(failure) });
  const programs = shaderPrograms(changed);
  assert.equal(programs.length, all.length);
  // The hardware tiers of one variant share its program.
  const damaged = all.flatMap((p, index) =>
    p.kind === "spirv" && p.code!.byteOffset === all[first]!.code!.byteOffset ? [index] : [],
  );
  assert.ok(damaged.length > 0 && damaged.length < all.length);
  programs.forEach((p, index) => {
    if (!damaged.includes(index)) return assert.deepEqual(p, all[index]);
    assert.ok(p.error instanceof CorruptError);
    assert.equal(p.error.message, thrown!.message);
    assert.equal(p.code, undefined);
    assert.equal(p.text, undefined);
  });
  assert.deepEqual(
    failures.map(({ where, error }) => ({ where, message: error.message })),
    damaged.map((index) => ({
      where: { part: { kind: "program", index } },
      message: thrown!.message,
    })),
  );
  assert.equal(count(text, 'SubProgram "'), all.length - damaged.length);
});

for (const [what, fixture, breakProgram] of [
  [
    "a blob index that names no program",
    ANDROID,
    (shader: Shader): Shader => {
      const m_ParsedForm = structuredClone(shader.m_ParsedForm);
      const { progVertex } = m_ParsedForm.m_SubShaders[0]!.m_Passes[0]!;
      progVertex.m_SubPrograms[0]!.m_BlobIndex = 9999;
      return { ...shader, m_ParsedForm };
    },
  ],
  [
    "damaged bytes",
    ANDROID,
    (shader: Shader): Shader => {
      const { progVertex } = shader.m_ParsedForm.m_SubShaders[0]!.m_Passes[0]!;
      return damageEntry(shader, 0, progVertex.m_SubPrograms[0]!.m_BlobIndex);
    },
  ],
  [
    "damaged bytes, in m_PlayerSubPrograms",
    "editor/6000.3.26f1/shader/lz4/android",
    (shader: Shader): Shader => {
      const { progVertex } = shader.m_ParsedForm.m_SubShaders[0]!.m_Passes[0]!;
      return damageEntry(shader, 0, progVertex.m_PlayerSubPrograms!.flat()[0]!.m_BlobIndex);
    },
  ],
] as const) {
  test(`an unknown platform and ${what}: the error is the one the default throws`, () => {
    const shader = named(fixture, SECOND).read<Shader>();
    assert.notEqual(shaderPrograms(shader)[0]!.platform, "vulkan");
    // NaCl (6) in place of GLES3Plus.
    const changed = breakProgram({ ...shader, platforms: [6, ...shader.platforms.slice(1)] });
    let message = "";
    assert.throws(
      () => shaderToText(changed),
      (error: Error) => {
        message = error.message;
        return true;
      },
    );
    const failures: Failure[] = [];
    shaderToText(changed, { onError: (failure) => failures.push(failure) });
    assert.deepEqual(failures[0]!.where.part, { kind: "program", index: 0 });
    assert.equal(failures[0]!.error.message, message);
    assert.equal(shaderPrograms(changed)[0]!.error!.message, message);
  });
}

test("a blob index that names no program is one failure; a damaged blob throws in every mode", () => {
  const shader = named(ANDROID, SECOND).read<Shader>();
  const all = shaderPrograms(shader);
  // The first variant names an entry the blob does not have.
  const damaged = structuredClone(shader.m_ParsedForm);
  const pass = damaged.m_SubShaders[0]!.m_Passes[0]!;
  pass.progVertex.m_SubPrograms[0]!.m_BlobIndex = 9999;
  const changed: Shader = { ...shader, m_ParsedForm: damaged };
  assert.throws(() => shaderToText(changed), CorruptError);
  const programs = shaderPrograms(changed);
  assert.equal(programs.length, all.length);
  assert.ok(programs[0]!.error instanceof CorruptError);
  assert.equal(programs[0]!.code, undefined);
  assert.deepEqual(programs[0]!.keywords, []);
  assert.equal(programs[0]!.type, all[0]!.type);
  assert.deepEqual(programs.slice(1), all.slice(1));
  const text = shaderToText(changed, { onError: "skip" });
  assert.equal(count(text, 'SubProgram "'), all.length - 1);

  const compressedBlob = shader.compressedBlob.subarray(0, shader.compressedBlob.length - 10);
  const cut: Shader = { ...shader, compressedBlob };
  assert.throws(() => shaderToText(cut, { onError: "skip" }), CorruptError);
  assert.throws(() => shaderPrograms(cut), CorruptError);
});

test("an unknown platform fails only the programs no other platform runs", () => {
  const shader = named(ANDROID, SECOND).read<Shader>();
  const [first, ...rest] = shader.platforms;
  const all = shaderPrograms(shader);
  const names = [...new Set(all.map((p) => p.platform))];
  assert.equal(names.length, 2);
  assert.equal(rest.length, 1);
  assert.equal(first, 9);
  // NaCl (6) in place of GLES3Plus.
  const changed: Shader = { ...shader, platforms: [6, ...rest] };
  const programs = shaderPrograms(changed);
  assert.equal(programs.length, all.length);
  programs.forEach((p: ShaderProgram, i) => {
    if (all[i]!.platform === "vulkan") return assert.deepEqual(p, all[i]);
    assert.equal(p.platform, "glesdesktop");
    assert.ok(p.error instanceof UnsupportedError && p.error.found === "NaCl");
    assert.deepEqual(p.code, all[i]!.code);
  });
  const text = shaderToText(changed, { onError: "skip" });
  assert.equal(
    count(text, 'SubProgram "vulkan'),
    all.filter((p) => p.platform === "vulkan").length,
  );
  assert.equal(count(text, 'SubProgram "'), count(text, 'SubProgram "vulkan'));
});

test("SPIR-V that does not decode has AssetStudio's message as its error, and is not left out", () => {
  const shader = named(ANDROID, SECOND).read<Shader>();
  const all = shaderPrograms(shader);
  const broken = all.findIndex((p) => p.kind === "spirv");
  // The magic of that program's first module zeroed, in the Vulkan part of the blob.
  const code = all[broken]!.code!;
  const changed = editBlob(shader, shader.platforms.indexOf(18), (bytes) => {
    const start = Buffer.from(bytes).indexOf(code);
    assert.ok(start >= 0);
    const first = new DataView(code.buffer, code.byteOffset).getInt32(4, true);
    bytes.fill(0, start + first, start + first + 4);
  });

  const program = shaderPrograms(changed)[broken]!;
  assert.equal(program.error?.name, "DisassemblyError");
  assert.equal(program.error?.message, "Unable to decode SMOL-V shader");
  assert.equal(program.text, undefined);
  assert.equal(program.spirv, undefined);
  assert.equal(program.code!.length, code.length);
  // AssetStudio writes the message into the text: nothing fails, nothing is reported.
  const text = shaderToText(changed, { onError: () => assert.fail() });
  assert.equal(text, shaderToText(changed));
  // One per hardware tier: they share the program.
  const tiers = all.filter((p) => p.code!.byteOffset === code.byteOffset && p.kind === "spirv");
  assert.equal(count(text, "// disassembly error Unable to decode SMOL-V shader\n"), tiers.length);
});

test("onError: what the callback throws comes out, and another value is a TypeError", () => {
  const object = named("editor/2020.3.30f1/shader/lz4/windows", SECOND);
  const stop = new Error("stop");
  let calls = 0;
  const onError = (): void => {
    calls++;
    throw stop;
  };
  assert.throws(
    () => shaderToText(object, { onError }),
    (error) => error === stop,
  );
  assert.equal(calls, 1);
  assert.throws(() => shaderToText(object, { onError: "ignore" as unknown as OnError }), {
    name: "TypeError",
    message: 'shaderToText: onError must be "throw", "skip" or a function, got ignore',
  });
  assert.throws(() => shaderToText(object, { onError: "throw" }), isDirect3D);
});
