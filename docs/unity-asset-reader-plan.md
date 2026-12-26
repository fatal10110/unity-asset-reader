# Plan: browser-first Unity AssetBundle reader (TS + WASM leaf codecs)

This is the project plan: what the packages are, how the repo is laid out, and how the code is
tested. It wins over every other document, issue and rule in the repo. Code, issues and reviews cite
it by section (§0-§8), decision id (D1-D9) and revision id (for example 2026-11-08a).

How to read it:

- §0 holds the locked decisions D1-D9.
- §1-§7 cover dependencies, layout, public API, milestones, testing, risks and what is out of scope.
- §8 covers GitHub tracking and ends with the revision log. Each revision records a change to the
  plan: its id, usually its issue or PR, and what changed and why.

At a glance:

- Working name: `unity-asset-reader`.
- Monorepo (npm workspaces): a shared parser core plus feature packages. The texture decoder,
  `texture2ddecoder-wasm`, is one of the packages (D7, D8).
- Every package versions on its own and is released when its version changes (2026-09-28c).
- License: MIT, except `unity-asset-reader-texture`, which is `MIT AND Apache-2.0` (see the
  2026-09-27b and 2026-10-06 revisions), `unity-asset-reader-shader`, which is
  `MIT AND BSD-2-Clause` (see the 2026-10-16g revision), and `unity-asset-reader-encode`, which is
  `MIT AND BSD-3-Clause`, and `MIT AND BSD-3-Clause AND Apache-2.0` once it has both encoders
  (2026-12-26a).
- Source of truth for behavior: Razviar/assetstudio (MIT). It is also the golden oracle for export
  output, executed outside the repo (§5).
- Secondary reference and golden oracle for parsing: UnityPy (MIT). It is also the reference for
  writing files (2026-12-26a).
- The Unity editor is the golden oracle for three things no upstream does: the humanoid
  muscle-to-bone conversion (2026-11-08e), the pixels of texture mip levels past the first,
  cubemap faces, texture array slices and 3D texture depth slices (2026-11-10a), and the values of a
  Mecanim clip between its keys (2026-12-26b), run outside the package (§5).
- Checkable rules derived from this plan:
  [unity-asset-reader-rules.md](unity-asset-reader-rules.md).
- Workflows: `.claude/skills/{implement-issue,review-implementation,fix-pr-comments}`.

## 0. Locked decisions

| # | Decision | Reason |
|---|---|---|
| D1 | **Port from AssetStudio (MIT). Do not fork, copy from, or import `@arkntools/unity-js` anywhere — including tests.** | unity-js is **AGPL-3.0**. A fork forces AGPL on the package and on every web app that ships it. AssetStudio, UnityPy and all chosen deps are MIT, apart from the exceptions named here. This is a derivative port, not clean-room: keep Perfare / RazTools / Razviar (and UnityPy, where consulted) copyright notices in `LICENSE`/`NOTICE`. Exceptions to MIT-only sources, each shipped with attribution and its license text. In the texture package: the sprite tight-mesh fill is derived from ImageSharp.Drawing (Apache-2.0, #34), and the variant-atlas bicubic resize from ImageSharp 2.1.3 (Apache-2.0, #153). In the shader package: the CSspv port (BSD-2-Clause, 2026-10-16g). In the encode package, compiled to WASM: etcpak (BSD-3-Clause) and astc-encoder (Apache-2.0) (2026-12-26a). |
| D2 | TS parser, WASM only for leaf **C/C++** codecs. **No C# is ever compiled to WASM** (no Blazor / .NET-wasm / NativeAOT-LLVM / IL2CPP output). AssetStudio C# is a read-only behavior reference, hand-ported to TS. | Parsing is byte shuffling; WASM boundary = copies, no gain. A .NET runtime in WASM = multi-MB download + own GC, kills CDN drop-in. WASM inputs allowed: `texture2ddecoder` (C++), fallback `LzmaDec.c` (C), M6 `acl` (C++), `libvorbis` (C), `spirv-cross` (C++), and for the encode package `etcpak` (C++) and `astc-encoder` (C++) (2026-12-26a). |
| D3 | Core is isomorphic: zero `node:*`, zero DOM. Input = `Uint8Array`; `open()` gets it from a URL, `Request`, `Response` or `Blob` with the WHATWG `fetch` / `Response` / `Blob` / `URL` globals only, which Node has too (2026-09-28b). | "Works in browser same as the texture decoder". |
| D4 | Core **parsing is sync; `open()` (loading input) and texture decoding are async.** Async is `open()` (fetching / reading the bytes, unwrapping gzip, then a sync `load()`), `gunzip()` / `unzlib()` (the platform's `DecompressionStream`), `initialize()` / `initTexture()` and texture decode; nothing that parses returns a promise, and `load()` refuses a gzip-wrapped file instead of unwrapping it (2026-09-28b, 2026-11-26a). Outside core, texture encoding may be async too, as it loads WASM; writing files is sync (2026-12-26a). | Matches existing lib; avoids async colouring the whole reader. Consequence: big bundles block the calling thread — docs and `examples/cdn.html` run the reader in a **Worker**. |
| D5 | No image encoding in core. Output `{ data: Uint8Array /*RGBA*/, width, height }`. Encoders to GPU texture formats are a package of their own, `unity-asset-reader-encode` (2026-12-26a). | Kills Jimp/ImageSharp class of deps. Browser → `ImageData`; Node → caller's choice. |
| D6 | Single-threaded WASM only. No pthreads/SharedArrayBuffer. | pthreads force COOP/COEP headers → breaks drop-in CDN use. |
| D7 | **Several npm packages around one shared core.** `unity-asset-reader` (dir `packages/core`) is the isomorphic parser and the only place parsing lives; it also holds the glTF 2.0 `.glb` writer's building blocks, which more than one export package needs (2026-11-08d). Feature packages depend on it and never on each other's internals: `unity-asset-reader-texture` (`packages/texture`), `unity-asset-reader-node` (`packages/node`), M6 items each get their own (`-mesh`, `-audio`, ...). `texture2ddecoder-wasm` (`packages/decoder`) is a standalone leaf: it depends on nothing in the repo and keeps its npm name, API and 1.x version line (see the 2026-09-28a revision). **Every package versions independently** (2026-09-28c): `unity-asset-reader`, `-texture`, `-node` and `texture2ddecoder-wasm` each have their own version, starting at 1.0.0 for the readers, and each is released only when its own version changes. The ranges between packages say which versions go together: a feature package's peer `^<major>` on core, or `^<major>.<minor>.<patch>` naming the oldest core it works with (2026-10-16d), the texture package's `^` on the decoder. **One application** (2026-11-10b): the command line tool `unity-asset-reader-cli` (`packages/cli`) is run on its own through `npx`, so it takes core and the feature packages it uses as regular `dependencies` with `^` ranges; every library keeps core as a peer. | A user who only unpacks bundles does not install WASM; a user who only decodes textures keeps using `texture2ddecoder-wasm` alone. Heavy M6 codecs (ACL, vorbis, spirv-cross) never bloat the core. Separate packages also make the decoder a normal `dependency` of the texture package instead of an optional-peer workaround. The decoder has nothing Unity-specific in it (it is Texture2DDecoder built to WASM), and its published name is what people search for; the texture package's `^` range on it says which decoder goes with which reader. Names are final at first publish (#45); if an npm org is available, `@unity-asset-reader/{core,texture,node}` is the alternative. |
| D8 | **One git repo, npm workspaces, everything under `packages/`; repo is `unity-asset-reader`.** Root `package.json` is `private`, `"workspaces": ["packages/*"]`, and holds only shared dev tooling and scripts. The existing decoder package **moved** from repo root to `packages/` together with its submodule, `wasm_bindings.cpp`, `scripts/`, `examples/`, tests and README (#55); its folder is `packages/decoder` since #174 and publishes as `texture2ddecoder-wasm` (folder names are internal; `packages/core` publishes as `unity-asset-reader`). Plain npm workspaces only: no lerna / nx / turbo / changesets. **A release is a merged version bump** (2026-09-28c): `.github/workflows/release.yml` publishes each package whose `package.json` `version` changed on `main` and is not on npm yet, in dependency order; a pull request gets the same plan as a dry run. | Issues, CI and scaffolding already here. Workspaces link the packages in dev (no `file:..`), give one lockfile and one `npm ci`. The move is mechanical but touches the submodule path, `build-wasm.sh` paths and the npm publish dir, so it is its own M0 issue with a hard check: `npm pack --dry-run` file list of the decoder identical before and after (the #174 rename and its #182 revert kept that check). `docs/` stays at repo root (GitHub Pages serves from it). GitHub redirects old repo URLs after rename; update `repository.url` (and add `repository.directory`) in every `package.json` then. |
| D9 | 64-bit integers: **always `bigint`** for SInt64/UInt64 typetree fields and pathIDs. File offsets/sizes stay `number` with a `> 2^53` guard throw. | Typetrees carry int64 everywhere (every PPtr). "number when safe" gives a value whose type depends on its magnitude. Ship a documented JSON replacer (`bigint → string`). |

## 1. Dependencies (MIT, browser-safe and sync, unless a row says otherwise)

These are runtime deps of `packages/core` unless the note names another package.

Between workspace packages, feature packages list `unity-asset-reader` as a `peerDependency` (one
core instance per app, so `instanceof` and `ClassID` stay shared) plus a `devDependency` for the
workspace link. The CLI (`packages/cli`, 2026-11-10b) is the exception: an application nothing
else installs core for, it lists core and the packages it uses as regular `dependencies`, and no
third-party one (`node:util`'s `parseArgs` reads its command line).

| Need | Dep | Note |
|---|---|---|
| Block texture decode + Crunch | `texture2ddecoder-wasm` (workspace package) | regular `dependency` of `unity-asset-reader-texture` only; core never imports it. Outputs **BGRA** → swap to RGBA (M3). |
| LZ4 / LZ4HC block | none — ~40 LOC in `packages/core/src/codec/lz4.ts` | port `AssetStudio/LZ4/LZ4.cs`. LZ4HC decodes identically; no separate path or fixture. |
| LZMA | `lzma1` (pure TS) — **decided**, see M1 spike #13 | Two stream shapes, see M1. Correct on both; ~10 MB/s, under the original 20 MB/s bar. Kept anyway: it is sync, zero-dep and browser-safe, so core stays WASM-free. WASM fallback deferred to M6 (#69), to be built only if real bundles make this hurt. |
| gzip/zlib | none — the platform's `DecompressionStream` | async, so only `open()` uses it: it unwraps a gzip-wrapped input before the sync `load()`, which refuses gzip (D4). The stream checks the CRC32 / Adler-32 trailer itself. `unity-asset-reader-node` unwraps with `node:zlib`, sync. `fflate` until 2026-11-26a. |
| PNG compression | none — the platform's `CompressionStream` | async, so only `unity-asset-reader-texture`'s `encodePngCompressed()` uses it; `encodePng()` stays sync and writes stored blocks (2026-11-26b). |
| brotli | none — Node's own `node:zlib` | `unity-asset-reader-node` only: it unwraps with `brotliDecompressSync` before `load()`. Core, and so browsers, throw `UnsupportedError` (2026-12-26a). |
| LZHAM | — | skipped; throw `UnsupportedError` |
| ETC and BC encoding | `etcpak` 2.1 (**BSD-3-Clause**, C++) | not an npm dependency: a pinned submodule compiled into the WASM of `unity-asset-reader-encode` (2026-12-26a). Its BC7 encoder is the bc7enc copy it contains (MIT or public domain). The package ships the licenses of all sources it builds. |
| ASTC encoding | `astc-encoder` (**Apache-2.0**, C++) | the same, as a second WASM file loaded only for ASTC; LDR profile only (2026-12-26a). |
| zstd (M6 only) | `fzstd` | **not stock Unity** — only game-specific forks emit it. Lands with game variants (#50). |
| AES (M6 only) | `aes-js` | WebCrypto is async + no ECB |

## 2. Layout

Target layout (D8). Created in M0; until then the repo still has the old package at its root.

```
package.json            private; workspaces: ["packages/*"]; scripts: build, test, check:browser, verify
tsconfig.base.json      shared compiler options (strict set); core/texture use lib ES2020 only, no DOM, no node types
rollup.reader.mjs       one config factory for the reader packages (ESM + CJS + d.ts)
fixtures/               shared test bundles (zipped) + goldens              (§5)
scripts/                make-goldens.py
docs/                   plan, rules, GitHub Pages demo
packages/
  core/                 npm: unity-asset-reader          isomorphic, sync, zero deps on other workspace packages
    src/
      io/        BinaryReader.ts                       ← EndianBinaryReader.cs
      codec/     lz4.ts lzma.ts inflate.ts             ← LZ4/, SevenZipHelper.cs
      bundle/    detect.ts BundleFile.ts WebFile.ts    ← FileReader.cs, BundleFile.cs, WebFile.cs
      serialized/SerializedFile.ts TypeTree.ts TypeTreeReader.ts CommonString.ts ClassID.ts ObjectReader.ts
      classes/   Object NamedObject PPtr AssetBundle TextAsset Texture2D Sprite SpriteAtlas
                 MonoBehaviour MonoScript AudioClip Material Mesh ...     (field readers only, no pixel work)
      float.ts   formatSingle(), formatSingleInvariant(): float32 as .NET text (mesh, shader)
      gltf/      writer.ts  GltfWriter: glTF 2.0 .glb building blocks, nothing Unity-specific (mesh; 2026-11-08d)
      env.ts     load(), resource resolver (.resS / .resource lookup across loaded files)
      asset.ts   Asset (plain data + `type` discriminant) for env.assets() / env.get()
      open.ts    open(): fetch / Blob / Response → load(); the only async in core
      index.ts
    tests/
  texture/              npm: unity-asset-reader-texture  isomorphic; deps: core (peer), texture2ddecoder-wasm
    src/         convert.ts (plain formats) decode.ts (→ texture2ddecoder-wasm) sprite.ts index.ts
    tests/
  node/                 npm: unity-asset-reader-node     Node only; deps: core (peer)
    src/         index.ts   fs + dir scan + sidecar resolution
    tests/
  mesh/                 npm: unity-asset-reader-mesh     isomorphic; deps: core (peer)   (M6, #239)
    src/         obj.ts (OBJ writer) gltf.ts (MeshData → .glb on core's GltfWriter) index.ts
    tests/
  audio/                npm: unity-asset-reader-audio    isomorphic, sync; deps: core (peer)   (M6, #236)
    src/         fsb5.ts adpcm.ts wav.ts index.ts   FSB5 → WAV
    tests/
  spine/                npm: unity-asset-reader-spine    isomorphic; deps: core (peer)     (M6, #238)
    src/         skeletons.ts (spine-unity objects by type tree field name) index.ts
    tests/
  shader/               npm: unity-asset-reader-shader   isomorphic, sync; deps: core (peer)   (M6, #242)
    src/         convert.ts (ShaderConverter) smolv.ts spirv.ts grammar.ts (CSspv) net.ts index.ts
    tests/
  animation/            npm: unity-asset-reader-animation  isomorphic, sync; deps: core (peer)   (M6, #304)
    src/         converter.ts (AnimationClipConverter) streamed.ts tos.ts custom.ts muscle.ts crc.ts index.ts
    tests/
  write/                npm: unity-asset-reader-write    isomorphic, sync; deps: core (peer)   (M6, #340)
    src/         SerializedFile, UnityFS and type tree writers ← UnityPy; index.ts
    tests/
  encode/               npm: unity-asset-reader-encode   isomorphic; deps: core (peer), own WASM   (M6, #341)
    src/         plain formats in TS, ETC / BC / ASTC through the WASM; index.ts
    tests/ scripts/ etcpak/ astc-encoder/ (submodules) C++ bindings
  cli/                  npm: unity-asset-reader-cli      Node only, bin; deps: core and every feature package (regular, D7)   (#338, #401)
    src/         cli.ts (bin) main.ts (ls, info, dump) extract.ts scene.ts util.ts
    tests/
  decoder/              npm: texture2ddecoder-wasm       standalone WASM texture decoder, own version line
    src/ tests/ scripts/ examples/ texture2ddecoder/ (submodule) wasm_bindings.cpp
examples/               cdn.html, vite/   (reader examples; use core + texture together)
```

What belongs in core, and what does not:

- In core: anything two packages need, and anything that reads Unity bytes into fields. So
  `classes/Texture2D.ts` and `classes/Sprite.ts` live in core; turning their bytes into pixels lives
  in `texture`.
- Not in core: WASM, pixel conversion, `fs`, writing Unity files, anything with a heavy or optional
  dependency.
- WASM packages share no code. `packages/encode` is the second one (2026-12-26a), but the decoder's
  emscripten loader is not extracted for it: `texture2ddecoder-wasm` may import no workspace package
  (R14) and does not change (R13). They share the build recipe only: the same pinned emscripten
  image, single-threaded (D6). Each has its own bindings, glue and loader.

Every reader package builds ESM + CJS + types through `rollup.reader.mjs`. `core`, `texture`,
`mesh`, `audio`, `shader`, `animation`, `write` and `encode` use `resolve({ browser: true })` with
**no** node builtins in `external`; only `node` may externalize them.

**Externalization rule (#71, decided):** *everything a package declares in `dependencies`,
`peerDependencies` or `optionalDependencies` is `external`; everything else is bundled, except the
node builtins `packages/node` passes through `external` itself.*

It is one rule for workspace siblings and npm deps alike. `rollup.reader.mjs` reads the package's
own manifest, so adding a dep to `package.json` is the only step. `dist/` keeps the bare `import`;
npm resolves it at install time.

One exception (2026-12-26a): the generated WASM glue of `packages/encode`, in the package's own
`wasm/` folder, is `external` too and ships next to `dist/`, as the decoder's does. The glue runs in
Node and in browsers, so it names node builtins itself and cannot be bundled here. Node builtins stay
out of the package's `external`.

Consequences, accepted:

- A dep is never both inlined in `dist/` and installed beside it. No second copy, and a security fix
  in a decompressor that eats untrusted bytes (`lzma1` — #14) reaches consumers
  through `npm update`, not through a republish of this package.
- No per-dep NOTICE obligation: we distribute no copy of their code. The `fflate` stanza added by
  #68 is dropped.
- Consumers dedupe and tree-shake the dep themselves.
- A bare specifier in `dist/` means CDN use needs an import map or a CDN ESM endpoint (`/+esm`,
  esm.sh). That is still zero bundler, so M3's `examples/cdn.html` criterion stands.
  - `unity-asset-reader-texture` needs one regardless, since `texture2ddecoder-wasm` is external
    either way; this makes it one pattern to document instead of two.
  - A separate bundled `dist/*.bundle.mjs` CDN build was rejected: it doubles the published output
    and keeps the NOTICE chore it was meant to avoid. Revisit only if a real CDN consumer cannot use
    an import map.
- An undeclared import is **not** caught by the build. npm hoists root devDependencies and symlinks
  workspace siblings into the root `node_modules`, so rollup resolves them and inlines them
  silently. Only a package absent from `node_modules` fails (`UNRESOLVED_IMPORT`).
  - The guard is a test: `scripts/tests/rollup-reader.test.mjs` fails `npm run verify` when a reader
    package's `src/` imports something its `package.json` does not declare.
  - `check:browser` covers the R14 half at source level.

## 3. Public API (target)

```ts
import { load } from 'unity-asset-reader'
import { initTexture, decodeTexture2D } from 'unity-asset-reader-texture'

await initTexture({ wasmPath: '/wasm' })                // once; passthrough to texture2ddecoder-wasm

const env = load([{ name: 'a.bundle', data: u8 }, { name: 'a.resS', data: u8b }])
for (const obj of env.objects) {
  if (obj.type === ClassID.Texture2D) {
    const { data, width, height } = await decodeTexture2D(obj.read())   // RGBA
  }
}
env.files        // unpacked CAB / resS entries: { path, data }  ← pure "unpack" use case
obj.readTypeTree()  // generic JS object for any class with an embedded typetree; int64 → bigint (D9)
```

That is the low-level API, and it stays as it is: `env.objects`, `ObjectReader.read()`,
`readTypeTree()`, `env.resolve()`, `env.readResource()` and the `read*` class readers.
`env.objects` is the caller's array: what a caller does to it does not reach `env.assets()`
(2026-12-22d).

**Contract and internal exports** (2026-12-22d). R14 forbids deep imports, so core also exports what
only the feature packages need. Such an export is marked `@internal` in its JSDoc and listed under
"Internal exports" in core's README. Everything else core exports is contract.

### High-level API (2026-09-28b)

A TypeScript-style layer over the same `Env`, for callers who want assets rather than objects. It
does not mirror UnityPy's interface.

```ts
import { load, open } from 'unity-asset-reader'

const env = load(bytes)                                   // Uint8Array | ArrayBuffer; name optional
const env2 = load([bundleBytes, { name: 'sharedassets0.assets.resS', data: resS }])
const env3 = await open('https://cdn.example.com/ui.bundle') // URL | string | Request | Response | Blob/File | bytes | { name, data } | array

for (const asset of env.assets()) {            // every object, in env.objects order
  asset.type      // 'Texture2D' | 'Sprite' | ... (classes with a hand reader) | 'Other'
  asset.typeName  // class name for every class ('GameObject' when type is 'Other')
  asset.classId; asset.pathId; asset.file; asset.byteSize
  asset.name      // m_Name, '' when the class has none; reads only as far as m_Name
  asset.path      // first m_Container path pointing at it, or undefined
  asset.data      // obj.read() with camelCase names (#184), on first access, cached; narrowed by `switch (asset.type)`
  asset.release() // drops the cached data; the next access reads it again (2026-12-22c)
}
env.assets('Texture2D', 'Sprite')              // filtered and narrowed
env.get('Assets/UI/Icon.png')                  // by container path, case-insensitive, or undefined
```

- **Data plus free functions, no per-class methods.** An `Asset` is plain data with a discriminant
  (`type`).
  - Its `data` is what `obj.read()` returns, as plain data with camelCase field names without `m_`
    (#184; `obj.read()` keeps Unity's).
  - Whatever an asset can be turned into is a free function taking it (#185: texture `isImage` /
    `decodeImage`), never a method on an asset class.
  - `data` is one shared object and read-only by contract, not frozen: `release()` gives a fresh one
    (2026-12-22d).
  - The one method is `asset.release()`, which drops the cached `data` and converts nothing
    (revision 2026-12-22c).
- `type` is the class name for the classes with a hand reader and `'Other'` for the rest (a `string`
  fallback would stop `switch` from narrowing `data`); `typeName` names every class.
- `load()` takes one input or an array; an input is bytes or `{ name?, data }`, a missing name
  becomes `input <index>`. Loose files still need their real names (resource and externals lookup).
  Bytes in shared memory are copied once when they come in (revision 2026-12-23d).
- `open()` is the async way in. It only gets the bytes (global `fetch` or `options.fetch`,
  `Blob.arrayBuffer()`), names each file after its URL's last path segment or `File.name`, throws on
  a non-OK response, then calls `load()`. Parsing stays sync (D4). `signal` and `onProgress` are
  under "Cancel and progress".
- #184 gives `data` TypeScript-style field names; #185 adds the texture functions on top of `Asset`.

### Partial results (2026-12-22)

One option, the same everywhere, for an API that reads many items and can go on without one of
them. Its types are core exports; every package uses them and defines none of its own.

```ts
type OnError = 'throw' | 'skip' | ((failure: Failure) => void)   // the option: onError?: OnError
interface Failure { where: FailureWhere; error: Error }
interface FailureWhere {
  file?: string        // bundle node path or loose file name (Asset.file); a path on disk for loadPath()
  container?: string   // containers it came out of, outermost first, joined by ': ' as in messages
  pathId?: bigint      // absent when the item is a whole file
  part?: { kind: string; index: number }   // when the item is less than an object
}
```

- **Values.** `'throw'` is the default everywhere and is the behavior without the option (R9).
  `'skip'` leaves the failed item out. A callback means skip and report: it is called once per
  item left out. Any other value is a `TypeError`.
- **`error`** is the error `'throw'` throws for that item, not wrapped.
- **`where`** has every field the API knows and leaves the others out. An API whose items these
  fields cannot tell apart adds an optional field to `FailureWhere`.
- **The callback is sync** (D4) and its return value is ignored. What it throws ends the call that
  ran it, and comes out of that call as it is.
- **When it runs for an `Env`** (`load()`, `open()`, `loadPath()`), in three steps:
  - during the call, for what fails while reading or unpacking;
  - at the first access that parses the SerializedFiles (`env.objects`, `env.errors`, ...), for one
    that does not parse;
  - at the first access that reads the `AssetBundle` objects (`env.get()`, `asset.path`,
    `env.errors`), for one that cannot be read.

  So a list filled by a callback is complete only after an access of the last kind. What the
  callback throws in the last two steps comes out of that access. Nothing of that step is kept, so
  the next such access does the step again and reports from its first item. Once a step has
  completed, nothing of it is reported again.
- **Only an item's own failure is skipped**, whatever its class. What is not one item's (a bad
  argument, the container of all items, a limit over the whole call) throws in every mode.
- **Return types do not change.** Where a result is aligned with a list of the input, the item left
  out keeps its place, empty.
- **An `AssetBundle` object that cannot be read** is an item of the `Env` (2026-12-22b), because
  `env.get()` and `asset.path` read all of them for their container paths. Both skip it: the paths
  it lists are missing. The object stays in `env.objects`.
- **`env.errors: Failure[]`**: an `Env` also keeps every file and every `AssetBundle` object it left
  out, under `'skip'` and a callback alike; it is empty under `'throw'`. It holds no other object:
  `asset.data` and `obj.read()` throw at the access as before, for an `AssetBundle` too.
  - **It is complete whenever it is read.** Reading it parses the SerializedFiles, as `env.objects`
    does, and except under `'throw'` reads the `AssetBundle` objects, as `env.get()` does.

| API | Item | `where` | Issue |
|---|---|---|---|
| `decodeMesh(reader, { onError })` | a submesh; its `indices[i]` is empty | `file`, `pathId`, `part` `submesh` | #399 |
| `load()`, `open()` (`LoadOptions`) | an input or a file in it; also in `env.errors` | `file`, `container` | #383 |
| `env.get()`, `asset.path` (`onError` of `load()`, `open()`, `loadPath()`) | an `AssetBundle` object; also in `env.errors` | `file`, `container`, `pathId` | #433 |
| `loadPath()` | a file or folder entry, too; also in `env.errors` | `file` | #384 |
| `readPath()` | a file or folder entry | `file` | #435 |
| `diff()` | an asset that cannot be compared | `file`, `container`, `pathId` | #381 |
| `shaderToText()` | a program or a property | `file`, `pathId`, `part` `program` or `property` | #390 |
| `spineSkeletons()` | a skeleton | `file`, `pathId` of its skeleton data asset | #396 |
| `images()` | an image, or a 6000.6 atlas that cannot be read | `file`, `pathId`, and for a sprite packed in a 6000.6 atlas `part` `sprite` | #427 |

`decodeMesh` is a function because `obj.read()` takes no options: it returns the `MeshData` that
`obj.read()` returns.

### Cancel and progress (2026-12-22g)

Two options of `open()` only (#400); without them it behaves as before.

```ts
signal?: AbortSignalLike                        // the parts of an AbortSignal it uses (D3)
onProgress?: (progress: OpenProgress) => void
interface OpenProgress {
  step: 'fetch' | 'unpack'    // done and total count bytes, or a bundle's storage blocks
  index: number               // of the source
  file: string; container?: string   // as in FailureWhere
  done: number
  total?: number              // absent while a download's size is not known
}
```

- **`total` of a compressed cross-origin download can be the compressed size**, and is then absent
  once `done` is past it. The browser hides `Content-Encoding` there, so `open()` cannot tell; it is
  documented, not guessed (revision 2026-12-23d).

- **An abort rejects with the signal's reason** (an `AbortError` by default) in every `onError` mode:
  it is not one item's failure. It takes effect while bytes are fetched and between async steps, not
  inside the sync `load()` (D4). One made by a callback during `load()` rejects once that is done.
- **`fetch` gets `{ signal }`** as a second argument with a URL. A custom `fetch` that takes one
  argument keeps working. A `Request` has its own signal and is fetched alone; `open()` still rejects
  at once.
- **`onProgress` is sync**, is not called again once the call has settled, and what it throws ends the
  call in every `onError` mode, as it is. Inflating gzip is not reported.
- **No worker package.** `examples/cdn-worker.js` is the recipe: it answers `list`, `get` and `decode`
  with transferred buffers.

## 4. Milestones

Each milestone = shippable npm prerelease. "Port" lists the AssetStudio files that define behavior.

### M0 — Monorepo skeleton + browser guard (1 d)

- **First: convert the repo to npm workspaces and move the existing package** to `packages/` (D8;
  `packages/decoder` since #174).
  - `git mv` incl. the submodule, fix `build-wasm.sh` / `copy-wasm.js` paths, private root
    `package.json`. No source or API change.
  - Check: `npm pack --dry-run` file list identical before/after; its `build:rollup` and tests still
    pass.
- Scaffold `packages/core`, `packages/texture`, `packages/node` (§2) on `tsconfig.base.json` +
  `rollup.reader.mjs`; empty modules, one smoke test each.
- Root scripts:
  - `build` (all TS builds, no Docker);
  - `test` (reader packages; the decoder's tests join only when its `wasm/` output exists, since
    that needs Docker);
  - `check:browser`;
  - `verify` = all of them + the no-C# guard. One command for humans, agents and CI.
- CI: one workflow running `npm ci && npm run verify` at the root.
- CI guard (D2): `git ls-files '*.cs' '*.csproj' '*.sln'` must be empty — no C# in the repo, so none
  can reach a WASM build.
- CI guard: `esbuild --bundle --platform=browser` on the `core` and `texture` entries must succeed
  with **no** node-builtin resolution (the decoder marked external). This is the whole
  browser-safety test; cheap and catches every regression.
- Done when: `npm ci && npm run verify` is green at the root; every reader package emits
  `dist/index.{mjs,cjs,d.ts}`; decoder tarball unchanged by the move.

### M1 — Unpack (layers 1–2) (3–4 d)

- **First task: golden harness (#20).** Every later "Done when" depends on it. See §5.
- All of M1 and M2 lands in `packages/core`.
- Port: `EndianBinaryReader.cs`, `FileReader.cs` (detection only), `BundleFile.cs` (UnityFS,
  UnityWeb, UnityRaw; flags, blocksInfo at end, v7 alignment, 2019.4+ padding), `WebFile.cs`,
  `LZ4.cs`.
- `UnityArchive` signature: detect, throw `UnsupportedError`. Upstream has no implementation to port
  (confirm in `BundleFile.cs` while porting).
- Compression types: none, LZMA, LZ4, LZ4HC. LZHAM and anything else → `UnsupportedError(type)`.
- LZMA (spike #13, **done**) covers **both** stream shapes:
  - UnityFS block: 5 prop bytes + raw data, uncompressed size from block info → synthesize the
    13-byte `.lzma` header.
  - Legacy UnityWeb/UnityRaw: 5 prop bytes + u64 size already in the stream.
  - **Outcome: `lzma1`.** Correct on both shapes (sha256-exact against the #20 goldens), sync,
    `Uint8Array` in/out, no node builtins. Measured ~10 MB/s on a 50 MB block in both Node 22 and
    Chromium, against a native-liblzma reference of 44.5 MB/s.
  - The original bar was ≥ 20 MB/s on a single ~50 MB block, with `LzmaDec.c` as the fallback. **The
    bar is retired, not met.** Taking the WASM path would put WASM in core, which §2 and AGENTS.md
    forbid, and D4's consequence already routes big bundles through a Worker — so ~5 s on a 50 MB
    block instead of ~2.5 s does not justify it yet. Revisit via #69 if real bundle sizes make it
    hurt.
  - `lzma1` does **not** throw on truncated input — it returned 52 MB of garbage for a 100 KB slice
    of a 26 MB stream. #14's wrapper must assert the output length itself (R9).
- gzip-wrapped files via `fflate` (since 2026-11-26a: the platform `DecompressionStream`, in
  `open()`).
- `BinaryReader` directly over `Uint8Array`. No `ByteSource` interface yet — one impl, one backlog
  consumer (#51). Guard: total uncompressed block size above typed-array limit → throw.
- Done when: `load()` returns `env.files` byte-identical to golden raw-file hashes for fixtures
  covering: LZ4, LZMA (UnityFS), LZMA (legacy UnityWeb), uncompressed, gzip-wrapped.

### M2 — SerializedFile + TypeTree (5–6 d)

- Port: `SerializedFile.cs`, `SerializedFileHeader/FormatVersion`, `SerializedType.cs`,
  `TypeTree*.cs`, `TypeTreeHelper.cs`, `CommonString.cs`, `ClassIDType.cs`, `ObjectInfo.cs`,
  `ObjectReader.cs`, `PPtr.cs`; include the fork's Unity 6000 typetree fixes
  (`UNITY_6000_FIXES.md`).
- Generic `readTypeTree()` → plain JS object. This alone decodes *every* class in bundles with
  embedded typetrees — biggest capability per LOC in the project.
- Format-version claim: **Unity 2019.1 is the supported floor** (revision 2026-10-16).
  - Container, SerializedFile and type tree parse code, and the class readers shipped before that
    revision, are ported for all versions upstream handles and keep those older paths.
  - A class reader added from then on ports only the 2019.1+ layouts and refuses an older version
    with `UnsupportedError` (`readTypeTree()` still reads it).
  - Tested only on what fixtures cover (Editors 2019.4 / 2020.3 / 6000 = formats 21 and 22, both
    required by the fixture tests; #82). README states the tested range.
  - Older versions get a fixture when someone installs a 5.x/2017/2018 editor — not before.
- Done when: object table (pathID, classID, size) matches goldens for every fixture incl. one Unity
  6 bundle; typetree dump equals golden for TextAsset/MonoBehaviour under the §5 normalization.

### M3 — Textures + sprites (4–5 d)

- Split: class readers (`Texture2D`, `Texture`, `StreamingInfo`, `Sprite`, `SpriteAtlas`) and the
  resource resolver go to `packages/core`; everything that produces pixels goes to
  `packages/texture`.
- Port: `Classes/Texture2D.cs`, `Texture.cs`, `StreamingInfo` + `ResourceReader.cs` (→ `env.ts`),
  `Texture2DConverter.cs` (plain formats in TS: Alpha8, RGB24, RGBA32, ARGB32, BGRA32, RGB565,
  ARGB/RGBA4444, R16, R/RG/RGBA Half+Float, RGB9e5, YUY2; block + Crunch → `texture2ddecoder-wasm`),
  platform swaps (Switch/XBOX360 byte-swap), vertical flip.
- **Channel order:** the decoder and AssetStudio's converter both produce BGRA. Public output is
  RGBA (D5) → one in-place R/B swap after block decode (#32); plain-format converters write RGBA
  directly. Goldens are hashed post-swap.
- **TextureFormat ids** follow Unity's own numbering (UnityCsReference `GraphicsEnums.cs`), not the
  Razviar fork's shifted `R16_Alt = 66`; decided on PR #113, recorded on #28.
- Then: `Sprite.cs`, `SpriteAtlas.cs`, `SpriteHelper.cs` (crop, rotate/flip packing;
  tight-mesh mask = optional flag, polygon fill in TS).
- Done when:
  - RGBA output hash-equal to golden pixels for one fixture per format family;
  - `examples/cdn.html` renders a texture from a bundle with zero bundler, reader running in a
    Worker, proven against this repo's builds behind a local `/+esm` stand-in. The live jsDelivr
    path needs the 1.0 publish and is checked in M5 (#150).

### M4 — Hardcoded classes for typetree-stripped bundles (2–3 d)

- All in `packages/core`.
- Port minimal readers: `Object`, `EditorExtension`, `NamedObject`, `AssetBundle` (container map),
  `TextAsset`, `MonoScript`, `MonoBehaviour` (header only), `Material`, `AudioClip` (metadata + raw
  FSB bytes out), `Font` (raw ttf/otf out), `VideoClip`/`MovieTexture` (raw out).
- Raw-bytes-out covers audio/font/video "extract" without any decoder.
- Done when: container paths + names match golden asset list for a stripped-typetree fixture.

### M5 — node adapter package + 1.0 (1–2 d)

- `packages/node`: `loadPath(fileOrDir)`: fs read, dir scan, split-file (`.split0..n`) merge,
  sidecar `.resS/.resource` lookup. Port only that slice of `AssetsManager.cs` / `ImportHelper.cs`.
- Docs: README (incl. tested format-version range, Worker guidance, bigint JSON replacer),
  QUICK_START, bundler guide (reuse existing lib's docs structure). Root README becomes the package
  index.
- First publish, through the release workflow's manual dispatch, which publishes every version not
  on npm yet in dependency order (#192):
  - `texture2ddecoder-wasm` 1.2.3 (it carries #137 and #149, which the texture package and its
    goldens rely on);
  - then 1.0.0 of `unity-asset-reader`, `-texture` and `-node`.
- From then on each package is released on its own, by merging a change of its `version`
  (2026-09-28c).

### M6+ — On demand, each independent

Each item that brings a decoder or writer ships as its own package on top of core (D7); only the
class field readers it needs are added to core.

| Item | Work | Trigger |
|---|---|---|
| Mesh → glTF | `Mesh.cs` (1.5k LOC, vertex decompression) + glTF writer in TS (core's `GltfWriter`, 2026-11-08d) | need 3D |
| AudioClip → WAV/OGG | FSB5 parser TS + vorbis header rebuild; wasm libvorbis own repo | need playable audio |
| AnimationClip (stock Unity clips) | `AnimationClip.cs` 2k LOC, pure TS; ACL clips moved to the game variants (#50, revision 2026-11-08b). `unity-asset-reader-animation`: `clipCurves()`, the curves of AssetStudio's `.anim` as plain data (2026-11-08c); glTF animation after it (#306) | need animation |
| Game variants: zstd, UnityCN / game crypto, ACL animation clips | `fzstd`; `Crypto/*`, `aes-js`; plugin hook in `BundleFile` block read; `acl-wasm` (emscripten ACL) for the game-specific ACL clip classes. Fixtures are third-party by nature → kept out of repo. | specific game |
| Blob-backed reads for big `.resS` | introduce `ByteSource` seam (`read(offset,len)`, `size`) here; `FileReaderSync` in a Worker keeps it **sync** — no async variant | OOM on big `.resS` |
| Shader | `unity-asset-reader-shader`: `shaderToText()`, AssetStudio's `ShaderConverter` text in TS: GL / Metal source, SMOL-V decoded and SPIR-V disassembled by a port of CSspv (BSD-2-Clause), no WASM. Direct3D programs (D3DCompiler) throw `UnsupportedError` (2026-10-16g); Unity 2021.3.10+ / 2022.2+ variant lists (`m_PlayerSubPrograms`) are written as the composite oracle writes them (2026-11-08a) | #242 |
| Spine export | `unity-asset-reader-spine`: per spine-unity `SkeletonDataAsset`, the skeleton data TextAsset (`skeletonJSON`), and per `SpineAtlasAsset` the atlas text (`atlasFile`) and page Texture2Ds (`materials[]._MainTex`), found by field names through type trees (3.8 to 4.2). No pixel or text conversion: pages go through the texture package. Type-tree-stripped builds are not readable (DLL reflection, §7). AssetStudio has no Spine export, so only the parts are checked against #233's goldens | #238 |
| Writing bundles | `unity-asset-reader-write`, ported from UnityPy: SerializedFiles with existing objects changed (none added or removed), **uncompressed** UnityFS bundles, the inverse of `readTypeTree()`, and saving the changed files of a loaded `env`. `UnityWeb`, `UnityRaw` and `UnityWebData` are not written | #340, owner's decision (2026-12-26a) |
| Texture encoders | `unity-asset-reader-encode`: RGBA to the plain formats in TS, to ETC and BC through etcpak and to ASTC (LDR) through astc-encoder, as WASM. No third encoder library | #341, owner's decision (2026-12-26a) |

## 5. Testing

- Runner: `tsx --test` (same as existing lib), tests in `packages/<pkg>/tests/`; fixtures and
  goldens shared from root `fixtures/`.
- **Golden oracle for parsing: UnityPy** (`pip install UnityPy`; MIT, cross-platform, scriptable).
  - One script `scripts/make-goldens.py` emits per fixture: raw file hashes (`env.files`), object
    table, typetree JSON (`read_typetree()`), RGBA hashes.
  - UnityPy also names the inputs of the export oracle.
- **Golden oracle for parsing files of Unity 6000.7 and later: Unity's own tools** (2026-12-26e), for
  those files only. The newest UnityPy on PyPI, 1.25.4, reads neither UnityFS format 9 nor
  SerializedFile format 26, and 1.26.0 (tagged, not on PyPI) no `[SerializeReference]` data in them.
  - `scripts/make-unity-tool-goldens.py` runs outside the package. It unpacks each 6000.7 fixture with
    `WebExtract` and prints its SerializedFiles with `binary2text`, both from the editor's
    `Data/Tools`. It records file hashes, type trees and values in
    `fixtures/unity-tool-goldens.json` (`fixtures/BUILDING.md` section 39).
  - Compared exactly, floats by their bits. Two things the tool does not print in full: floats inside
    `[SerializeReference]` data are compared to its 6 digits, and a char array by its length.
- **Golden oracle for export output: AssetStudio** at `c37af7d` (Razviar/assetstudio), the behavior
  source of truth itself, for images, models, audio, TextAsset files, shader text, fonts, videos and
  animation curves (2026-10-16b, 2026-10-16f, 2026-11-07a, 2026-11-07b, 2026-11-08c).
  - `scripts/make-export-goldens.py` builds that revision unmodified from a clone **outside the
    repo** (R2) in an external .NET 8 harness.
  - The harness runs AssetStudio's own exporters (`ExportTexture2D` and `ExportSprite` to PNG,
    `ExportMesh` to OBJ, `AudioClipConverter.ConvertToWav`, `ExportTextAsset`, `ExportShader`,
    `ExportFont`, `ExportVideoClip`, `ExportAnimationClip`) on every fixture object the UnityPy
    goldens list.
  - It records output hashes and sizes in `fixtures/assetstudio-export-goldens.json` only where
    AssetStudio reads the same input metadata as UnityPy.
  - No C#, NuGet package or FMOD library is committed (`fixtures/BUILDING.md` section 17).
  - Vulkan stages in SMOL-V encoding version 1 (Unity 2020.3+), which `c37af7d`'s decoder predates,
    have a hybrid oracle: aras-p/smol-v `6303e979` words and `c37af7d`'s CSspv text (2026-11-07c).
  - Shaders with variants in `m_PlayerSubPrograms` (Unity 2021.3.10+ / 2022.2+, all of Unity 6) have
    a composite oracle: UnityPy 1.25.4's type tree in `c37af7d`'s own converter (2026-11-08a).
- **Golden oracle for the humanoid muscle-to-bone conversion: the Unity editor** (2026-11-08e), for
  that conversion only; AssetStudio `c37af7d` has none.
  - `scripts/make-humanoid-goldens.py` runs outside the package on the Windows host. It opens a
    scratch project per fixture editor (its C# held in the script, R2). The editors can be recorded
    separately (2026-12-26d).
  - It loads the committed typed bundles with `AssetBundle.LoadFromFile`. It feeds each humanoid
    fixture clip's authored muscle and root values, at its keys and the midpoints between them, to
    `HumanPoseHandler.SetHumanPose` on the bundle's own prefab and Avatar, in batchmode without play
    mode.
  - `fixtures/humanoid-unity-goldens.json` records the inputs and every transform's local rotation
    and position (`fixtures/BUILDING.md` section 28).
  - Compared within the tolerance the owner sets on #319, not by float32 bits, a quaternion matching
    its negation; the golden carries no bound of its own.
- **Golden oracle for the values of a Mecanim clip between its keys: the Unity editor**
  (2026-12-26b), for `sceneToGltf()` only; AssetStudio stays the oracle of the keys and of
  `clipCurves()`.
  - `scripts/make-clip-sample-goldens.py` runs outside the package on the Windows host, in a
    scratch project per editor (its C# held in the script, R2).
  - It loads the committed typed bundles with `AssetBundle.LoadFromFile` and records what
    `AnimationClip.SampleAnimation` gives at and between the keys in
    `fixtures/clip-sample-unity-goldens.json` (`fixtures/BUILDING.md` section 35).
  - Compared within float32 rounding, a quaternion matching its negation.
- **Golden oracle for the pixels of texture mip levels, cubemap faces, texture array slices and
  3D texture depth slices: the Unity editor** (2026-11-10a), for those pixels only; AssetStudio `c37af7d` and UnityPy decode level 0 only. Class fields stay
  UnityPy's.
  - `scripts/make-texture-pixel-goldens.py` runs outside the package on the Windows host, in a
    scratch project per fixture editor (its C# held in the script, R2). The editors can be recorded
    separately (2026-12-26d).
  - It loads the committed bundles with `AssetBundle.LoadFromFile`, in batchmode under the
    bundle's own `-buildTarget`, and records `Texture2D.GetPixels32(mip)` of every level of every
    readable Texture2D in `fixtures/texture-pixel-unity-goldens.json` (`fixtures/BUILDING.md`
    section 29), and `Cubemap.GetPixels(face, mip)`, `Texture2DArray.GetPixels32(slice, mip)`,
    `Texture3D.GetPixels32(mip)` and `CubemapArray.GetPixels(face, arrayElement, mip)` (2026-12-26f) of
    every level of every face and slice of the readable Cubemap, Texture2DArray, Texture3D and
    CubemapArray objects in `fixtures/texture-layer-pixel-unity-goldens.json`
    (`fixtures/BUILDING.md` sections 32 and 38). The editor decodes compressed levels on the CPU, with no GPU (`-nographics`).
  - Uncompressed formats match exactly. A compressed format's levels, faces and slices match
    within the largest channel error that format has at level 0 of a plain Texture2D against the
    editor; no other tolerance.
- **Golden oracle for the pixels of PVRTC textures below 2 x 2 blocks: Imagination's own decoder**
  (2026-12-23b), for those textures only: under 16x8 pixels at 2 bpp or 8x8 at 4 bpp, on either
  side. AssetStudio and UnityPy stay the oracles of every other PVRTC texture.
  - `scripts/make-pvrtc-goldens.py` fetches `PVRTDecompressPVRTC` of powervr-graphics/Native_SDK
    (MIT) at `eadb2b7a7a5fc2432ead5ee64c6155e11764370c` (`framework/PVRCore/texture/`), builds it
    **outside the repo** and records its pixels of generated blocks, and the bytes it consumed, in
    `fixtures/pvrtc-small-goldens.json` (`fixtures/BUILDING.md` section 33). None of its C++ is
    committed.
  - Compared exactly.
- **Golden oracle for the pixels of generated BC6H blocks: Microsoft's DirectXTex** (2026-12-23f),
  for unsigned BC6H only. AssetStudio stays the reference for the BC6H fixture.
  - `scripts/make-bc6h-goldens.py` fetches `D3DXDecodeBC6HU` of microsoft/DirectXTex (MIT) at
    `95231b6eec2af31d74ef71454059efcac9402849`, builds it **outside the repo** and records its half
    floats of generated blocks of all 14 modes in `fixtures/bc6h-block-goldens.json`
    (`fixtures/BUILDING.md` section 34). None of its C++ is committed.
  - Compared exactly, each half float rounded to the nearest 8-bit value.
- **Written files, encoded textures and brotli have no golden files** (2026-12-26a). The expected
  value is the test's own input, never this library's output:
  - Written files: with nothing changed, a SerializedFile equals its input byte for byte, and an
    object written through its type tree equals its own bytes (exceptions are listed with their
    reason). Changed files and bundles are read back with core and compared with the original and
    the change. UnityPy also reads such outputs once, outside the package; the PR records the
    result.
  - Encoded textures: encoded, then decoded with `unity-asset-reader-texture`, whose decoders have
    their own oracles, and compared with the **source picture**. Plain formats match it rounded to
    the format's bits. Compressed formats reach a PSNR per format, which the PR measures and the
    test fixes as a lower limit.
  - Brotli: the test compresses a fixture with `node:zlib`; the node package reads it as it reads
    the fixture itself.
  - Not checked: that a Unity player loads a written file or an encoded texture. The README of
    `packages/write` says so.
- Goldens generated **once**, committed. The oracle is not a dependency of the package or CI.
- Typetree comparison normalization (both sides): int64 → decimal string; floats compared by float32
  bit pattern (NaN/-0 safe), not by printed text; byte arrays → hex or hash.
- Fixtures: small bundles per (compression × editor version × texture family), zipped like
  `samples.zip`, built with own Unity Editor projects.
- Browser: M0 esbuild guard + one Playwright smoke loading `examples/cdn.html` (M3), and one
  Playwright test of the GitHub Pages demo `docs/index.html` (#209). No per-feature browser suite.

## 6. Risks

| Risk | Mitigation |
|---|---|
| `lzma1` API/perf mismatch | 2h spike at start of M1 with a numeric bar (both stream shapes, ≥ 20 MB/s); fallback is a known recipe |
| Fixture licensing (game assets) | build own fixtures with Unity Editor (2019.4/2020.3/6000; `fixtures/BUILDING.md`); never commit third-party game data. Consequence accepted: old format versions and game variants ship untested-by-fixture. |
| Oracle is wrong / disagrees with AssetStudio | UnityPy and AssetStudio are independent implementations; on a parsing mismatch, cross-check with AssetStudio and record the verdict next to the golden. Export goldens come from AssetStudio itself (§5); where it misreads an input (its TextureFormat enum is off by one from 66) or cannot load a fixture, that object gets no export golden and the reason is recorded instead |
| 64-bit values | D9: `bigint` for all int64 fields + pathIDs; offsets as `number` with `> 2^53` guard throw |
| Memory in browser | zero-copy `subarray` everywhere, never `slice` (note: a `subarray` pins its whole parent buffer); size guard throw; `ByteSource` seam deferred to M6 |
| Main-thread jank | D4: Worker usage in docs + example |
| Moving a published package breaks its build or tarball | own M0 issue, no source changes in the same PR, `npm pack --dry-run` diff must be empty, Docker `build:wasm` rerun once after the move |
| Two copies of core in one app (feature package pulls its own) | core is a `peerDependency` of feature packages, never a `dependency`; the CLI is no library, so nothing imports it next to an app's own core (D7, 2026-11-10b) |
| Scope creep toward full AssetStudio | M6 items need a named consumer, or the owner's decision (2026-12-26a), before starting |

## 7. Explicitly not doing

- C#→WASM, FBX, Mono.Cecil DLL reflection, YAML export, LZMA/LZ4 *compression*, brotli in core and
  browsers, LZHAM, UnityArchive, GUI, multi-threading, JPEG encoding.
- Writing bundles (uncompressed) and brotli in Node left this list with the 2026-12-26a revision.
- PNG encoding left this list with #234, see the 2026-10-16c revision.
- "GUI" means a graphical application; the command line tool (`packages/cli`, 2026-11-10b) is not
  one.

**Core to 1.0: ~16–21 working days.**

## 8. Tracking (GitHub)

- Issues live in this repo (`fatal10110/unity-asset-reader` — D8). No transfer needed.
- Milestone epics (each has its tasks as sub-issues): M0 #6 · M1 #10 · M2 #21 · M3 #28 · M4 #36 · M5
  #42 · M6+ #46
- Labels: `epic`, `area:{bundle,serialized,texture,codec,node,infra}`, `backlog`.

### Revision log

Each entry starts with its revision id: the date, plus a letter when a day has several. Entries are
mostly in date order. Two entries share the id 2026-09-21c: the externalization rule (#71) and the
LZMA spike outcome (#13).

**Revision 2026-09-21c** (#71): §2 states the externalization rule for `rollup.reader.mjs` —
declared `dependencies`/`peerDependencies` are external, everything else is bundled.

**Revision 2026-09-21b** (monorepo, D7/D8 rewritten):

- New M0 issue #55 for the workspaces conversion + package move (#7 → scaffold reader packages,
  depends on #55; #8 → guards for core/texture + R14; #9 → root `verify` CI).
- #6–#9 re-scoped to `packages/*` and root `verify`; every implementation issue names its package.
- #28/#29–#35 split core/texture; #32 decoder is a regular dependency; #43 → `packages/node`;
  #44/#45 multi-package docs and lockstep publish; M6+ items (#47–#52) each name their own package.
- Milestones M0/M5 retitled. PR #54 (single-package scaffold) is superseded by the re-scoped #7.

Issue edits applied for the previous revision (2026-09-21, via `gh`):

- #6, #7, #9 → scaffold + CI scoped to `unity-asset-reader/` subdir (D8).
- #8 → adds no-C# guard (D2).
- #10, #21, #28 → epic goals/done-criteria aligned.
- #11 → `BinaryReader` only; `ByteSource` moves to #51.
- #13 → both LZMA stream shapes + 20 MB/s bar.
- #15 → gzip/zlib only; zstd moves to #50.
- #18 → drop UnityArchive (throw unsupported).
- #20 → UnityPy harness + normalization; do first in M1.
- #19, #22, #23, #25, #32, #36 → "match AssetStudio" → "match goldens (#20)".
- #35 → example runs reader in a Worker.
- #6–#52 → footer: "clean-room" → MIT-derivative wording + UnityPy oracle + no-C#→WASM rule.

**Revision 2026-09-21c** (M1 spike #13 resolved): LZMA is **`lzma1`**, not the `LzmaDec.c` WASM
fallback.

- The spike measured it correct on both stream shapes but at ~10 MB/s against a 20 MB/s bar. The bar
  is retired rather than met, because the WASM route would put WASM in `packages/core` (forbidden by
  §2 and the AGENTS.md core row) and D4 already routes big bundles through a Worker.
- The WASM fallback becomes on-demand M6 work (#69), to be built only on a real complaint or a
  measured regression on genuine bundles.
- §1's LZMA row and the M1 LZMA bullet record the outcome; §2's "LZMA fallback, M6" line was already
  consistent and now names the issue.
- Also recorded: `lzma1` does not throw on truncated input, so #14's wrapper must assert output
  length itself (R9).

**Revision 2026-09-26** (#81, #82): M2 fixtures are editor-built with 2019.4.41f2 (SerializedFile
format 21), 2020.3.30f1 and 6000.3.25f1 (format 22).

- Only the bundles are committed; the Unity project stays local and `fixtures/BUILDING.md` carries
  its sources (R2).
- The M2 format-version claim and the §6 licensing row name these editors.
- Also recorded: UnityPy cannot fully read a v1 `[SerializeReference]` registry (≤ 2020.3), so
  `make-goldens.py` records an `oracleNote` for that case (#25); `files` goldens hash raw node
  bytes, not UnityPy's re-serialization (#81).

**Revision 2026-09-27** (#35, PR #151): M3's `examples/cdn.html` criterion no longer requires
jsDelivr. The reader packages are first published in M5 (#45), so M3 proves the page against this
repo's builds behind `examples/serve.mjs`, a local stand-in for jsDelivr's `/+esm`; the live
jsDelivr check is #150, in M5.

**Revision 2026-09-27b** (#34, PR #156): the texture package's optional sprite tight-mesh fill is
derived from ImageSharp.Drawing v1.0.0-beta15 (Apache-2.0, Six Labors), kept by maintainer decision
because it makes the mask match AssetStudio pixel-for-pixel.

- `unity-asset-reader-texture` therefore declares `"license": "MIT AND Apache-2.0"` and ships
  `LICENSE-APACHE` plus a `NOTICE` stanza; the derived code carries a per-file Apache-2.0 header.
- Core, node and `texture2ddecoder-wasm` stay MIT. D1 notes the exception.

**Revision 2026-09-27c** (#174, maintainer decision): every package ships under **one version**, and
the decoder is renamed so the family starts together at **1.0.0**.

- `texture2ddecoder-wasm` becomes `unity-asset-reader-decoder` (folder `packages/decoder`) at 1.0.0
  with its public API unchanged; only the npm name and version change.
- The reader packages are 1.0.0 too, and all four are released together from now on.
- `texture2ddecoder-wasm` stays at 1.2.2 on npm; after the first publish the maintainer deprecates
  it with a pointer to the new name (not done from the repo).
- Reverses D7's "keeps its npm name, API and 1.x version line" and "versions independently", D8's
  `packages/texture2ddecoder-wasm/` path, and R13's "keeps its npm name". D7, D8, §1, §2, M0, M3 and
  M5 now name the new package.

**Revision 2026-09-28b** (#183, maintainer decision): the reader gets a TypeScript-style high-level
API before 1.0 (§3 "High-level API"):

- `load()` takes bare bytes and single inputs;
- `open()` fetches or reads input asynchronously and then calls `load()`;
- `env.assets()` yields every object as an `Asset` (plain data with a `type` discriminant and a lazy
  `data`);
- `env.get(path)` looks assets up by container path.

The design is data plus free functions, with no per-class methods; the low-level API stays
alongside. D4 and R5 now read "parsing is sync; `open()` (loading input) and texture decoding are
async", and D3 / R4 name the WHATWG globals `open()` uses. §2 lists `asset.ts` and `open.ts`.

**Revision 2026-09-28a** (#182, maintainer decision): reverses the naming and versioning half of
2026-09-27c.

- The decoder goes back to its published name **`texture2ddecoder-wasm`** and keeps **its own
  version line**; its next release is 1.2.3 (#137, #149).
- `unity-asset-reader-decoder` was never published and is dropped; there is no migration and no
  `npm deprecate`.
- The three reader packages stay in lockstep and start at 1.0.0; `unity-asset-reader-texture`
  depends on `texture2ddecoder-wasm@^1.2.3`, so decoder 1.2.3 is published before the readers'
  1.0.0.
- The folder stays `packages/decoder`.
- Releases use two tag families, `unity-asset-reader@<v>` and `texture2ddecoder-wasm@<v>`, because
  the decoder's old `v1.x` tags exist.
- D7, D8, §1, §2, §3, M3, M5 and R13 name `texture2ddecoder-wasm` again.

**Revision 2026-09-28c** (#192, maintainer decision): **no shared version**. `unity-asset-reader`,
`unity-asset-reader-texture`, `unity-asset-reader-node` and `texture2ddecoder-wasm` each version
independently; the readers are no longer in lockstep.

- A release is **a change of `version` in a package's `package.json`**, merged to `main`.
- The release workflow publishes each package whose version changed and is not on npm yet, in
  dependency order (decoder, core, texture, node), after checking that each one's ranges on other
  packages of this repo (`dependencies`, `peerDependencies`) are satisfied on npm or by a package
  published earlier in the same run.
- A pull request that changes a `package.json` runs the same plan as a dry run, without environment,
  secrets or OIDC token.
- `workflow_dispatch` publishes every version not on npm yet (the first release, recovery).
- After each publish the workflow pushes a `<name>@<version>` tag as a record; nothing triggers on
  tags.
- Replaces the lockstep versioning and the tag-triggered, family-based releases of #175 and
  2026-09-28a. Versions are unchanged: readers 1.0.0, decoder 1.2.3.
- D7, D8, M5 and the rules (R13, Git and PRs) updated.

**Revision 2026-10-06** (#153, PR #227, maintainer decision): a second Apache-2.0 exception, handled
like #34's.

- The texture package's variant-atlas resize (`packages/texture/src/resize.ts`) is derived from
  SixLabors ImageSharp 2.1.3 (Apache-2.0, Six Labors), the version AssetStudio resizes a variant
  atlas with, kept because it makes the resized sprite match AssetStudio's to the byte.
- It carries a per-file Apache-2.0 header and a `NOTICE` stanza; `unity-asset-reader-texture` stays
  `"MIT AND Apache-2.0"` with the same `LICENSE-APACHE`.
- D1 names both exceptions.

**Revision 2026-10-16** (#235, PR #243, maintainer decision): **Unity 2019.1 is the supported
floor.**

- The M2 format-version claim said parse code is ported for all versions upstream handles. It now
  holds for the container, SerializedFile and type tree code and for the class readers already
  shipped, which keep their older paths (nothing is removed).
- A class reader added from now on (`Mesh`, #235; `Shader`, #237) ports only the 2019.1+ layouts of
  its class and refuses an older version with `UnsupportedError` (kind `"Unity version"`);
  `readTypeTree()` still reads such an object from its type tree.

**Revision 2026-10-16b** (#233, maintainer decision): AssetStudio at `c37af7d`, executed outside the
repo (R2), is the golden oracle for **export output** (images, models, audio, shader text).

- Reason: it is already the behavior source of truth, and section 15 of `fixtures/BUILDING.md`
  already runs its pinned methods in an external .NET 8 harness (#221, #230).
- UnityPy stays the oracle for parsing goldens and names and checks the harness inputs.
- `scripts/make-export-goldens.py` is the one entry point. It writes
  `fixtures/assetstudio-export-goldens.json` (PNG pixels, OBJ and WAV hashes and sizes), each entry
  matched on the UnityPy input metadata as `make-goldens.py` matches its cross-checks.
- Shader text has no fixture yet and is left to #52.
- The header, §5, the §6 oracle risk row and R12 name the harness. Replaces §5's "use [AssetStudio]
  only to cross-check disagreements, not in the harness".

**Revision 2026-10-16c** (#234, maintainer decision): **PNG encoding is in scope**; §7 keeps only
JPEG encoding.

- `unity-asset-reader-texture` exports `encodePng(image)`, an RGBA8 `RgbaImage` (top row first) to a
  PNG file.
- It stays sync (D4) and browser-safe (D3, R4), so `CompressionStream` is out, and it adds no
  dependency (§1, R8).
- The zlib stream holds stored deflate blocks, so the file is about the size of the raw pixels, and
  callers who want smaller files keep using an image library.
- D5 is unchanged: core encodes no images (it writes glTF since 2026-11-08d).
- Tested against AssetStudio's PNG exports in `fixtures/assetstudio-export-goldens.json`
  (2026-10-16b), pixels compared, not file bytes.

**Revision 2026-10-16d** (#239, PR #249, maintainer decision): a feature package's peer range on
core may name the oldest core it works with, `^<major>.<minor>.<patch>`, instead of `^<major>`, as
the texture package's range on the decoder does; it never admits another major.

- `unity-asset-reader-mesh` peers on `^1.2.0`, the first core that decodes `MeshData`.
- The release plan already refuses a package whose range is neither on npm nor met by a package
  released earlier in the same run, so a feature package never ships ahead of its core.
- Also from PR #249: a new package enters the release order at version `0.0.0`, which the release
  workflow never publishes; its first release is a bump to 1.0.0 (RELEASING.md).
- D7 updated.

**Revision 2026-10-16e** (#236, PR #248): §2 lists `packages/audio` (`unity-asset-reader-audio`, the
M6 audio item's own package per D7), isomorphic and sync, and the `resolve({ browser: true })` line
names it and `mesh`. R4 names both, as `check:browser` already holds them to it. Audio enters the
release order at `0.0.0` (2026-10-16d) and peers on `^1`.

**Revision 2026-10-16f** (#238): M6 gets a **Spine export** row and its package,
`unity-asset-reader-spine` (`packages/spine`, §2), a feature package on core as a peer dependency
(D7, R14), isomorphic like core.

- It groups what spine-unity stores per skeleton: the `SkeletonDataAsset`'s skeleton data TextAsset,
  and per `SpineAtlasAsset` the atlas text TextAsset and the page Texture2Ds of its materials.
- It finds them by MonoBehaviour field names read through type trees, so bundles built without type
  trees are not readable (§7, Mono.Cecil).
- AssetStudio has no Spine export: the grouping is checked against the table `fixtures/BUILDING.md`
  writes before the build, and its parts against #233's export goldens, which now also cover every
  fixture TextAsset (`ExportTextAsset`).

**Revision 2026-10-16g** (#242): the M6 **Shader** row is `unity-asset-reader-shader`
(`packages/shader`, §2), a feature package on core as a peer dependency (D7, R14), `^1.2.0`
(2026-10-16d), isomorphic and sync like core (D3, D4, R4).

- `shaderToText()` writes AssetStudio's `ShaderConverter.Convert()` text in pure TypeScript, without
  the spirv-cross WASM the row planned.
- Vulkan programs are SMOL-V decoded and disassembled by a hand-port of the CSspv disassembler
  AssetStudio vendors, whose BSD-2-Clause license makes the package `MIT AND BSD-2-Clause` (no
  runtime dependency, §1).
- Direct3D programs throw `UnsupportedError` (AssetStudio needs Windows' D3DCompiler or
  HLSLDecompiler for them, R9).
- So do shaders whose variants are in `m_PlayerSubPrograms` (Unity 2021.3.10, 2022.1.13, 2022.2 and
  later, so every 6000 fixture), which AssetStudio's converter does not read: there is no oracle
  text for them, as `c37af7d` skips every 6000+ Shader.
- #233's harness exports every fixture Shader with `ExportShader`, except those with Direct3D
  programs, whose text depends on the host.

**Revision 2026-11-07a** (#275, maintainer-approved in the 2026-11-07 parity wave): the export
oracle of §5 also runs `ExportSprite` (`Sprite.GetImage()`) on every fixture Sprite, so
`decodeSprite` is checked against AssetStudio's executed sprite PNGs, not only UnityPy's crop and
hand-kept hashes.

- Where the package differs from `GetImage()` by design, the script records the verdict next to the
  golden (§6) and the tests compare the golden with what `GetImage()` cuts.
- The by-design differences: it merges an ETC1 split alpha texture (#152); it cuts a sprite's own
  variant atlas, where AssetStudio's loader moves the sprite to its master atlas (#153).

**Revision 2026-11-07b** (#277, maintainer-approved in the 2026-11-07 parity wave): the export
oracle of §5 also runs `ExportFont` on every fixture Font and `ExportVideoClip` on every fixture
VideoClip. So core's `m_FontData` and video bytes (inline or from the bundle's `.resource` node, as
core resolves them) are checked against the files AssetStudio writes, not only against UnityPy's raw
data.

**Revision 2026-11-07c** (#260): SPIR-V words of SMOL-V streams with encoding version 1 or later
(header `0x01xxxxxx`, Unity 2020.3+) come from aras-p/smol-v `6303e979` (MIT/Unlicense)
`smolv::Decode`, built outside the repo (R2).

- Their text is `c37af7d`'s CSspv `Disassembler` run by the #233 harness on those words, framed as
  `SpirVShaderConverter.Convert`.
- Goldens record word hashes per stage and the text.
- Version-0 streams stay on `c37af7d`; the harness checks that smol-v with
  `kDecodeFlagUse20160831AsZeroVersion` reproduces them word for word.
- Where CSspv cannot disassemble a program, the golden keeps `// disassembly error`.
- `packages/shader` ports `smolv::Decode`'s version-1 path (MIT) and keeps AssetStudio's for version
  0, so 2026-10-16g's "Vulkan programs are SMOL-V decoded and disassembled" now holds for 2020.3
  too.

**Revision 2026-11-08a** (#259): shaders that list their variants in `m_PlayerSubPrograms` (Unity
2021.3.10+, 2022.1.13+, 2022.2+, so every Unity 6 build) get text, replacing 2026-10-16g's
`UnsupportedError`.

No MIT fork pins `c37af7d`-format text for them, and `c37af7d`'s `Shader` reader skips every 6000+
Shader, so their oracle is a composite, run by the #233 harness:

1. UnityPy 1.25.4 (it also reads SerializedFile format 23) reads the Shader's type tree.
2. The harness fills `c37af7d`'s own `SerializedShader` with it, by field name.
3. Each distinct (`m_BlobIndex`, `m_GpuProgramType`) of a stage's `m_PlayerSubPrograms`, its groups
   in order, where it first appears, becomes one `SerializedSubProgram` of hardware tier 0 after the
   stage's `m_SubPrograms`.
4. `c37af7d`'s `ShaderSubProgram(reader, false)` reads each blob entry those name (it reads the
   entries of 6000.3.26f1, version 202012090, and 6000.6.4f1, version 202605290). The blob's other
   entries are the variants' parameters (`m_ParameterBlobIndices`), which do not read as programs
   and are not written, as `c37af7d` writes no `m_Parameters`.
5. `c37af7d`'s `ShaderConverter.ConvertSerializedShader` writes the text, after its header; Vulkan
   programs go through 2026-11-07c's hybrid.

So the layout is `ConvertSerializedSubPrograms`' without `hw_tierNN`: each blob index and type has
one variant. The layout rule (3) is ours; everything else is `c37af7d`'s code on UnityPy's input.
Goldens carry `"oracle"`. Shaders with variants in `m_SubPrograms` stay on `c37af7d` unchanged. A
shader `c37af7d`'s converter fails on (a property of type `Int`) still gets no golden and is still
refused.

**Revision 2026-11-08c** (#304, maintainer decision 2026-11-08 on #49, option A): the M6 animation
row gets its package, `unity-asset-reader-animation` (`packages/animation`, §2).

- It is a feature package on core as a peer dependency (D7, R14), `^1.3.0` (2026-10-16d: the first
  core with #302's and #303's readers), entering the release order at `0.0.0`, isomorphic and sync
  like core (D3, D4, R4), no runtime dependency (§1).
- The `resolve({ browser: true })` line and R4 name it, as `check:browser` holds it to them.
- Its `clipCurves(env, clip)` returns plain curve data (per curve the path, attribute, class id and
  keyframes; the events), ported from AssetStudio's `AnimationClipConverter`,
  `AnimationClipExtensions.Convert`/`FindTOS`, `CustomCurveResolver` and `MuscleHelper`.
- Humanoid curves stay named muscle attributes, with no muscle-to-bone conversion (#306) and no YAML
  (§7).
- §5's export oracle also runs `ExportAnimationClip` on every fixture AnimationClip. The harness
  records the `.anim`'s sha256 as a check and dumps the curve lists and events from the clip after
  `Convert()` as float32 bits, since .NET 8 under en-US prints infinite slopes as the infinity sign.
- One deviation from `c37af7d`: its single `UInt32` `StreamedClip.curveCount` is the split
  `curveCount` + `discreteCurveCount` since 2022.3.19, so the dense and constant curves follow both
  counts here; no fixture has discrete and dense or constant curves together.
- 6000.6 (format 23) has no oracle; a cross-editor test holds its clips to the other editors'.

**Revision 2026-11-08b** (#302, maintainer decision 2026-11-08): the M6 animation row covers stock
Unity clips only: `AnimationClip`, `Animator`, `Avatar` and the controllers as Unity writes them
(streamed, dense and constant curves), pure TS, fixtures from our own Unity projects and checked by
the §5 oracles.

- ACL decompression (`acl-wasm`) moves to the game variants row (#50).
- Unity never writes ACL clips; AssetStudio reads them only as game-specific classes (`MHYACLClip`,
  `GIACLClip`, `LnDACLClip`) behind an explicit game profile, so they share #50's trigger, its
  third-party fixtures and its own WASM build.

**Revision 2026-11-08d** (#317, maintainer decision 2026-11-08): core holds a sync, isomorphic,
dependency-free glTF 2.0 `.glb` writer, `GltfWriter` (`packages/core/src/gltf/`, §2).

- It provides buffers, accessors, meshes, nodes with translation, rotation and scale, skins, morph
  targets and animations (`LINEAR`, `STEP`, `CUBICSPLINE`), as building blocks only.
- Unity-specific choices (the left-handed to right-handed conversion, which attributes a `Mesh`
  keeps, how a scene or a clip maps to nodes and channels) stay in the feature packages.
- It is in core because more than one package exports glTF (`unity-asset-reader-mesh`'s
  `meshToGltf`, the glTF scene and animation export of #306), and a writer of plain data needs no
  WASM, no platform API and no dependency (D3, D4, §1).
- It was `unity-asset-reader-mesh`'s own `gltf.ts`; `meshToGltf` keeps its API and is built on it,
  its output byte for byte the same.
- Not a port: AssetStudio exports FBX, so the Khronos glTF 2.0 specification is the reference and
  the Khronos glTF validator (a dev dependency) checks the files the tests build, as for
  `meshToGltf` (§5's oracles have no glTF).
- D7 and §2 updated; 2026-10-16c's "core encodes nothing" now reads "core encodes no images": D5 is
  about images and still holds.

**Revision 2026-11-08e** (#318, maintainer-approved 2026-11-08): for the humanoid muscle-to-bone
conversion only (#319), the oracle is the Unity editor itself. AssetStudio `c37af7d` has no such
conversion (`MuscleHelper` only names muscles) and UnityPy none either.

- Its goldens are recorded by an oracle script outside the package,
  `scripts/make-humanoid-goldens.py`, never by this library (R12).
- In each fixture editor, in batchmode without play mode, the script runs
  `HumanPoseHandler(avatar, root).SetHumanPose` on the committed bundle's own `humanoid` prefab and
  Avatar, with each humanoid fixture clip's authored values at its keys and midpoints.
- Feeding the authored values keeps curve evaluation, clip compression and root motion baking out of
  the golden.
- The C# lives in the script, not in a `.cs` file (R2).
- Unlike §5's other goldens they are compared with a tolerance (a quaternion matches its negation),
  not float32 bits: the conversion is Unity's float math, which a port reproduces only
  approximately.
- The bound and its metric are the owner's decision on #319 (proposed there: rotation angle ≤ 1e-3
  rad, position ≤ 1e-4 × humanScale); this revision fixes no number.
- §5 and R12 name it.

**Revision 2026-11-10a** (#331, maintainer-approved 2026-11-10): for the pixels of texture mip
levels past the first (and, in the next #331 PR, of Cubemap faces, Texture2DArray slices and
Texture3D slices), the oracle is the Unity editor. AssetStudio `c37af7d` decodes level 0 only and
has no Cubemap, Texture2DArray or Texture3D class; UnityPy 1.25 reads the fields but exports
level 0 only.

- Class fields stay UnityPy's (`make-goldens.py`, `make-modern-goldens.py`); level 0 stays
  AssetStudio's export golden.
- The pixels are recorded by an oracle script outside the package,
  `scripts/make-texture-pixel-goldens.py`, never by this library (R12). In each fixture editor,
  in batchmode under the bundle's own `-buildTarget`, it records `GetPixels32(mip)` of the
  committed bundles' readable textures. The C# lives in the script (R2).
- A probe first showed the editor decodes compressed Android formats (ASTC, ETC2) loaded on
  Windows on the CPU, under `-nographics` too (`fixtures/BUILDING.md` section 29).
- Comparison: uncompressed formats exactly; a compressed format's levels within the largest
  channel error that format has at level 0 against the editor. No other tolerance.
- Owner ruling 2026-11-11 on #331
  (https://github.com/fatal10110/unity-asset-reader/issues/331#issuecomment-6788141425): two
  listed exceptions, nothing else. `ASTC_4x4` within 1 of the editor, only where measured:
  `Cubemap.GetPixels` (all four editors), `Texture3D.GetPixels32` (2020.3, 6000.3, 6000.6) and
  2019.4's `Texture2DArray.GetPixels32`. 2019.4's `ETC2_RGBA8` cubemap level 3 (2x2), where the
  editor returns the bottom row twice, is checked against the 2020.3 editor's pixels of the
  byte-identical level (`fixtures/BUILDING.md` section 32).
- UnityPy's Texture2DArray slice decode is a second check at level 0 for the next PR.
- §5, R12, `CLAUDE.md` and `fixtures/README.md` name it.

**Revision 2026-11-10b** (#338, owner-approved 2026-11-10 on the issue): a command line tool, the
new package `unity-asset-reader-cli` (`packages/cli`, bin `unity-asset-reader-cli`).

- It is an application, run through `npx`: it takes `unity-asset-reader`,
  `unity-asset-reader-node`, `-texture`, `-audio`, `-mesh` and `-shader` as regular
  `dependencies`, with the `^` ranges of their current versions. As a peer, `npx` would install it
  without them. Every library keeps core as a peer dependency: this is the one exception, written
  into D7, §1, §6 and R14.
- No third-party runtime dependency: `node:util`'s `parseArgs` and `node:fs`. Node only, like
  `packages/node`, so `check:browser` does not cover it (R4).
- Input: one file or directory, through `loadPath()`; a directory covers multi-file loads with
  sidecars and cross-bundle pointers. Several paths and globs are refused.
- The bin is not `unity-asset-reader`: `npx unity-asset-reader` resolves core, which has no bin
  and stays isomorphic (R4).
- Its tests run the built bin on committed fixtures and compare what it writes with the library
  calls' output; no golden of its own.
- §1, §2, D7, §6 and R14 updated; §7's "GUI" does not cover it. Version 0.0.0 until its first
  release.

**Revision 2026-11-26a** (#348, owner-approved 2026-11-11 on the issue): gzip and zlib move from
`fflate` to the platform's `DecompressionStream`, and gzip unwrapping moves from `load()` to
`open()`.

- `gunzip()` and `unzlib()` return promises. `DecompressionStream("gzip")` / `("deflate")` is in
  every target (browsers, Workers, Deno, Node.js 18+), native and checks the trailer (CRC32 and
  ISIZE, Adler-32) itself; a rejection is a `CorruptError` (R9). `fflate` and the CRC32 /
  Adler-32 checks written around it are removed: core's one runtime dependency is `lzma1`.
- D4: `open()` unwraps a gzip-wrapped input, as often as it is wrapped, before its sync `load()`.
  The file keeps its name, so a wrapped leaf keeps the `.gz` one, as upstream's `DecompressGZip`
  does. `load()` refuses gzip with an `UnsupportedError` naming `open()` and `gunzip()`. Nothing
  that parses is async.
- `unity-asset-reader-node`'s `loadPath()` stays sync and keeps reading gzip: it unwraps with
  `node:zlib`'s sync `gunzipSync`, which only a Node.js package may use (R4). The CLI reads
  through `loadPath()`, so it keeps reading gzip too.
- Breaking for `unity-asset-reader` (2.0.0): `gunzip()` / `unzlib()` are async, `load()` refuses
  gzip.
- §1, D4, the §2 externalization note and M1 updated; R5 names `gunzip()` / `unzlib()`.

**Revision 2026-11-26b** (#337, owner-approved 2026-11-26 on the issue): compressed PNG output
through the platform's `CompressionStream`, amending 2026-10-16c.

- `unity-asset-reader-texture` also exports `encodePngCompressed(image)`, an async function
  returning a promise of a PNG file of the same pixels as `encodePng(image)`. Each row is filtered
  (None, Sub or Up, per row) and deflated by `CompressionStream("deflate")`, whose zlib stream is
  the `IDAT` chunk. It is in every target (Chrome 80+, Firefox 113+, Safari 16.4+, Workers, Deno,
  Node.js 18+) and adds no dependency (§1, R8).
- `encodePng` is unchanged: sync, stored deflate blocks, no dependency. A separate function, not
  an option, so `encodePng`'s return type never depends on an argument.
- 2026-10-16c's "`CompressionStream` is out" no longer holds for this function; the rest of that
  revision stands.
- D4 is unaffected: encoding is not parsing, and texture work is already async. D3 and R4 hold:
  `CompressionStream` is declared locally, as core declares `DecompressionStream`.
- Tested by decoding its output with `node:zlib` (in the tests only) to the same pixels as
  `encodePng`'s and AssetStudio's PNG exports in `fixtures/assetstudio-export-goldens.json`.
- §1 updated; R5 names `encodePngCompressed()`.

**Revision 2026-12-22** (#399): one shape for partial results, for #399, #381, #383, #384, #390 and
#396. The first bullet is the owner's decision; the PR for #399 fixes the rest.

- An API that can go on without an item it cannot read takes
  `onError?: "throw" | "skip" | ((failure: { where, error }) => void)`, default `"throw"`; a
  callback means skip and report. It extends the option `images()` already has. Existing return
  types do not change, and `Env` also keeps what it left out in `env.errors`.
- §3 "Partial results" has the types, the rules and each API's items. Core exports `OnError`,
  `Failure` and `FailureWhere`.
- First use: core's `decodeMesh(reader, { onError })`, which leaves out a submesh it cannot decode,
  such as lines or points. AssetStudio fails the whole mesh, and so does the default.
- R9 stands: nothing is left out unless the caller asked for it.

**Revision 2026-12-22b** (#433): under `onError`, one unreadable `AssetBundle` object no longer makes
`env.get()` and `asset.path` throw for the assets of every file. The first bullet is the owner's
decision; the PR for #433 fixes the rest.

- Both skip the object. It is reported once, through the callback and in `env.errors`, with `file`,
  `container` and `pathId`. Under `'throw'` nothing changes.
- `env.errors` held files only. It stays complete whenever it is read, so reading it now also reads
  the `AssetBundle` objects, except under `'throw'`. The alternative, a list that grows at the first
  `env.get()`, would look complete before it is.
- §3 "Partial results" updated.

**Revision 2026-12-22c** (#395): an asset gets one method, `asset.release()`. That it is a method,
and that there is no `cache` option, is the owner's decision; the PR for #395 fixes the rest.

- It drops the cached `data`, so that going through a large env does not hold the data of every
  asset. The next access reads the object again, into a new object. Without a release, every access
  still returns the same object.
- `name` and `path` stay cached: they are small, and `data` is what takes the memory.
- What an asset can be turned into is still a free function taking it.
- `Env` builds an `Asset` when it is first asked for, not all of them at once.
- §3 "High-level API" updated.

**Revision 2026-12-22d** (#392): which of core's exports are contract, and what a caller may change.
The first three bullets are the owner's decisions; the PR for #392 fixes the rest.

- No export is removed and no signature narrowed, so this needs no major version. An export that
  exists only for the feature packages is marked `@internal` and listed as such in core's README.
  There is no separate `unity-asset-reader/internal` entry point.
- `env.objects` no longer shares the array `env.assets()` reads. It is not frozen.
- `asset.data` stays one shared object, documented as read-only. `asset.release()` gives a fresh
  one.
- Internal are `crc32`, `formatSingle`, `formatSingleInvariant`, `GltfWriter` and the `Gltf*` types.
  An internal export may change in a minor version, as long as every published feature package whose
  peer range allows that version keeps working.
- Contract, though feature packages use them too, is what core's README tells callers to use:
  `resolveOrThrow`, `isResourceFileName`, `BinaryReader`, the block decompressors and the
  `to*Fields` functions.
- `stripInternal` stays off: it would drop these exports from the types the feature packages compile
  against.
- §3 updated.

**Revision 2026-12-22e** (#446, owner's decision): the decoder's tarball gains two type files,
`dist/index.d.mts` and `dist/index.d.cts`.

- They are the one exception to "keeps its tarball file set" (R13). Every other file stays,
  `dist/index.d.ts` included.
- Reason: one `index.d.ts` served `import` and `require()` alike, so TypeScript read the types of the
  ESM entry as CommonJS under `node16` / `nodenext` resolution. The reader packages had the same
  problem (#393).
- The name, the exports, the functions, the `wasm/` layout and the 1.x version line do not change
  (D7).
- `check:types` now covers the decoder too. R13 updated.

**Revision 2026-12-22f** (#401): the CLI writes animated scenes, Spine skeletons, fonts and videos.

- It takes `unity-asset-reader-animation` and `unity-asset-reader-spine` as regular `dependencies`
  too, as 2026-11-10b set for the others. No third-party runtime dependency; `gltf-validator` is a
  dev dependency, as in the packages whose tests use it.
- `extract` without options writes the same six classes. `--scene`, `--spine` and
  `--type Font,VideoClip` select the rest.
- `--scene` writes a `.glb` per root GameObject, and per GameObject below it that plays clips of its
  own, with the clips AssetStudio's `ModelConverter` collects for it. An override controller's own
  clips are added to those of the controller it overrides, where AssetStudio takes only the latter.
- Font and video files are AssetStudio's (`ExportFont`, `ExportVideoClip`), so they are checked
  against its export goldens, and so are the parts of a Spine skeleton. No Spine runtime is a
  dependency: the tests check that an atlas's pages lie next to it under the names it gives.
- §2 updated.

**Revision 2026-12-22g** (#400): `open()` can be cancelled and reports its progress.

- §3 gains "Cancel and progress": the options `signal` and `onProgress`, for `open()` only. `load()`
  is sync (D4), so a signal could not abort it.
- Core declares the parts of `AbortSignal`, and of a streamed `Response`, that it uses (D3, R4). No new
  dependency.
- The Worker entry is a documented recipe, `examples/cdn-worker.js`, not a package. It imports the
  published versions, so it uses the two options only once they are on npm.

**Revision 2026-12-23a** (#416, owner's decision): the decoder gains one export, `dispose(): void`.

- It is an addition to the public API that R13 keeps. Every other export, the file set, the `wasm/`
  layout and the 1.x version line do not change (D7). The next version is a minor, 1.3.0.
- Reason: WASM memory never shrinks, so the heap one large decode grew stayed for the page's
  lifetime.
- It drops the loaded module, so that it can be garbage collected, and keeps no options of the last
  `initialize()`. Without a loaded module it does nothing.
- It does not cancel a load. The calls already waiting get that module and finish; later calls do
  not.
- After it, Node.js loads the module again at the next decode. A browser needs `initialize()` again,
  and without it gets the same error as before the first one.
- R13 updated.

**Revision 2026-12-23b** (#441, owner's decision): for the pixels of PVRTC textures below 2 x 2
blocks, and only those, the oracle is Imagination's own decoder, `PVRTDecompressPVRTC`.

- Reason: no fixture editor is at hand to build such a texture. AssetStudio's `DecodePVRTC` passes
  the texture's own size on, which is not a check that its pixels are right.
- That decoder decodes at least 16x8 pixels at 2 bpp and 8x8 at 4 bpp, and crops. So level 0 of a
  small texture is now decoded as `decodeLevel` already decoded later levels: at the stored 2 x 2
  blocks, then cropped. This differs from AssetStudio.
- Data too short for 2 x 2 blocks is still decoded at the texture's own size, as before.
- Not checked against an editor: that Unity stores level 0 of such a texture as 2 x 2 blocks.
- §5 and R12 updated.

**Revision 2026-12-23c** (#482, owner's decision): `sceneToGltf()` places a statically batched mesh
differently from AssetStudio.

- The combined mesh's vertices are placed already. AssetStudio therefore resets the position and
  rotation of the object and of all its parents (`ConvertMeshRenderer`, marked `TODO combine mesh`).
  That moves every other child of those parents.
- Here the mesh gets a node of its own: a child of the `m_StaticBatchRoot`'s node, or a root node of
  the glTF scene without one. No other node changes, and the object's own node has no mesh.
- Which submeshes are written is AssetStudio's rule: `m_StaticBatchInfo`, else `m_SubsetIndices`,
  else all.
- Not checked against an editor: that the vertices are in the batch root's space, or in world space
  without one. No fixture is statically batched.

**Revision 2026-12-23d** (#488, owner's decision): edge cases of `open()` and `load()`.

- Input in shared memory (a `Uint8Array` over a `SharedArrayBuffer`) is copied once when it comes in.
  Browsers' `TextDecoder` and `DecompressionStream` refuse such bytes. Other input is still never
  copied (R7). D6 is about our WASM and does not change.
- `OpenProgress.total` can be the compressed size for a compressed cross-origin download. This is
  documented, because script cannot see the difference.
- `loadPath()` reads a gzip file followed by zero padding, and `open()` refuses it, except on Node 20
  and 22.12. This is documented and not changed.

**Revision 2026-12-23e** (#490, owner's decision): BC6H endpoints follow the format, not AssetStudio,
as #137 did for the BC3 colour half.

- An unsigned endpoint is widened to 16 bits, and only the largest value, `(1 << bits) - 1`, becomes
  65535. AssetStudio's decoder, and the submodule, test for `1 << (bits - 1)`, half the range. So
  dark pixels turned white.
- The reference for this case is Pillow's decoder, which UnityPy uses.
- The fix is in the decoder's bindings. The submodule stays pinned, and its signed case, which
  nothing calls, does not change.
- The BC6H fixture has no block that this changes: its golden and AssetStudio's hash stay.
- §5 and R12 updated.

**Revision 2026-12-23f** (#508, owner's decision): DirectXTex replaces Pillow as the oracle for the
generated BC6H blocks of 2026-12-23e.

- Reason: Pillow cuts off the fraction when it turns a half float into 8 bits, so the comparison
  needed a tolerance of 1. DirectXTex, the decoder of the format's author, gives the half floats
  themselves, and the comparison is exact.
- The blocks and the decoder do not change. The other uses of Pillow, inside UnityPy, stay.
- §5, R12 and `CLAUDE.md` updated.

**Revision 2026-12-26a** (#538, owner's decision): three features that this plan ruled out or did not
mention are in scope.

- **Brotli in Node** (#332): `unity-asset-reader-node` unwraps it with Node's own `zlib`. No new
  dependency. Core and browsers still refuse it.
- **Writing bundles** (#340): a new package, `unity-asset-reader-write`, changes existing objects and
  writes SerializedFiles and uncompressed UnityFS bundles. LZMA and LZ4 compression stay out. The
  reference is UnityPy.
- **Texture encoders** (#341): a new package, `unity-asset-reader-encode`, encodes RGBA to ETC and BC
  with etcpak 2.1 (BSD-3-Clause) and to ASTC with astc-encoder (Apache-2.0), in its own WASM. Both
  licenses are exceptions in D1, as ImageSharp's is.
- `packages/decoder` does not change, and nothing is extracted from it (§2).
- The externalization rule (§2) has one exception: the WASM glue of `packages/encode`.
- D1, D2, D4, D5, §1, §2, the M6+ table, §5, §6 and §7 updated. So are R3, R4, R5, R12 and R14, and
  the upstream and attribution lines of `CLAUDE.md`. R8 points to §1 and keeps its text. The package
  tables of `CLAUDE.md` and the README change when the packages exist.

**Revision 2026-12-26b** (#379): for the values of a Mecanim clip between its keys, the oracle is the
Unity editor. AssetStudio's exports hold the keys, and slopes of 0 for float curves and dense
samples, which made `sceneToGltf()` ease in and out at every one of them.

- Measured in 6000.3.26f1: Unity blends dense samples linearly, each component by itself, and plays
  a streamed float key with its stored slopes, as it does a transform key.
- `sceneToGltf()` follows that. `clipCurves()` does not change: it stays AssetStudio's `.anim`.
- The goldens are recorded by `scripts/make-clip-sample-goldens.py`, never by this library (R12).
- 6000.3.26f1 is the only editor recorded.
- §5 and R12 name it.

**Revision 2026-12-26c** (#412): the dense frames of a Mecanim clip are at
`m_DenseClip.m_BeginTime + i / m_SampleRate`, in `clipCurves()` too. This is a deviation from
AssetStudio's `.anim` export, which leaves `m_BeginTime` out; its FBX export adds it.

- The Unity editor (6000.3.26f1) plays them there, for clips keyed from 0.5 s and from -0.5 s. It
  is the oracle of 2026-12-26b.
- The AssetStudio goldens of those two clips stay as they are; the test compares them after taking
  `m_BeginTime` off.
- `sceneToGltf()` starts a clip where an `Animator` does, at `m_StartTime` when that is below 0, and
  leaves out what is before: glTF has no times below 0. A legacy clip is not moved.
- A clip that ends before 0 gets one key per constant curve, at its last frame, in `clipCurves()`
  too. AssetStudio writes two, at 0 and at the last frame.
- Not followed: in the one frame before the first dense sample the editor extrapolates the first
  segment backwards, to values the clip does not hold. The export holds the first sample there
  (`fixtures/BUILDING.md` section 35).

**Revision 2026-12-26d** (#334): the two Unity editor oracles (2026-11-08e, 2026-11-10a) can record
some of their editors, and 2022.3.62f3 is one of them.

- `make-humanoid-goldens.py` and `make-texture-pixel-goldens.py` take one or more editors with
  `--unity`. The entries of the other editors stay byte for byte as committed. Before this, every run
  needed all the editors on one machine.
- The checks between editors are made against the committed entries too: `HumanTrait.MuscleName` must
  be the same.
- The editors are now 2019.4.41f2, 2020.3.30f1, 2022.3.62f3, 6000.3.26f1 and 6000.6.4f1.
- What the oracles are for and how they are compared stay.
- Owner ruling 2026-12-26: the `ASTC_4x4` exception of 2026-11-10a (within 1 of the editor) also
  covers 2022.3's `Cubemap.GetPixels` and `Texture3D.GetPixels32`, at level 0 only, where it was
  measured. No other tolerance changes.
- The likely cause: the pixels are consistent with the editor reading these textures through a half
  float before it rounds to 8 bits (`fixtures/BUILDING.md` section 32). The decoder does not change.
- §5 updated.

**Revision 2026-12-26e** (#558, owner's decision): Unity 6000.7 bundles are read, and Unity's own
tools are the parsing oracle for them.

- 6000.7.0f1 writes UnityFS format 9 and SerializedFile format 26. AssetStudio `c37af7d` and UnityPy
  1.25.4, the newest on PyPI, read neither. The readers are worked out from bundles we built, not
  ported.
- UnityPy's repository reads both formats, tagged 1.26.0 on 2026-12-11 but not on PyPI. It fails on
  objects with `[SerializeReference]` data. On 125 bundles built with 6000.7.0f1 it gives the same
  values as this library for the other 433 of 442 objects with type trees.
- `WebExtract` and `binary2text`, which come with the editor, are the oracle for files of 6000.7 and
  later, and for nothing else. UnityPy stays the oracle of every other version, and can take this
  one over once a release on PyPI reads all of it.
- The fields new in 6000.7's `Shader` come from the type trees the editor writes.
- `unity-asset-reader-write` does not write these formats.
- §5, R12 and `CLAUDE.md` updated.

**Revision 2026-12-26f** (#357): `CubemapArray` faces join the Unity editor's pixel oracle of
2026-11-10a.

- `make-texture-pixel-goldens.py` also records `CubemapArray.GetPixels(face, arrayElement, mip)` of
  every level of every face, in `fixtures/texture-layer-pixel-unity-goldens.json`. They are compared
  as the other faces and slices are.
- Two editors only, by the owner's decision: 2022.3.62f3 and 6000.3.26f1. They cover both layouts
  Unity has written since 2020.2. The layouts of 2019.1 to 2020.1 are checked against Unity's own type
  trees, not against real files.
- Owner ruling 2026-12-26: the `ASTC_4x4` exception of 2026-11-10a (within 1 of the editor) also
  covers `CubemapArray.GetPixels` in those two editors, at level 0 only, where it was measured. No
  other tolerance changes.
- The likely cause is that of 2026-12-26d, the half float (`fixtures/BUILDING.md` sections 32 and
  38). The decoder does not change.
- §5 and R12 updated.
