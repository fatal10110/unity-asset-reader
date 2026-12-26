# unity-asset-reader: implementation rules

This is the condensed, checkable form of [the plan](unity-asset-reader-plan.md) and
[CONTRIBUTING](../CONTRIBUTING.md): the rules every change is written and reviewed against. Each
rule has an ID so reviews can cite it.

- **The plan wins on conflict.** If this file and the plan disagree, fix this file in the same
  PR.
- **Who uses it:** humans, and the `.claude/skills/` workflows: `implement-issue`,
  `review-implementation`, `fix-pr-comments`. A lanewright run
  ([guide](agents/lanewright.md)) uses the three for several issues at once.
- **How strict:** a hard rule (R1-R14) blocks merge; a design rule needs a reason in the PR when
  broken.

## Hard rules (a violation blocks merge)

| ID | Rule | Why |
|---|---|---|
| R1 | No code copied from, imported from, or tested against `@arkntools/unity-js`. | AGPL-3.0 would infect the package and every app shipping it (D1). |
| R2 | No C# in the repo and no C# compiled to WASM. `git ls-files '*.cs' '*.csproj' '*.sln'` prints nothing. Upstream C# is cloned **outside** the repo and read, never vendored. WASM sources are C/C++ only. | D2. A .NET runtime in WASM kills CDN drop-in use. |
| R3 | Every file ported from AssetStudio or UnityPy starts with a one-line attribution: `// Ported from AssetStudio/<path>.cs (MIT, © Perfare / RazTools / Razviar)`, or `// Ported from UnityPy/<path>.py (MIT, © K0lb3)`. `NOTICE` lists upstreams. | MIT requires keeping the notice; this is a derivative port, not clean-room. |
| R4 | `packages/core`, `packages/texture`, `packages/mesh`, `packages/audio`, `packages/shader`, `packages/animation`, `packages/write` and `packages/encode` (all of their `src/`) have zero `node:*` / `fs` / `path` / `crypto` / `Buffer` / `process` / `__dirname` and zero DOM. Input is `Uint8Array`; core's `open()` gets it using only the WHATWG `fetch` / `Response` / `Blob` / `URL` globals, declared locally, never through DOM `lib` types. Node-only code lives in `packages/node`, and in the CLI, `packages/cli`. | D3. `npm run check:browser` enforces it. |
| R5 | Parsing and writing files are sync; `open()` (loading input), texture decoding and texture encoding are async. Only core's `open()`, `gunzip()` / `unzlib()` (the platform's `DecompressionStream`), `initTexture()`, texture decode, texture's `encodePngCompressed()` (the platform's `CompressionStream`) and `packages/encode`'s encoding and WASM loading return promises, and `open()` only fetches or reads bytes and unwraps gzip before a sync `load()`, which refuses gzip. No `async` creeping into readers, other codecs, classes, `load()`, `Env` or `packages/write`. | D4 (revisions 2026-09-28b, 2026-11-26a, 2026-11-26b, 2026-12-26a). |
| R6 | 64-bit: SInt64/UInt64 fields and pathIDs are always `bigint`. Offsets and sizes are `number`, with a throw above 2^53. | D9. A value whose type depends on magnitude is a bug factory. |
| R7 | Bytes: `subarray`, never `slice`, on the read path. | Memory in browsers. |
| R8 | New runtime dependency only if the plan §1 lists it. Anything else: raise it in the PR, do not just add it. | Every dep is a license + bundle-size + browser-safety risk. |
| R9 | Unsupported input throws `UnsupportedError` with what was found (compression type, signature, format). Never return partial/garbage data silently. | Callers must be able to tell "not supported" from "corrupt". |
| R10 | Public texture output is RGBA. Block decoders return BGRA, so swap once after decode. | D5. |
| R11 | No third-party game data committed, ever. Fixtures are built with our own Unity projects. | Licensing. |
| R12 | Goldens come from the oracle, never from this library's own output: UnityPy (`scripts/make-goldens.py`) for parsing; Unity's own `WebExtract` and `binary2text` (`scripts/make-unity-tool-goldens.py`) for parsing files of Unity 6000.7 and later only (plan §5, revision 2026-12-26e); AssetStudio `c37af7d`, built and run outside the repo by `scripts/make-export-goldens.py`, for export output (images, models, audio, TextAsset files, shader text, fonts and videos); the Unity editor, run outside the package, for three things only: the humanoid muscle-to-bone conversion (`scripts/make-humanoid-goldens.py`), compared within the tolerance the owner sets on #319; the values of a Mecanim clip between its keys (`scripts/make-clip-sample-goldens.py`), compared within float32 rounding (plan §5, revision 2026-12-26b); and the pixels of texture mip levels, cubemap faces, texture array slices and 3D texture depth slices (`scripts/make-texture-pixel-goldens.py`: `Texture2D.GetPixels32(mip)` into `fixtures/texture-pixel-unity-goldens.json`; `Cubemap.GetPixels(face, mip)`, `Texture2DArray.GetPixels32(slice, mip)`, `Texture3D.GetPixels32(mip)` and `CubemapArray.GetPixels(face, arrayElement, mip)` (plan §5, revision 2026-12-26f) into `fixtures/texture-layer-pixel-unity-goldens.json`), compared exactly for uncompressed formats and for a compressed one within its own level-0 error on a plain Texture2D against the editor (plan §5); and Imagination's `PVRTDecompressPVRTC` (powervr-graphics/Native_SDK `eadb2b7a`), fetched and built outside the repo by `scripts/make-pvrtc-goldens.py`, for one thing only: the pixels of PVRTC textures below 2 x 2 blocks, compared exactly (plan §5, revision 2026-12-23b); and Microsoft's `D3DXDecodeBC6HU` (microsoft/DirectXTex `95231b6e`), fetched and built outside the repo by `scripts/make-bc6h-goldens.py`, for one thing only: the pixels of generated unsigned BC6H blocks, compared exactly (plan §5, revision 2026-12-23f). Written files, encoded textures and brotli input have no golden: tests compare with their own input (the original file, the source picture), as plan §5 says (revision 2026-12-26a). A PSNR limit fixed in an encoder test is a lower limit, not a golden. | A golden produced by the code under test proves nothing. |
| R13 | `packages/decoder` (`texture2ddecoder-wasm`) keeps its npm name, its public API (exports, `initialize()`, the decode functions, `wasm/` layout and file names, the `texture2ddecoder-copy-wasm` command) and its tarball file set, and keeps building and passing. The file set has one exception: the type files `dist/index.d.mts` and `dist/index.d.cts` were added to it (plan revision 2026-12-22e). The public API has one addition: the export `dispose()` (plan revision 2026-12-23a). It keeps its own 1.x version line. Reader work never touches it unless the issue says so. | D7/D8. It is published and stable; the monorepo must be invisible to its users (the #174 rename was reverted by #182). |
| R14 | Dependency direction: feature packages → `unity-asset-reader` (core, as `peerDependency`). The one exception is the CLI (`packages/cli`), an application, not a library: it takes core and the packages it uses as regular `dependencies` (plan D7, 2026-11-10b). Core imports no workspace package. `texture2ddecoder-wasm` imports no workspace package, and no code is extracted from it for `packages/encode` (plan §2). A package's tests may use another feature package as a `devDependency`. No deep imports across packages (`unity-asset-reader/src/...`); only public entry points. | D7. A shared core only works if there is exactly one copy of it and nothing reaches around its API. |

## Design rules (a violation needs a reason in the PR)

- **Scope = the issue.** Implement its Tasks and Acceptance, nothing adjacent. Found something else
  worth doing? Open a follow-up issue.
- **Port behavior, not structure.** Match what upstream does on the same bytes. Do not reproduce C#
  class hierarchies, streams or helper layers that TS does not need.
- **No speculative abstraction.** No interface with one implementation, no options nobody asked for,
  no plugin hooks before the M6 item that needs them (that is why `ByteSource` waits for #51).
- **Layout follows plan §2.** New packages, top-level folders or entry points need a plan change
  first.
- **Core or feature package?**
  - Reading Unity bytes into fields, or needed by two packages → core.
  - WASM, pixels, `fs`, heavy or optional deps → feature package.
  - Do not create a shared helper package for code only one package uses.
- **Errors carry context:** file name, offset, expected vs actual. `write N bytes but expected M`,
  not `decode failed`.
- Deliberate shortcut with a known ceiling → `// ponytail: <ceiling>, <upgrade path>` comment.

## Code style (from CONTRIBUTING + `.editorconfig` + `tsconfig.json`)

- TypeScript, `strict` plus `noUncheckedIndexedAccess`, `noUnusedLocals`, `noUnusedParameters`. No
  `any` unless commented why. No `// @ts-ignore`.
- 2 spaces, LF, final newline, double quotes, semicolons, lines ≤ 100 when practical.
- `camelCase` functions/variables, `PascalCase` classes/types, `UPPER_SNAKE_CASE` constants.
- Unity field names read from data keep Unity's spelling (`m_Name`, `m_PathID`) in the class readers
  and `obj.read()`. Only the `asset.data` shapes (`src/classes/fields.ts`, #184) rename them, citing
  the Unity name in each field's JSDoc.
- JSDoc on every exported symbol: what it does, params, what it throws.
- Comment density like the surrounding code: explain *why* and format quirks (version gates,
  alignment), not what the next line does. Version gates cite the Unity version:
  `// 2019.4+: blocksInfo padded to 16`.

## Tests

- Runner: `tsx --test`, files in `packages/<pkg>/tests/**/*.test.ts`; shared fixtures and goldens in
  root `fixtures/`.
- Each Acceptance bullet of the issue maps to at least one test that fails when the behavior breaks.
- Codec/parser tests include the unhappy path the issue names (truncated input, wrong size, bad
  magic).
- Fixture-based tests compare against committed goldens under the normalization in plan §5 (int64 →
  decimal string, floats by float32 bits).
- No test frameworks, no mocks of our own code, no snapshot files generated by the code under test
  (R12).
- Exception: the Playwright tests of `examples/cdn.html` and of the GitHub Pages demo
  `docs/index.html` (plan §5, #209), in `examples/tests/`, run by `npm run test:smoke` in the CI
  `decoder` job.

## Verification (run before every push; reviewers rerun it)

```bash
npm ci && npm run verify
```

Run it from the repo root. `verify` =

- `check:lint` (Biome: lint and format, `biome.json`; `npm run format` fixes the format),
- build every package (TS only, no Docker),
- test,
- `check:browser`,
- `check:types` (`arethetypeswrong` on every packed package),
- the no-C# guard (`git ls-files '*.cs' '*.csproj' '*.sln'` prints nothing).

If `packages/decoder/` changed, also run its `npm test -w texture2ddecoder-wasm` with `wasm/` built
locally (`build:wasm`, needs Docker).

## Git and PRs

- Branch from up-to-date `main`: `feature/<issue>-<slug>`, `fix/<issue>-<slug>`,
  `docs/<issue>-<slug>`.
- Commits: imperative subject ≤ 50 chars, optional `type:` prefix (`feat:`, `fix:`, `docs:`,
  `test:`, `chore:`), body explains why. One logical change per commit.
- One issue per PR.
  - The one exception is a lanewright lane the user approved with several issues in the run's plan
    (they would otherwise conflict or redo the same fixture build). Its PR closes each and says so
    under **Deviations**.
- PR body contains:
  - `Closes #<issue>`;
  - an Acceptance table (criterion → test or evidence);
  - the verification output summary;
  - a **Deviations** section (write "None" if none).
- Versions: every package versions on its own (plan D7).
  - Changing a package's `version` on `main` publishes it (plan D8,
    [RELEASING.md](../RELEASING.md)). So a version changes only in a release PR, together with that
    package's `CHANGELOG.md` entry; `scripts/tests/release.test.mjs` fails when the entry is
    missing.
  - Never change a version in a feature PR.
- Never push to `main`, never force-push a branch under review, never merge your own PR from a
  skill.
  - The one exception is a lanewright run: the user's start of it authorizes its merge agent to
    squash-merge a PR once its review agent found nothing left to fix on the reviewed head, and CI
    is green on the head it merges.
  - It may merge only the reviewed head, or that head plus only GitHub's own update-branch
    merges from `main`.
