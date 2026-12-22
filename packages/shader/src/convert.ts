// Ported from AssetStudio.Utility/ShaderConverter.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio.Utility/SpirVShaderConverter.cs (MIT, © Perfare / RazTools / Razviar)

import {
  CorruptError,
  decompressLz4,
  formatSingle,
  formatSingleInvariant,
  UnsupportedError,
  type ObjectReader,
  type OnError,
  type SerializedPass,
  type SerializedProgram,
  type SerializedProperty,
  type SerializedShaderFloatValue,
  type SerializedShaderRTBlendState,
  type SerializedShaderState,
  type SerializedStencilOp,
  type SerializedSubProgram,
  type SerializedSubShader,
  type SerializedTagMap,
  type Shader,
} from "unity-asset-reader";
import { decodeUtf8, DisassemblyError, StreamReader } from "./net.js";
import {
  decodedBufferSize,
  decodeSmolv,
  decodeSmolvV1,
  HEADER_SIZE,
  MAX_EXPANSION,
} from "./smolv.js";
import { disassemble } from "./spirv.js";

/** AssetStudio's `ShaderCompilerPlatform`, the values of `Shader.platforms`. */
const Platform = {
  GL: 0,
  D3D9: 1,
  Xbox360: 2,
  PS3: 3,
  D3D11: 4,
  GLES20: 5,
  NaCl: 6,
  Flash: 7,
  D3D11_9x: 8,
  GLES3Plus: 9,
  PSP2: 10,
  PS4: 11,
  XboxOne: 12,
  PSM: 13,
  Metal: 14,
  OpenGLCore: 15,
  N3DS: 16,
  WiiU: 17,
  Vulkan: 18,
  Switch: 19,
  XboxOneD3D12: 20,
  GameCoreXboxOne: 21,
  GameCoreScarlett: 22,
  PS5: 23,
  PS5NGGC: 24,
} as const;

/** AssetStudio's `ShaderGpuProgramType`, by value: a sub-program's `m_GpuProgramType`. */
const PROGRAM_TYPES = [
  "Unknown",
  "GLLegacy",
  "GLES31AEP",
  "GLES31",
  "GLES3",
  "GLES",
  "GLCore32",
  "GLCore41",
  "GLCore43",
  "DX9VertexSM20",
  "DX9VertexSM30",
  "DX9PixelSM20",
  "DX9PixelSM30",
  "DX10Level9Vertex",
  "DX10Level9Pixel",
  "DX11VertexSM40",
  "DX11VertexSM50",
  "DX11PixelSM40",
  "DX11PixelSM50",
  "DX11GeometrySM40",
  "DX11GeometrySM50",
  "DX11HullSM50",
  "DX11DomainSM50",
  "MetalVS",
  "MetalFS",
  "SPIRV",
  "ConsoleVS",
  "ConsoleFS",
  "ConsoleHS",
  "ConsoleDS",
  "ConsoleGS",
  "RayTracing",
  "PS5NGGC",
] as const;

/** `ShaderGpuProgramType`'s name, or the number for a value it does not name. */
const programTypeName = (type: number): string => PROGRAM_TYPES[type] ?? String(type);

const HEADER =
  "//////////////////////////////////////////\n" +
  "//\n" +
  "// NOTE: This is *not* a valid shader file\n" +
  "//\n" +
  "///////////////////////////////////////////\n";

/** Options of {@link shaderToText}. */
export interface ShaderToTextOptions {
  /**
   * What to do with a program or a property that cannot be written: a Direct3D
   * program, a program of a platform AssetStudio does not know, one whose
   * bytes are damaged, an `Int` property. `"throw"` by default.
   *
   * What is left out is the program's whole `SubProgram` block, or the
   * property's line; the rest of the text does not change. It is reported with
   * `where.part` `{ kind: "program", index }`, the index in what
   * {@link shaderPrograms} returns, or `{ kind: "property", index }`, the index
   * in `m_ParsedForm.m_PropInfo.m_Props`. `where.file` and `where.pathId` are
   * there when `shaderToText` was given the object's reader.
   */
  onError?: OnError;
}

/**
 * Turn a `Shader` into the inspection text AssetStudio's
 * `ShaderConverter.Convert()` writes (its `.shader` export), byte for byte:
 * a "not a valid shader file" banner, then the ShaderLab as Unity parsed it
 * (properties, sub-shaders, passes, render state, tags) with each pass's
 * compiled programs in it, per stage and variant, under the platform's name:
 *
 * - OpenGL, OpenGL ES and OpenGL Core: the GLSL source as stored, after a
 *   `// hash:` line;
 * - Metal: the Metal source, after the hash line;
 * - Vulkan: the SPIR-V of each stage, decoded from SMOL-V and disassembled
 *   as CSspv does, after the hash line; where AssetStudio fails to decode or
 *   disassemble it, the `// disassembly error <message>` line it writes then;
 * - console platforms: the program bytes as UTF-8; other program types: a
 *   line saying AssetStudio does not disassemble them.
 *
 * Lines end with `\n`; the text has no final newline. Encode it as UTF-8
 * (`TextEncoder`) for the file AssetStudio writes.
 *
 * Unity 2019.1 and later, as `obj.read()` reads them. A shader built by Unity
 * 2021.3.10, 2022.1.13, 2022.2 or later lists its variants in
 * `m_PlayerSubPrograms`, which AssetStudio's converter does not read: each
 * distinct blob index and program type there is written as one `SubProgram`,
 * without a `hw_tier`, after the variants of `m_SubPrograms` (plan section 5,
 * revision 2026-11-08a). Their parameters (`m_ParameterBlobIndices`) are not
 * written, as AssetStudio writes no `m_Parameters`.
 *
 * @param shader a Shader as `obj.read()` gives it, or its reader
 *   (`asset.reader`), which is then read
 * @param options `onError`
 * @returns the text
 * @throws {TypeError} for an `onError` that is not `"throw"`, `"skip"` or a function
 * @throws {UnsupportedError} for a Direct3D program (DX9, DX10 level 9,
 *   DX11), which AssetStudio turns into text with Windows' D3DCompiler or
 *   HLSLDecompiler; for a property of
 *   type `Int` (5, Unity 2021.1+ `Integer`), on which AssetStudio fails too;
 *   for a platform AssetStudio does not know (NaCl, Flash, PSM, or a value it
 *   has no name for)
 * @throws {CorruptError} when a platform's blob does not decompress to its
 *   size, or a program's entry or bytes run past the blob. Under `"skip"` or
 *   a function only the first, which is not one program's own
 * @example
 * const text = shaderToText(env.objects.find((o) => o.type === ClassID.Shader)!.read<Shader>());
 * @example
 * const readable = shaderToText(asset.reader, {
 *   onError: ({ where, error }) => console.warn(where.part, error.message),
 * });
 */
export function shaderToText(
  shader: Shader | ObjectReader,
  options: ShaderToTextOptions = {},
): string {
  const skip = skipper(shader, options.onError);
  const parsed = parsedShader(shader);
  const form = parsed.m_ParsedForm;
  const context: Context = { ...compiledPrograms(parsed, skip !== undefined), skip, next: 0 };
  let out = `Shader "${form.m_Name}" {\n`;
  out += propertiesText(form.m_PropInfo.m_Props, skip);
  for (const subShader of form.m_SubShaders) out += subShaderText(subShader, context);
  if (form.m_FallbackName) out += `Fallback "${form.m_FallbackName}"\n`;
  if (form.m_CustomEditorName) out += `CustomEditor "${form.m_CustomEditorName}"\n`;
  out += "}";
  return HEADER + out;
}

/**
 * A pass's program stage, as the text names it: vertex, fragment, geometry,
 * hull, domain, ray tracing.
 */
export type ShaderStage = "vp" | "fp" | "gp" | "hp" | "dp" | "rtp";

/**
 * What a compiled program is: GLSL source, Metal source, SPIR-V, Direct3D
 * bytecode, a console platform's program, or a type AssetStudio does not
 * disassemble (`"other"`).
 */
export type ShaderProgramKind = "glsl" | "metal" | "spirv" | "direct3d" | "console" | "other";

/** One compiled program of a shader, as {@link shaderPrograms} lists it. */
export interface ShaderProgram {
  /** The index of its sub-shader in `m_ParsedForm.m_SubShaders`. */
  subShader: number;
  /** The index of its pass in the sub-shader's `m_Passes`. */
  pass: number;
  stage: ShaderStage;
  /** The graphics API, as the text names it: `"gles3"`, `"vulkan"`, `"metal"`, `"d3d11"`, ... */
  platform: string;
  /** Unity's hardware tier of the variant (`m_ShaderHardwareTier`). */
  tier: number;
  /** The name of its `ShaderGpuProgramType` (`"GLES3"`, `"DX11VertexSM40"`), or its number. */
  type: string;
  kind: ShaderProgramKind;
  /** The variant's keywords; empty when the program could not be read. */
  keywords: string[];
  /** Its local keywords, which Unity 2019.1 to 2021.1 lists apart; else empty. */
  localKeywords: string[];
  /**
   * The program's bytes as Unity stores them, a view of the decompressed blob;
   * absent when they could not be read.
   */
  code?: Uint8Array;
  /**
   * The program as the text has it, without keywords and `// hash:` line: its
   * source, or for SPIR-V the disassembly of its modules. Absent when there is
   * an `error`.
   */
  text?: string;
  /**
   * For SPIR-V, the modules `code` holds, decoded from SMOL-V: none when it is
   * empty (Unity 2019.4 stores a pass's modules with its vertex program).
   * Absent when one does not decode.
   */
  spirv?: Uint8Array[];
  /**
   * Why there is no `text`: an `UnsupportedError` for a Direct3D program, a
   * type or a platform AssetStudio does not write, a `CorruptError` for damaged
   * bytes, an `Error` named `"DisassemblyError"` for SPIR-V that cannot be
   * decoded or disassembled.
   */
  error?: Error;
}

/**
 * The compiled programs of a `Shader`, in the order {@link shaderToText} writes
 * them: one per sub-shader, pass, stage and variant, for the first of the
 * shader's platforms that runs it. One that cannot be turned into text is
 * listed too, with the `error` and, where they can be read, its keywords and
 * bytes.
 *
 * @param shader a Shader as `obj.read()` gives it, or its reader
 *   (`asset.reader`), which is then read
 * @returns the programs
 * @throws {CorruptError} when a platform's blob does not decompress to its
 *   size, or its table of programs runs past it
 * @example
 * for (const p of shaderPrograms(asset.reader)) {
 *   console.log(p.platform, p.stage, p.keywords, p.text ?? p.error!.message);
 * }
 */
export function shaderPrograms(shader: Shader | ObjectReader): ShaderProgram[] {
  const parsed = parsedShader(shader);
  const compiled = compiledPrograms(parsed, true);
  const out: ShaderProgram[] = [];
  parsed.m_ParsedForm.m_SubShaders.forEach((subShader, s) => {
    subShader.m_Passes.forEach((pass, p) => {
      if (pass.m_Type === 1 || pass.m_Type === 2) return; // UsePass, GrabPass: no programs
      for (const [stage, program] of stages(pass)) {
        for (const item of written(variants(program), compiled.platforms, true)) {
          out.push({ subShader: s, pass: p, stage, ...describeProgram(item, compiled) });
        }
      }
    });
  });
  return out;
}

/** What {@link shaderPrograms} says of one variant, whatever pass it is in. */
function describeProgram(
  item: WrittenVariant,
  compiled: CompiledPrograms,
): Omit<ShaderProgram, "subShader" | "pass" | "stage"> {
  let program: SubProgram | undefined;
  let spirv: Uint8Array[] | undefined;
  let text: string | undefined;
  let error: Error | undefined;
  try {
    program = programOf(item, compiled);
    if (item.error) throw item.error;
    const { code } = program;
    if (programKind(program.type) === "spirv") {
      spirv = code.length > 0 ? [...stageModules(code)] : [];
      text = spirv.map(disassemble).join("");
    } else {
      text = programSource(program);
    }
  } catch (caught) {
    error = caught as Error;
  }
  const type = program?.type ?? item.variant.m_GpuProgramType;
  return {
    platform: platformName(compiled.platforms[item.platform]!),
    tier: item.variant.m_ShaderHardwareTier,
    type: programTypeName(type),
    kind: programKind(type),
    keywords: program?.keywords ?? [],
    localKeywords: program?.localKeywords ?? [],
    ...(program && { code: program.code }),
    ...(text !== undefined && { text }),
    ...(spirv && { spirv }),
    ...(error && { error }),
  };
}

/** The Shader itself, read when a reader was given. */
function parsedShader(shader: Shader | ObjectReader): Shader {
  return "read" in shader ? shader.read<Shader>() : shader;
}

// --- leaving out what fails (onError) ------------------------------------------

/** Called with a part that is left out and why. */
type Skip = (kind: "program" | "property", index: number, error: Error) => void;

/**
 * What to call for a part that is left out, or `undefined` when its error throws.
 *
 * @throws {TypeError} for a value that is no `OnError`
 */
function skipper(shader: Shader | ObjectReader, onError: OnError | undefined): Skip | undefined {
  if (onError === undefined || onError === "throw") return undefined;
  if (onError === "skip") return () => {};
  if (typeof onError !== "function") {
    throw new TypeError(
      `shaderToText: onError must be "throw", "skip" or a function, got ${String(onError)}`,
    );
  }
  const object =
    "read" in shader
      ? { ...(shader.fileName && { file: shader.fileName }), pathId: shader.pathId }
      : {};
  return (kind, index, error) => onError({ where: { ...object, part: { kind, index } }, error });
}

/** The text of one part, or `""` for one that fails when there is a `skip`, which is called. */
function partText(
  kind: "program" | "property",
  index: number,
  skip: Skip | undefined,
  write: () => string,
): string {
  if (!skip) return write();
  try {
    return write();
  } catch (error) {
    skip(kind, index, error as Error);
    return "";
  }
}

/** One variant to write: a blob index, the program type and the hardware tier. */
type Variant = Pick<
  SerializedSubProgram,
  "m_BlobIndex" | "m_GpuProgramType" | "m_ShaderHardwareTier"
>;

/**
 * A stage's variants: those of `m_SubPrograms`, then each distinct blob index
 * and program type of `m_PlayerSubPrograms`, its groups in order, where it
 * first appears, as one variant of tier 0 (plan section 5, revision
 * 2026-11-08a). The tier is what `ConvertSerializedSubPrograms` writes as
 * `hw_tierNN` when a blob index and type has several variants; here each has
 * one, so no `hw_tier` is written.
 */
function variants(program: SerializedProgram): Variant[] {
  const out: Variant[] = [...program.m_SubPrograms];
  const seen = new Set<string>();
  for (const group of program.m_PlayerSubPrograms ?? []) {
    for (const { m_BlobIndex, m_GpuProgramType } of group) {
      const key = `${m_BlobIndex} ${m_GpuProgramType}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ m_BlobIndex, m_GpuProgramType, m_ShaderHardwareTier: 0 });
    }
  }
  return out;
}

/**
 * For a shader with variants in `m_PlayerSubPrograms`, the blob entries of
 * each platform the text writes; otherwise `undefined`, every entry. Their
 * blobs also hold parameter entries (`m_ParameterBlobIndices`), which do not
 * read as programs.
 *
 * @param tolerant as {@link platformFor} takes it
 * @throws {UnsupportedError} unless `tolerant`, for a platform AssetStudio throws on
 */
function playerEntries(shader: Shader, tolerant: boolean): Set<number>[] | undefined {
  const passes = shader.m_ParsedForm.m_SubShaders.flatMap((s) => s.m_Passes);
  const players = passes.some((pass) =>
    stages(pass).some(([, program]) => program.m_PlayerSubPrograms?.some((g) => g.length > 0)),
  );
  if (!players) return undefined;
  const wanted = shader.platforms.map(() => new Set<number>());
  for (const pass of passes) {
    if (pass.m_Type !== 0) continue;
    for (const [, program] of stages(pass)) {
      for (const variant of variants(program)) {
        const { index } = platformFor(shader.platforms, variant.m_GpuProgramType, tolerant);
        if (index >= 0) wanted[index]!.add(variant.m_BlobIndex);
      }
    }
  }
  return wanted;
}

/** A pass's program stages, with the name ShaderLab gives each. */
function stages(pass: SerializedPass): [ShaderStage, SerializedProgram][] {
  const out: [ShaderStage, SerializedProgram][] = [
    ["vp", pass.progVertex],
    ["fp", pass.progFragment],
    ["gp", pass.progGeometry],
    ["hp", pass.progHull],
    ["dp", pass.progDomain],
  ];
  if (pass.progRayTracing) out.push(["rtp", pass.progRayTracing]);
  return out;
}

// --- the compiled programs (ShaderProgram, ShaderSubProgram) -----------------

/** One compiled program of the blob (`ShaderSubProgram`). */
export interface SubProgram {
  type: number;
  keywords: string[];
  localKeywords: string[] | undefined;
  code: Uint8Array;
}

/** A shader's compiled programs, by platform index and blob index. */
interface CompiledPrograms {
  platforms: number[];
  programs: (SubProgram | undefined)[][];
  /** Why a program is not in `programs`; only when reading went on without it. */
  failed: (Error | undefined)[][] | undefined;
}

/**
 * Read a shader's compiled programs.
 *
 * @param tolerant whether to go on without a program that does not read
 */
function compiledPrograms(shader: Shader, tolerant: boolean): CompiledPrograms {
  const failed: (Error | undefined)[][] | undefined = tolerant
    ? shader.platforms.map(() => [])
    : undefined;
  return { platforms: shader.platforms, programs: readPrograms(shader, failed), failed };
}

/**
 * The program a variant names, whether or not it can be written.
 *
 * @throws what reading the shader without `onError` throws first: the error of
 *   a program that did not read, the variant's own `error`, or a `CorruptError`
 *   when its blob index names no program
 */
function programOf(
  { variant, platform, error }: WrittenVariant,
  compiled: CompiledPrograms,
): SubProgram {
  const index = variant.m_BlobIndex;
  const program = compiled.programs[platform]?.[index];
  if (program) return program;
  throw (
    compiled.failed?.[platform]?.[index] ??
    error ??
    new CorruptError(
      `Shader: blob index ${index} names no program of platform ${compiled.platforms[platform]}`,
    )
  );
}

/**
 * Every platform's programs, by blob index: each platform's part of the blob,
 * decompressed, holds a table of entries (offset, length and, from Unity
 * 2019.3, the segment the program is in) and the programs. For a shader with
 * variants in `m_PlayerSubPrograms`, only the entries the text writes are
 * read; the others stay `undefined`. Exported for the tests.
 *
 * @param failed where to put the error of a program that does not read, by
 *   platform index and blob index, one list per platform; without it, the
 *   error throws
 * @throws {CorruptError} when a platform's blob does not decompress to its
 *   size, or a program's entry or bytes run past the blob
 */
export function readPrograms(
  shader: Shader,
  failed?: (Error | undefined)[][],
): (SubProgram | undefined)[][] {
  const wanted = playerEntries(shader, failed !== undefined);
  // Before 2019.3 each of the three is one value per platform, from 2019.3 a
  // list (the segments); the entries name a segment from 2019.3 on.
  const segmented = shader.offsets.some((o) => Array.isArray(o));
  const list = (v: number | number[] | undefined): number[] =>
    v === undefined ? [] : Array.isArray(v) ? v : [v];
  return shader.platforms.map((platform, i) => {
    const offsets = list(shader.offsets[i]);
    const compressed = list(shader.compressedLengths[i]);
    const decompressed = list(shader.decompressedLengths[i]);
    let entries: { offset: number; length: number; segment: number }[] = [];
    const programs: (SubProgram | undefined)[] = [];
    offsets.forEach((offset, j) => {
      const size = decompressed[j];
      const packed = compressed[j];
      const blobSize = shader.compressedBlob.length;
      if (size === undefined || packed === undefined || offset + packed > blobSize) {
        throw new CorruptError(
          `Shader: platform ${platform} segment ${j} (offset ${offset}, ${packed} bytes) ` +
            `runs past the ${blobSize}-byte blob`,
        );
      }
      const bytes = decompressLz4(shader.compressedBlob.subarray(offset, offset + packed), size);
      const reader = new BlobReader(bytes);
      if (j === 0) entries = readEntries(reader, segmented);
      entries.forEach((entry, k) => {
        if (entry.segment !== j || (wanted && !wanted[i]?.has(k))) return;
        reader.position = entry.offset;
        try {
          programs[k] = readSubProgram(reader);
        } catch (error) {
          if (!failed) throw error;
          // `playerEntries` looks at the platforms before anything is read, so
          // without `failed` one AssetStudio does not know throws first.
          const unknown = wanted && platformFor([platform], 0, true).error;
          failed[i]![k] = unknown ?? (error as Error);
        }
      });
    });
    return programs;
  });
}

/** `ShaderProgram`'s entry table: count, then offset, length (and segment). */
function readEntries(
  reader: BlobReader,
  segmented: boolean,
): { offset: number; length: number; segment: number }[] {
  const count = reader.int32();
  if (count < 0) throw reader.fail(`a negative entry count, ${count}`);
  const entries = [];
  for (let i = 0; i < count; i++) {
    const offset = reader.int32();
    const length = reader.int32();
    entries.push({ offset, length, segment: segmented ? reader.int32() : 0 });
  }
  return entries;
}

/** `ShaderSubProgram(reader)`. */
function readSubProgram(reader: BlobReader): SubProgram {
  // The blob's format version: 201806140 for 2019.1 to 2021.1, 202012090
  // from 2021.2.
  const version = reader.int32();
  const type = reader.int32();
  reader.position += 12;
  if (version >= 201608170) reader.position += 4;
  const keywords = reader.strings();
  // 2019.1 to 2021.1: local keywords apart.
  const localKeywords = version >= 201806140 && version < 202012090 ? reader.strings() : undefined;
  const code = reader.bytes(reader.int32());
  reader.align();
  return { type, keywords, localKeywords, code };
}

/**
 * A little-endian reader over one decompressed blob part (`EndianBinaryReader`),
 * failing with a `CorruptError` where the C# throws.
 */
class BlobReader {
  position = 0;
  private readonly view: DataView;

  constructor(private readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  fail(what: string): CorruptError {
    return new CorruptError(
      `Shader blob: ${what}, at offset ${this.position} of ${this.data.length} bytes`,
    );
  }

  private take(count: number): number {
    const at = this.position;
    if (count < 0 || at < 0 || at + count > this.data.length) {
      throw this.fail(`${count} bytes past the end`);
    }
    this.position += count;
    return at;
  }

  int32(): number {
    return this.view.getInt32(this.take(4), true);
  }

  bytes(count: number): Uint8Array {
    const at = this.take(count);
    return this.data.subarray(at, at + count);
  }

  align(): void {
    this.position = (this.position + 3) & ~3;
  }

  /** `ReadAlignedString`: an invalid length reads as `""`, aligned after. */
  string(): string {
    const length = this.int32();
    let text = "";
    if (length > 0 && length <= this.data.length - this.position) {
      text = decodeUtf8(this.bytes(length));
    }
    this.align();
    return text;
  }

  /** A count, then that many aligned strings. */
  strings(): string[] {
    const count = this.int32();
    if (count < 0) throw this.fail(`a negative string count, ${count}`);
    const out: string[] = [];
    for (let i = 0; i < count; i++) out.push(this.string());
    return out;
  }
}

/** What a program type's code is. */
function programKind(type: number): ShaderProgramKind {
  const name = programTypeName(type);
  if (name.startsWith("GL")) return "glsl";
  if (name.startsWith("DX")) return "direct3d";
  if (name.startsWith("Metal")) return "metal";
  if (name.startsWith("Console")) return "console";
  return name === "SPIRV" ? "spirv" : "other";
}

/** `ShaderSubProgram.Export()`: keywords, then the program in quotes. Exported for the tests. */
export function subProgramText(program: SubProgram): string {
  let out = "";
  if (program.keywords.length > 0) {
    out += `Keywords { ${program.keywords.map((k) => `"${k}" `).join("")}}\n`;
  }
  if (program.localKeywords && program.localKeywords.length > 0) {
    out += `Local Keywords { ${program.localKeywords.map((k) => `"${k}" `).join("")}}\n`;
  }
  out += '"';
  const code = program.code;
  if (code.length > 0) {
    const kind = programKind(program.type);
    // Upstream writes no space for the types it does not know as source.
    out += `${kind === "console" || kind === "other" ? "//hash:" : "// hash:"} ${hash64(code)}\n`;
    if (kind === "other") {
      out += `//shader disassembly not supported on ${programTypeName(program.type)}`;
    } else {
      try {
        out += programSource(program);
      } catch (error) {
        if (!(error instanceof DisassemblyError)) throw error;
        out += `// disassembly error ${error.message}\n`;
      }
    }
  }
  return out + '"';
}

/**
 * A program as text: its source, or the disassembly of its SPIR-V. `""` for a
 * program without code, whatever its type.
 *
 * @throws {UnsupportedError} for Direct3D bytecode and the types AssetStudio
 *   does not disassemble
 * @throws {CorruptError} for a Metal program whose header is damaged
 * @throws {DisassemblyError} for SPIR-V that cannot be decoded or disassembled
 */
function programSource({ type, code }: SubProgram): string {
  if (code.length === 0) return "";
  switch (programKind(type)) {
    case "glsl":
    case "console":
      return decodeUtf8(code);
    case "metal":
      return metalSource(code);
    case "spirv": {
      let out = "";
      for (const words of stageModules(code)) out += disassemble(words);
      return out;
    }
    case "direct3d":
      throw new UnsupportedError(
        "shader program type",
        programTypeName(type),
        "AssetStudio turns Direct3D bytecode into text with Windows' D3DCompiler or " +
          "HLSLDecompiler",
      );
    case "other":
      throw new UnsupportedError(
        "shader program type",
        programTypeName(type),
        "AssetStudio does not disassemble it",
      );
  }
}

/**
 * A Metal program: after a `0xf00dcafe` header the source starts at the
 * offset it gives; the entry point's name, NUL-terminated, comes first.
 */
function metalSource(code: Uint8Array): string {
  const view = new DataView(code.buffer, code.byteOffset, code.byteLength);
  if (code.length < 4) throw new CorruptError(`Metal program: ${code.length} bytes, no header`);
  let position = 4;
  if (view.getUint32(0, true) === 0xf00dcafe) {
    if (code.length < 8) throw new CorruptError("Metal program: its header has no offset");
    position = view.getInt32(4, true);
    if (position < 0 || position > code.length) {
      throw new CorruptError(
        `Metal program: source offset ${position} past its ${code.length} bytes`,
      );
    }
  }
  // ReadStringToNull: up to a NUL or 32767 bytes.
  let count = 0;
  while (position < code.length && count < 32767) {
    const b = code[position++]!;
    if (b === 0) break;
    count++;
  }
  return decodeUtf8(code.subarray(position));
}

/**
 * `SpirVShaderConverter.Convert`: a Vulkan program's requirements word, then
 * up to five (offset, size) pairs, one per stage snippet, each SMOL-V; the
 * first snippet's offset ends the table. Gives each snippet's SPIR-V, decoded
 * as it is asked for, so that the first failure is upstream's.
 */
function* stageModules(code: Uint8Array): Generator<Uint8Array> {
  const reader = new StreamReader(code);
  reader.readInt32(); // requirements
  let minOffset = code.length;
  for (let i = 0; i < 5; i++) {
    if (reader.position >= minOffset) break;
    const offset = reader.readInt32();
    const size = reader.readInt32();
    if (size > 0) {
      if (offset < minOffset) minOffset = offset;
      yield stageWords(code, offset, size);
    }
  }
}

/**
 * The SPIR-V of one stage of a Vulkan program: `size` bytes of SMOL-V at
 * `offset` in the program's code. A stream of encoding version 0 (the high
 * byte of its version word; Unity 2019.4) is decoded as AssetStudio's
 * `SmolvDecoder` decodes it; one of version 1 (Unity 2020.3 and later), which
 * that decoder predates, as aras-p/smol-v's `Decode` does (plan section 5,
 * revision 2026-11-07c, #260). Exported for the tests.
 *
 * @param code the program's code (`m_ProgramCode`)
 * @param offset where the stage starts
 * @param size the stage's size in bytes
 * @returns the SPIR-V module
 * @throws {DisassemblyError} with AssetStudio's message where the stage does
 *   not decode: "Invalid SMOL-V shader header" for a stream shorter than a
 *   header, "Unable to decode SMOL-V shader" for a failed decode, or for a
 *   decoded size more than `MAX_EXPANSION` times the stage's bytes, to which
 *   only a stage that is cut off in an instruction could decode
 */
export function stageWords(code: Uint8Array, offset: number, size: number): Uint8Array {
  if (offset < 0) {
    // MemoryStream.Position = a negative value.
    throw new DisassemblyError("Non-negative number required. (Parameter 'value')");
  }
  const reader = new StreamReader(code);
  reader.position = offset;
  const decodedSize = decodedBufferSize(reader);
  if (decodedSize === 0) throw new DisassemblyError("Invalid SMOL-V shader header");
  if (decodedSize < 0) throw new DisassemblyError("Arithmetic operation resulted in an overflow.");
  // Before the output is allocated: `size` may run past the code, and upstream
  // reads the whole header whatever `size` is.
  const encodedSize = Math.max(HEADER_SIZE, Math.min(size, code.length - offset));
  if (decodedSize > MAX_EXPANSION * encodedSize) {
    throw new DisassemblyError("Unable to decode SMOL-V shader");
  }
  // A header is there (decodedSize is not 0): byte 7 is the encoding version.
  if (code[offset + 7] !== 0) {
    const words = decodeSmolvV1(code.subarray(offset, offset + size));
    if (!words) throw new DisassemblyError("Unable to decode SMOL-V shader");
    return words;
  }
  const decoded = new Uint8Array(decodedSize);
  if (!decodeSmolv(reader, size, decoded)) {
    throw new DisassemblyError("Unable to decode SMOL-V shader");
  }
  return decoded;
}

/**
 * `ComputeHash64`: `h = h × 0x100000001B3 ^ b` over the bytes, 64 bits, in
 * lowercase hex of at least 8 digits.
 */
function hash64(bytes: Uint8Array): string {
  // The 64-bit value as two 32-bit halves; × (2^40 + 0x1B3) is a shift plus a
  // product that stays below 2^53.
  let lo = 0;
  let hi = 0;
  for (const b of bytes) {
    const low = lo * 0x1b3;
    const carry = Math.floor(low / 0x100000000);
    const high = (hi * 0x1b3 + carry + ((lo << 8) >>> 0)) % 0x100000000;
    lo = (low % 0x100000000) ^ b;
    lo >>>= 0;
    hi = high >>> 0;
  }
  const low = lo.toString(16);
  return hi === 0 ? low.padStart(8, "0") : hi.toString(16) + low.padStart(8, "0");
}

// --- the ShaderLab text -------------------------------------------------------

/** What writing the passes needs: the programs, and what to do with one that fails. */
interface Context extends CompiledPrograms {
  skip: Skip | undefined;
  /** The index of the next program, in the order {@link shaderPrograms} lists them. */
  next: number;
}

/** `ConvertSerializedSubShader`. */
function subShaderText(subShader: SerializedSubShader, context: Context): string {
  let out = "SubShader {\n";
  if (subShader.m_LOD !== 0) out += ` LOD ${subShader.m_LOD}\n`;
  out += tagsText(subShader.m_Tags, 1);
  for (const pass of subShader.m_Passes) out += passText(pass, context);
  return out + "}\n";
}

/** `ConvertSerializedPass`: upstream's `PassType` 0 normal, 1 `UsePass`, 2 `GrabPass`. */
function passText(pass: SerializedPass, context: Context): string {
  let out = [" Pass ", " UsePass ", " GrabPass "][pass.m_Type] ?? "";
  if (pass.m_Type === 1) return `${out}"${pass.m_UseName}"\n`;
  out += "{\n";
  if (pass.m_Type === 2) {
    if (pass.m_TextureName) out += `  "${pass.m_TextureName}"\n`;
  } else {
    out += stateText(pass.m_State);
    for (const [name, program] of stages(pass)) {
      const list = variants(program);
      if (list.length > 0) {
        out += `Program "${name}" {\n`;
        out += subProgramsText(list, context);
        out += "}\n";
      }
    }
  }
  return out + "}\n";
}

/** A variant with the platform it is written for. */
interface WrittenVariant {
  variant: Variant;
  /** The index of the platform. */
  platform: number;
  /** Whether its blob index and program type have several variants, one per hardware tier. */
  isTier: boolean;
  /** Why it cannot be written, when no platform AssetStudio knows runs it. */
  error?: Error;
}

/** `ConvertSerializedSubPrograms`: each variant's program under its platform's name. */
function subProgramsText(subPrograms: Variant[], context: Context): string {
  const { platforms, skip } = context;
  let out = "";
  for (const item of written(subPrograms, platforms, skip !== undefined)) {
    out += partText("program", context.next++, skip, () => {
      const program = programOf(item, context);
      if (item.error) throw item.error;
      let text = `SubProgram "${platformName(platforms[item.platform]!)} `;
      if (item.isTier) text += `hw_tier${tier(item.variant.m_ShaderHardwareTier)} `;
      return `${text}" {\n${subProgramText(program)}\n}\n`;
    });
  }
  return out;
}

/**
 * The variants `ConvertSerializedSubPrograms` writes, in its order: grouped by
 * blob index, then by program type, each for the first platform that runs its
 * type; one that no platform runs is not written. One at a time, so that a
 * platform AssetStudio does not know throws where upstream's loop does.
 *
 * @param tolerant as {@link platformFor} takes it
 * @throws {UnsupportedError} unless `tolerant`, for a platform AssetStudio throws on
 */
function* written(
  subPrograms: Variant[],
  platforms: number[],
  tolerant: boolean,
): Generator<WrittenVariant> {
  for (const group of groupBy(subPrograms, (s) => s.m_BlobIndex)) {
    for (const variants of groupBy(group, (s) => s.m_GpuProgramType)) {
      const { index, error } = platformFor(platforms, variants[0]!.m_GpuProgramType, tolerant);
      if (index < 0) continue;
      const isTier = variants.length > 1;
      for (const variant of variants) yield { variant, platform: index, isTier, error };
    }
  }
}

/**
 * The index of the first platform that runs a program type, or -1.
 *
 * @param tolerant whether to look past a platform AssetStudio does not know;
 *   when no other runs the type, the result is that platform and its error
 * @throws {UnsupportedError} unless `tolerant`, for a platform AssetStudio throws on
 */
function platformFor(
  platforms: number[],
  type: number,
  tolerant: boolean,
): { index: number; error?: Error } {
  let unknown: { index: number; error: Error } | undefined;
  for (const [index, platform] of platforms.entries()) {
    try {
      if (usable(platform, type)) return { index };
    } catch (error) {
      if (!tolerant) throw error;
      unknown ??= { index, error: error as Error };
    }
  }
  return unknown ?? { index: -1 };
}

/** LINQ's `GroupBy`: groups in the order their keys first appear. */
function groupBy<T>(items: T[], key: (item: T) => number): T[][] {
  const groups = new Map<number, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return [...groups.values()];
}

/** An `sbyte` formatted `00`. */
function tier(value: number): string {
  const digits = String(Math.abs(value)).padStart(2, "0");
  return value < 0 ? `-${digits}` : digits;
}

/**
 * `CheckGpuProgramUsable`: whether a platform runs a program type.
 *
 * @throws {UnsupportedError} for a platform AssetStudio throws on
 */
function usable(platform: number, type: number): boolean {
  const name = programTypeName(type);
  switch (platform) {
    case Platform.GL:
      return name === "GLLegacy";
    case Platform.D3D9:
      return name.startsWith("DX9");
    case Platform.Xbox360:
    case Platform.PS3:
    case Platform.PSP2:
    case Platform.PS4:
    case Platform.XboxOne:
    case Platform.N3DS:
    case Platform.WiiU:
    case Platform.Switch:
    case Platform.XboxOneD3D12:
    case Platform.GameCoreXboxOne:
    case Platform.GameCoreScarlett:
    case Platform.PS5:
      return name.startsWith("Console");
    case Platform.PS5NGGC:
      return name === "PS5NGGC";
    case Platform.D3D11:
      return name.startsWith("DX11");
    case Platform.GLES20:
      return name === "GLES";
    case Platform.D3D11_9x:
      return name.startsWith("DX10Level9");
    case Platform.GLES3Plus:
      return name === "GLES31AEP" || name === "GLES31" || name === "GLES3";
    case Platform.Metal:
      return name === "MetalVS" || name === "MetalFS";
    case Platform.OpenGLCore:
      return name.startsWith("GLCore");
    case Platform.Vulkan:
      return name === "SPIRV";
  }
  // NaCl, Flash, PSM and values AssetStudio has no name for: NotSupportedException.
  const known = Object.entries(Platform).find(([, v]) => v === platform)?.[0];
  throw new UnsupportedError(
    "shader platform",
    known ?? platform,
    "AssetStudio's ShaderConverter does not know its programs",
  );
}

/** `GetPlatformString`'s names. */
const PLATFORM_NAMES: Readonly<Record<number, string>> = {
  [Platform.GL]: "openGL",
  [Platform.D3D9]: "d3d9",
  [Platform.Xbox360]: "xbox360",
  [Platform.PS3]: "ps3",
  [Platform.D3D11]: "d3d11",
  [Platform.GLES20]: "gles",
  [Platform.NaCl]: "glesdesktop",
  [Platform.Flash]: "flash",
  [Platform.D3D11_9x]: "d3d11_9x",
  [Platform.GLES3Plus]: "gles3",
  [Platform.PSP2]: "psp2",
  [Platform.PS4]: "ps4",
  [Platform.XboxOne]: "xboxone",
  [Platform.PSM]: "psm",
  [Platform.Metal]: "metal",
  [Platform.OpenGLCore]: "glcore",
  [Platform.N3DS]: "n3ds",
  [Platform.WiiU]: "wiiu",
  [Platform.Vulkan]: "vulkan",
  [Platform.Switch]: "switch",
  [Platform.XboxOneD3D12]: "xboxone_d3d12",
  [Platform.GameCoreXboxOne]: "xboxone",
  [Platform.GameCoreScarlett]: "xbox_scarlett",
  [Platform.PS5]: "ps5",
  [Platform.PS5NGGC]: "ps5_nggc",
};

/** `GetPlatformString`. */
function platformName(platform: number): string {
  return PLATFORM_NAMES[platform] ?? "unknown";
}

/** `ConvertSerializedShaderState`: what differs from ShaderLab's defaults. */
function stateText(state: SerializedShaderState): string {
  let out = "";
  if (state.m_Name) out += `  Name "${state.m_Name}"\n`;
  if (state.m_LOD !== 0) out += `  LOD ${state.m_LOD}\n`;
  out += tagsText(state.m_Tags, 2);
  out += blendText(
    [
      state.rtBlend0,
      state.rtBlend1,
      state.rtBlend2,
      state.rtBlend3,
      state.rtBlend4,
      state.rtBlend5,
      state.rtBlend6,
      state.rtBlend7,
    ],
    state.rtSeparateBlend,
  );
  if (state.alphaToMask.val > 0) out += "  AlphaToMask On\n";
  if (state.zClip.val !== 1) out += "  ZClip Off\n";
  if (state.zTest.val !== 4) {
    // CompareFunction; 4 (LEqual) is the default, unknown values print nothing.
    const names: Record<number, string> = {
      0: "Off",
      1: "Never",
      2: "Less",
      3: "Equal",
      5: "Greater",
      6: "NotEqual",
      7: "GEqual",
      8: "Always",
    };
    out += `  ZTest ${names[state.zTest.val] ?? ""}\n`;
  }
  if (state.zWrite.val !== 1) out += "  ZWrite Off\n";
  if (state.culling.val !== 2) {
    const names: Record<number, string> = { 0: "Off", 1: "Front" };
    out += `  Cull ${names[state.culling.val] ?? ""}\n`;
  }
  if (state.offsetFactor.val !== 0 || state.offsetUnits.val !== 0) {
    const factor = formatSingle(state.offsetFactor.val);
    out += `  Offset ${factor}, ${formatSingle(state.offsetUnits.val)}\n`;
  }
  const ops: [SerializedStencilOp, string][] = [
    [state.stencilOp, ""],
    [state.stencilOpFront, "Front"],
    [state.stencilOpBack, "Back"],
  ];
  const stencilSet = (op: SerializedStencilOp): boolean =>
    op.pass.val !== 0 || op.fail.val !== 0 || op.zFail.val !== 0 || op.comp.val !== 8;
  if (
    state.stencilRef.val !== 0 ||
    state.stencilReadMask.val !== 255 ||
    state.stencilWriteMask.val !== 255 ||
    ops.some(([op]) => stencilSet(op))
  ) {
    out += "  Stencil {\n";
    if (state.stencilRef.val !== 0) out += `   Ref ${formatSingle(state.stencilRef.val)}\n`;
    if (state.stencilReadMask.val !== 255) {
      out += `   ReadMask ${formatSingle(state.stencilReadMask.val)}\n`;
    }
    if (state.stencilWriteMask.val !== 255) {
      out += `   WriteMask ${formatSingle(state.stencilWriteMask.val)}\n`;
    }
    for (const [op, suffix] of ops) {
      if (!stencilSet(op)) continue;
      out += `   Comp${suffix} ${stencilComp(op.comp)}\n`;
      out += `   Pass${suffix} ${stencilOp(op.pass)}\n`;
      out += `   Fail${suffix} ${stencilOp(op.fail)}\n`;
      out += `   ZFail${suffix} ${stencilOp(op.zFail)}\n`;
    }
    out += "  }\n";
  }
  const color = state.fogColor;
  const colorSet = color.x.val !== 0 || color.y.val !== 0 || color.z.val !== 0 || color.w.val !== 0;
  if (
    state.fogMode !== -1 ||
    colorSet ||
    state.fogDensity.val !== 0 ||
    state.fogStart.val !== 0 ||
    state.fogEnd.val !== 0
  ) {
    out += "  Fog {\n";
    if (state.fogMode !== -1) {
      const modes: Record<number, string> = { 0: "Off", 1: "Linear", 2: "Exp", 3: "Exp2" };
      out += `   Mode ${modes[state.fogMode] ?? ""}\n`;
    }
    // These three upstream formats with the invariant culture.
    const f = (v: SerializedShaderFloatValue): string => formatSingleInvariant(v.val);
    if (colorSet) out += `   Color (${f(color.x)},${f(color.y)},${f(color.z)},${f(color.w)})\n`;
    if (state.fogDensity.val !== 0) out += `   Density ${f(state.fogDensity)}\n`;
    if (state.fogStart.val !== 0 || state.fogEnd.val !== 0) {
      out += `   Range ${f(state.fogStart)}, ${f(state.fogEnd)}\n`;
    }
    out += "  }\n";
  }
  if (state.lighting) out += "  Lighting On\n";
  return out + `  GpuProgramID ${state.gpuProgramID}\n`;
}

/** `ConvertStencilOp`: `Keep` for an unknown value. */
function stencilOp(op: SerializedShaderFloatValue): string {
  const names = ["Keep", "Zero", "Replace", "IncrSat", "DecrSat", "Invert", "IncrWrap", "DecrWrap"];
  return (Number.isInteger(op.val) && names[op.val]) || "Keep";
}

/** `ConvertStencilComp`: `Always` for an unknown value. */
function stencilComp(comp: SerializedShaderFloatValue): string {
  const names = ["Disabled", "Never", "Less", "Equal", "LEqual", "Greater", "NotEqual", "GEqual"];
  return (Number.isInteger(comp.val) && names[comp.val]) || "Always";
}

/** `ConvertSerializedShaderRTBlendState`. */
function blendText(blends: SerializedShaderRTBlendState[], separate: boolean): string {
  let out = "";
  blends.forEach((blend, i) => {
    const target = i !== 0 || separate ? `${i} ` : "";
    if (
      blend.srcBlend.val !== 1 ||
      blend.destBlend.val !== 0 ||
      blend.srcBlendAlpha.val !== 1 ||
      blend.destBlendAlpha.val !== 0
    ) {
      out += `  Blend ${target}${blendFactor(blend.srcBlend)} ${blendFactor(blend.destBlend)}`;
      if (blend.srcBlendAlpha.val !== 1 || blend.destBlendAlpha.val !== 0) {
        out += `, ${blendFactor(blend.srcBlendAlpha)} ${blendFactor(blend.destBlendAlpha)}`;
      }
      out += "\n";
    }
    if (blend.blendOp.val !== 0 || blend.blendOpAlpha.val !== 0) {
      out += `  BlendOp ${target}${blendOp(blend.blendOp)}`;
      if (blend.blendOpAlpha.val !== 0) out += `, ${blendOp(blend.blendOpAlpha)}`;
      out += "\n";
    }
    const mask = toInt32(blend.colMask.val);
    if (mask !== 0xf) {
      let channels = "0";
      if (mask !== 0) {
        channels = (mask & 0x2 ? "R" : "") + (mask & 0x4 ? "G" : "") + (mask & 0x8 ? "B" : "");
        channels += mask & 0x1 ? "A" : "";
      }
      out += `  ColorMask ${channels} ${i}\n`;
    }
  });
  return out;
}

/**
 * C#'s `(int)` of a float on x64: truncated toward zero, and `int.MinValue`
 * for NaN or a value out of range.
 */
function toInt32(value: number): number {
  const t = Math.trunc(value);
  return Number.isNaN(t) || t < -2147483648 || t > 2147483647 ? -2147483648 : t;
}

/** `ConvertBlendOp`: `Add` for an unknown value. */
function blendOp(op: SerializedShaderFloatValue): string {
  const names = [
    "Add",
    "Sub",
    "RevSub",
    "Min",
    "Max",
    "LogicalClear",
    "LogicalSet",
    "LogicalCopy",
    "LogicalCopyInverted",
    "LogicalNoop",
    "LogicalInvert",
    "LogicalAnd",
    "LogicalNand",
    "LogicalOr",
    "LogicalNor",
    "LogicalXor",
    "LogicalEquiv",
    "LogicalAndReverse",
    "LogicalAndInverted",
    "LogicalOrReverse",
    "LogicalOrInverted",
  ];
  return (Number.isInteger(op.val) && names[op.val]) || "Add";
}

/** `ConvertBlendFactor`: `One` for an unknown value. */
function blendFactor(factor: SerializedShaderFloatValue): string {
  const names = [
    "Zero",
    "One",
    "DstColor",
    "SrcColor",
    "OneMinusDstColor",
    "SrcAlpha",
    "OneMinusSrcColor",
    "DstAlpha",
    "OneMinusDstAlpha",
    "SrcAlphaSaturate",
    "OneMinusSrcAlpha",
  ];
  return (Number.isInteger(factor.val) && names[factor.val]) || "One";
}

/** `ConvertSerializedTagMap`. */
function tagsText(tags: SerializedTagMap, indent: number): string {
  if (tags.tags.length === 0) return "";
  return `${" ".repeat(indent)}Tags { ${tags.tags.map(([k, v]) => `"${k}" = "${v}" `).join("")}}\n`;
}

/** `SerializedPropertyFlag`, by bit. */
const PROPERTY_FLAGS = [
  "HideInInspector",
  "PerRendererData",
  "NoScaleOffset",
  "Normal",
  "HDR",
  "Gamma",
  "NonModifiableTextureData",
  "MainTexture",
  "MainColor",
];

/** `ConvertSerializedProperties`. */
function propertiesText(props: SerializedProperty[], skip: Skip | undefined): string {
  const lines = props.map((prop, i) => partText("property", i, skip, () => propertyText(prop)));
  return `Properties {\n${lines.join("")}}\n`;
}

/**
 * `ConvertSerializedProperty`.
 *
 * @throws {UnsupportedError} for a type other than Color, Vector, Float,
 *   Range or Texture, which AssetStudio fails on
 */
function propertyText(prop: SerializedProperty): string {
  let out = prop.m_Attributes.map((a) => `[${a}] `).join("");
  PROPERTY_FLAGS.forEach((flag, bit) => {
    if (prop.m_Flags & (1 << bit)) out += `[${flag}] `;
  });
  const v = [
    prop["m_DefValue[0]"],
    prop["m_DefValue[1]"],
    prop["m_DefValue[2]"],
    prop["m_DefValue[3]"],
  ];
  out += `${prop.m_Name} ("${prop.m_Description}", `;
  switch (prop.m_Type) {
    case 0:
      out += `Color) = (${v.map(formatSingle).join(",")})`;
      break;
    case 1:
      out += `Vector) = (${v.map(formatSingle).join(",")})`;
      break;
    case 2:
      out += `Float) = ${formatSingle(v[0]!)}`;
      break;
    case 3:
      out += `Range(${formatSingle(v[1]!)}, ${formatSingle(v[2]!)})) = ${formatSingle(v[0]!)}`;
      break;
    case 4: {
      // TextureDimension; None (0) and unknown values print nothing.
      const dims = ["", "any", "2D", "3D", "Cube", "2DArray", "CubeArray"];
      const dim = dims[prop.m_DefTexture.m_TexDim] ?? "";
      out += `${dim}) = "${prop.m_DefTexture.m_DefaultName}" { }`;
      break;
    }
    default:
      // Upstream's second switch has no case for it: ArgumentOutOfRangeException.
      throw new UnsupportedError(
        "shader property type",
        prop.m_Type === 5 ? "Int" : prop.m_Type,
        `property ${prop.m_Name}: AssetStudio's ShaderConverter fails on it`,
      );
  }
  return out + "\n";
}
