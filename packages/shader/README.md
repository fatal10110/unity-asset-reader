# unity-asset-reader-shader

[![npm version](https://img.shields.io/npm/v/unity-asset-reader-shader?logo=npm)](https://www.npmjs.com/package/unity-asset-reader-shader)

See what is inside a Unity `Shader`. `shaderToText()` turns a shader into readable text: the text
[AssetStudio](https://github.com/Razviar/assetstudio) exports for it, byte for byte.
`shaderPrograms()` lists its compiled programs one by one, with their keywords, source and bytes.
It is an add-on for
[`unity-asset-reader`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md),
in pure TypeScript and synchronous. It runs anywhere `unity-asset-reader` does: browsers,
Workers, Node.js.

A built Unity shader holds two things, and the text shows both:

- **ShaderLab**, Unity's shader description language, as Unity parsed it: properties, sub-shaders,
  passes and their render state.
- **Compiled programs**, one per graphics API and variant, inside each pass:
  - OpenGL and Metal programs are their stored source.
  - Vulkan programs are stored as SPIR-V, the binary shader format Vulkan runs, compressed with
    SMOL-V, a smaller encoding of SPIR-V. This package decodes the SMOL-V and prints the SPIR-V
    as readable assembly ("disassembly").

## Install

```bash
npm install unity-asset-reader unity-asset-reader-shader
```

`unity-asset-reader` is a peer dependency, so your app has exactly one copy of the parser. This
package needs version `^2.1.0` of it.

## Usage

```js
import { load } from "unity-asset-reader";
import { shaderToText } from "unity-asset-reader-shader";

const env = load(bytes);
for (const asset of env.assets("Shader")) {
  const text = shaderToText(asset.reader);
  // A .shader file's bytes: the text in UTF-8.
  const file = new TextEncoder().encode(text);
}
```

This throws `UnsupportedError` for a shader with Direct3D programs, such as one built for Windows.
See [Leave out what cannot be converted](#leave-out-what-cannot-be-converted).

`shaderToText()` and `shaderPrograms()` take the object's reader (`asset.reader`), or what
`asset.reader.read()` returns, but not `asset.data`.

## Common tasks

### Save a .shader file in Node.js

`writeFileSync` writes a string as UTF-8, which gives the file AssetStudio writes. Shader names
can contain `/` and other characters that a file name cannot hold, so replace them.

```js
import { writeFileSync } from "node:fs";

const text = shaderToText(asset.reader);
// The name comes from the game's file: replace what a file name cannot hold.
const name = asset.name.replace(/[\\/:*?"<>|]/g, "_");
writeFileSync(`${name}.shader`, text);
```

### Leave out what cannot be converted

Direct3D programs, among others, throw `UnsupportedError` (see [Limitations](#limitations)). To
write the rest of the shader without the program or property that fails, pass `onError`:

- `"throw"`, the default: throw its error;
- `"skip"`: leave it out;
- a function: leave it out, and call the function with `{ where, error }`.

```js
for (const asset of env.assets("Shader")) {
  const text = shaderToText(asset.reader, {
    onError: ({ where, error }) => {
      // where.part: { kind: "program" or "property", index }
      console.warn(`${asset.name}: ${where.part.kind} ${where.part.index}: ${error.message}`);
    },
  });
}
```

A program's `index` is its position in what `shaderPrograms()` returns. A property's is its position
in the shader's `m_ParsedForm.m_PropInfo.m_Props`. `where` also has the object's `file` and
`pathId`, but only when you pass `asset.reader`, not what `read()` returns.

### Get the compiled programs

`shaderPrograms()` returns one entry per program, in the order of the text. It does not throw for a
program it cannot turn into text: that one has an `error` in place of `text`.

```js
import { shaderPrograms } from "unity-asset-reader-shader";

for (const program of shaderPrograms(asset.reader)) {
  console.log(program.platform, program.stage, program.keywords); // "gles3" "vp" ["INSTANCING_ON"]
  if (program.error) {
    console.warn(program.type, program.error.message); // "DX11VertexSM40": Direct3D bytecode
    // program.code still has its bytes
  } else {
    console.log(program.text); // GLSL or Metal source, or SPIR-V disassembly
  }
  for (const module of program.spirv ?? []) {
    // Vulkan: each SPIR-V module, a Uint8Array
  }
}
```

| Field | What |
|---|---|
| `subShader`, `pass` | Indexes in `m_ParsedForm.m_SubShaders` and its `m_Passes`. |
| `stage` | `vp` (vertex), `fp` (fragment), `gp` (geometry), `hp` (hull), `dp` (domain) or `rtp` (ray tracing). |
| `platform` | The graphics API, as in the text: `gles3`, `vulkan`, `metal`, `d3d11`, ... |
| `tier` | Unity's hardware tier. |
| `type` | Unity's program type: `GLES3`, `SPIRV`, `DX11VertexSM40`, ... |
| `kind` | `glsl`, `metal`, `spirv`, `direct3d`, `console` or `other`. |
| `keywords`, `localKeywords` | The variant's keywords. |
| `code` | The program's bytes, as Unity stores them. Absent when they are damaged. |
| `text` | The source, or the disassembly for SPIR-V. Absent when there is an `error`. |
| `spirv` | For SPIR-V, the decoded modules. Unity 2019.4 stores a pass's modules with its `vp` program and leaves `fp` empty. |
| `error` | Why there is no `text`. |

## What the text holds

It is what AssetStudio's `ShaderConverter.Convert()` writes.

**Outline:**

- A banner saying the text is not a valid shader file.
- `Shader "<name>" {`, the `Properties` block, each `SubShader` with its tags, LOD and passes,
  `Fallback` and `CustomEditor`.
- `UsePass "<name>"` and `GrabPass { "<texture>" }` passes.

**Each pass:**

- Its name and tags.
- The render state that differs from ShaderLab's defaults: blend, color mask, depth, culling,
  offset, stencil, fog.
- A `Program` block per stage (`vp`, `fp`, `gp`, `hp`, `dp`, `rtp`), with a
  `SubProgram "<platform> [hw_tierNN] "` per variant, its keywords, and the program in quotes
  after a `// hash:` line.

**Newer shaders.** Unity 2021.3.10, 2022.1.13, 2022.2 and later (so every Unity 6 build) store a
shader's variants in a new list, `m_PlayerSubPrograms`. AssetStudio's converter does not read it;
this package does. Each distinct program there gets one `SubProgram "<platform> "`, without
`hw_tierNN`. The parameters of these variants are not written.

**The program, by platform:**

- OpenGL, OpenGL ES and OpenGL Core (`openGL`, `gles`, `gles3`, `glcore`): the GLSL source.
- Metal (`metal`): the Metal source.
- Vulkan (`vulkan`): each stage decoded from SMOL-V and disassembled to SPIR-V assembly, as
  AssetStudio's CSspv disassembler prints it.
  - Where AssetStudio cannot decode or disassemble a program, the text has the
    `// disassembly error <message>` line AssetStudio writes.
  - Unity 2020.3 and later store SMOL-V in a newer encoding, which AssetStudio cannot decode. This
    package does, so their Vulkan programs are disassembled too.
- Console programs: their bytes as UTF-8.
- Any other type: a line saying AssetStudio does not disassemble it.

**Formatting:**

- Lines end with `\n`; there is no final newline.
- Floats are written as .NET writes a `float` under the en-US culture (`0.5`, `1E-05`).

## API reference

| Export | What |
|---|---|
| `shaderToText(shader, options?)` | A `Shader` as the inspection text AssetStudio exports. |
| `ShaderToTextOptions` | Its options: `onError`, core's `OnError`. |
| `shaderPrograms(shader)` | The shader's compiled programs, one by one. |
| `ShaderProgram`, `ShaderProgramKind`, `ShaderStage` | One program, as [above](#get-the-compiled-programs), and the types of its `kind` and `stage`. |

Full JSDoc is in the package's type declarations, so your editor shows it on hover.

## Limitations

`shaderToText` throws `UnsupportedError`, unless [`onError`](#leave-out-what-cannot-be-converted)
says otherwise, for:

- A Direct3D program (DX9, DX10 level 9, DX11). AssetStudio turns them into text with Windows'
  D3DCompiler or HLSLDecompiler, which do not run here.
- A property of type `Int`, declared as `Integer` in Unity 2021.1 and later. AssetStudio fails on it
  too.
- A platform AssetStudio does not know (NaCl, Flash, PSM, or a number it has no name for).

## Errors

Both functions throw what reading the shader throws. `shaderToText` also throws:

- `UnsupportedError`: the cases in [Limitations](#limitations).
- `CorruptError` when the compiled programs are damaged: a platform's programs do not decompress to
  their size, or one program runs past them.
- `TypeError` for an `onError` that is not `"throw"`, `"skip"` or a function.

When a platform's programs do not decompress, no single program can be left out. So that
`CorruptError` is thrown whatever `onError` is, and by `shaderPrograms` too.

A Vulkan program that cannot be disassembled throws nothing. Its text is a
`// disassembly error <message>` line, as in AssetStudio, and `shaderPrograms` gives it an `error`
named `DisassemblyError`. The same happens to a damaged program that would expand beyond any real
one:

- its decoded size is over 8 times its encoded bytes;
- its types are nested more than 1024 deep;
- the text of one stage is over 1,048,576 characters plus 64 per byte of SPIR-V, or over 67,108,864.

## How it is tested

- The output is tested against AssetStudio's own `.shader` files.
- Unity 6 shaders, several keyword variants per stage included, are tested against AssetStudio's
  converter text, extended to read the variants of `m_PlayerSubPrograms` as
  [described above](#what-the-text-holds).
- The decoder of SMOL-V's newer encoding is tested against goldens from smol-v's
  `source/smolv.cpp`.

## Requirements

Node.js 20.19+ or 22.12+ (`engines`: `^20.19.0 || >=22.12.0`), the same as `unity-asset-reader`,
or any browser `unity-asset-reader` runs in.

## Acknowledgements

- [AssetStudio](https://github.com/Razviar/assetstudio) (MIT, © Perfare, RazTools, Razviar):
  `shaderToText()` is hand-ported from its `AssetStudio.Utility/ShaderConverter.cs` and
  `SpirVShaderConverter.cs`, and the SMOL-V decoder from its `AssetStudio.Utility/Smolv/`; the
  output is tested against AssetStudio's own `.shader` files, and Unity 6 shaders, several
  keyword variants per stage included, against its converter's text, extended for Unity 6 variants.
- [CSspv](https://github.com/Anteru/csspv) (BSD-2-Clause, © 2017 Matthäus G. Chajdas): the SPIR-V
  disassembler is hand-ported from it, as AssetStudio vendors it in `AssetStudio.Utility/CSspv/`,
  except its tables of SPIR-V instructions and operands (`src/grammar.ts`), which
  [`scripts/make-spirv-grammar.py`](https://github.com/fatal10110/unity-asset-reader/blob/main/scripts/make-spirv-grammar.py)
  generates from CSspv's own generated grammar. They are the only generated part of this package.
- [smol-v](https://github.com/aras-p/smol-v) (MIT or public domain, © 2016-2018 Aras Pranckevicius): the
  SMOL-V format AssetStudio's decoder reads; the decoder of its newer encoding (Unity 2020.3 and
  later) is hand-ported from smol-v's `source/smolv.cpp`, which is also the oracle of its goldens.
- [UnityPy](https://github.com/K0lb3/UnityPy) (MIT, © K0lb3): identifies the objects the
  tests check.

The full list is in the [repository README](https://github.com/fatal10110/unity-asset-reader/blob/main/README.md#acknowledgements),
and a comparison with similar npm packages in [COMPARISON.md](https://github.com/fatal10110/unity-asset-reader/blob/main/COMPARISON.md).

## License

MIT AND BSD-2-Clause: the SPIR-V disassembler, ported from CSspv, is under the BSD 2-Clause
License ([`LICENSE-BSD`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/shader/LICENSE-BSD));
the rest is MIT ([`LICENSE`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/shader/LICENSE)).
See [`NOTICE`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/shader/NOTICE).
