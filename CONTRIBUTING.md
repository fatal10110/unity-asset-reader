# Contributing to unity-asset-reader

This guide takes you from a fresh clone to an open pull request: setup, building, testing, the code
style and how to report issues. The rules a review checks a change against (licensing, what each
package may import, tests) are in
[docs/unity-asset-reader-rules.md](docs/unity-asset-reader-rules.md); read them before you write
code.

## Quick start

1. **Fork and clone** the repository.
2. **Branch from `main`** and install the dependencies from the repo root.
3. **Make your change**, with tests ([Making Changes](#making-changes)).
4. **Run `npm run verify`**, then push and open a pull request
   ([Submitting Pull Requests](#submitting-pull-requests)).

```bash
npm ci
npm run verify
```

`npm run verify` checks lint and format, builds every package, runs all tests, and runs three
guards: no Node.js or DOM code in the browser packages, correct published types, and no C# in the
repo. It needs no Docker. The decoder tests and the texture decode tests need the WebAssembly
module, and are skipped until you [build it](#build-webassembly-module).

## Table of Contents

- [Code of Conduct](#code-of-conduct)
- [Getting Started](#getting-started)
- [Development Setup](#development-setup)
- [Building the Project](#building-the-project)
- [Running Tests](#running-tests)
- [Making Changes](#making-changes)
- [Submitting Pull Requests](#submitting-pull-requests)
- [Coding Standards](#coding-standards)
- [Reporting Issues](#reporting-issues)

## Code of Conduct

Please be respectful and considerate in all interactions.

## Getting Started

Before you start:

1. Check the existing [issues](https://github.com/fatal10110/unity-asset-reader/issues) to see if
   your concern has already been reported.
2. Look at the [project structure](#project-structure).

## Development Setup

### Prerequisites

- **Node.js** 20.19.0 or later 20.x, or 22.12.0 or later (every package's `engines`:
  `^20.19.0 || >=22.12.0`).
- **Git**.
- **Docker**, only to build the WebAssembly module (`npm run build:wasm`).

### Installation Steps

1. **Fork and clone the repository:**

```bash
git clone https://github.com/YOUR_USERNAME/unity-asset-reader.git
cd unity-asset-reader
```

2. **Install dependencies** (one root lockfile, all workspaces):

```bash
npm ci
```

3. **Only to build the WebAssembly modules:** install
   [Docker](https://www.docker.com/get-started), and fetch the C++ sources, three git submodules:
   the texture decoder in `packages/decoder/texture2ddecoder/`, the ETC and BC encoders in
   `packages/encode/etcpak/`, and the ASTC encoder in `packages/encode/astc-encoder/`:

```bash
git submodule update --init --recursive
```

## Building the Project

| Command, from the repo root | Builds |
|---|---|
| `npm run build` | The TypeScript of every package. No Docker. `npm run verify` runs it too. |
| `npm run build -w <package name>` | One package, e.g. `-w unity-asset-reader-texture`. |
| `npm run build:wasm` | The WebAssembly modules of the decoder and the encode package. Needs Docker. Add `-w <package name>` for one. |
| `npm run build:rollup` | The decoder's TypeScript, into `packages/decoder/dist/`. |

`npm run build -w texture2ddecoder-wasm` is the exception: it builds the WebAssembly too.

### Build WebAssembly Module

```bash
npm run build:wasm
```

Build it when you change the C++ or the WASM bindings of `packages/decoder` or `packages/encode`, or
to run the tests that need it. The command compiles the C++ inside Docker, with a pinned Emscripten
image (`emscripten/emsdk:4.0.7`) so that every build is the same, and writes
`packages/decoder/wasm/texture2ddecoder.js` and `.wasm`, and in `packages/encode/wasm/` `etcpak.js`,
`astcenc.js` and the `.wasm` of each.

## Running Tests

| Command, from the repo root | Runs |
|---|---|
| `npm test` | Every package's tests, then those of the repo's own scripts |
| `npm test -w <package name>` | One package's tests; a reader package is built first |
| `npx tsx --test <file>` | One test file |

Run `npm run build` once before you test a single package or file: the packages import each other's
builds. The decoder tests, and the ETC and BC tests of the encode package, are skipped, with a message,
when their WASM is not built.

### Test Structure

- `packages/<package>/tests/`: each package's tests.
- `scripts/tests/`: the tests of the repo's scripts, docs and packaging.
- `fixtures/`: the Unity bundles the tests read, and the expected results (goldens). Those come from
  other tools, never from this library's own output; see
  [fixtures/BUILDING.md](fixtures/BUILDING.md).

### Adding New Tests

Tests use Node.js's own test runner (`node:test`) and `node:assert`, with no framework. Add them to
the matching test file, with descriptive names, and cover both the success and the error cases:

```typescript
import assert from "node:assert/strict";
import { test } from "node:test";
import { CorruptError, decompressLz4 } from "../src/index.js";

test("decompressLz4 copies a block of literals", () => {
  assert.deepEqual(decompressLz4(new Uint8Array([0x10, 0x41]), 1), new Uint8Array([0x41]));
});

test("decompressLz4 refuses a block that ends early", () => {
  assert.throws(() => decompressLz4(new Uint8Array([0x20, 0x41]), 2), CorruptError);
});
```

## Making Changes

### Branch Naming

- `feature/<issue>-<slug>`: new features
- `fix/<issue>-<slug>`: bug fixes
- `docs/<issue>-<slug>`: documentation

`<issue>` is the issue number, `<slug>` a few words: `fix/171-next-build`. Without an issue, leave
the number out.

### Commit Messages

```
fix: read split files with ten parts or more

The parts were joined in name order, which puts .split10 before .split2.
Sort them by their number instead.
```

- First line: what the commit does, in the imperative, 50 characters or less. A `feat:`, `fix:`,
  `docs:`, `test:` or `chore:` prefix is optional.
- A blank line, then why.
- One logical change per commit.

## Submitting Pull Requests

1. **Run `npm run verify`.** If you changed the decoder, build its WASM first
   (`npm run build:wasm`), so that its tests are not skipped.
2. **Push** your branch to your fork and **open a pull request** against `main`:
   - Say what changed and why.
   - Name the issue it closes (`Closes #123`).
   - For an issue with acceptance criteria, say how each one is met. The full list is in the rules'
     [Git and PRs](docs/unity-asset-reader-rules.md#git-and-prs).

### Pull Request Checklist

Before you submit, make sure:

- [ ] `npm run verify` passes
- [ ] The documentation is updated (README, JSDoc comments)
- [ ] A change users will notice has an entry in [CHANGELOG.md](CHANGELOG.md)
  ([Releases](#releases))
- [ ] The branch is up to date with `main`

## Coding Standards

### TypeScript

- Write all source code in **TypeScript**, in strict mode.
- `any` is a lint error; use a real type or `unknown`.
- Give every export a JSDoc comment:

```typescript
/**
 * Decode BC1 (DXT1) compressed texture to BGRA
 * @param data - Compressed texture data
 * @param width - Texture width in pixels
 * @param height - Texture height in pixels
 * @returns Decoded BGRA pixel data or null on failure
 */
export async function decode_bc1(
  data: Uint8Array | ArrayBuffer,
  width: number,
  height: number,
): Promise<Uint8Array | null> {
  // Implementation
}
```

### Code Style

[Biome](https://biomejs.dev) formats and lints the TypeScript and JavaScript sources
([biome.json](biome.json)). `npm run format` formats them; `npm run check:lint`, part of
`npm run verify`, fails on a file that is not formatted or breaks a lint rule. Generated files,
`fixtures/` and the examples are left out.

- **2 spaces** for indentation.
- **Double quotes** for strings.
- **Semicolons** at the end of statements.
- Lines up to **100 characters**; Biome wraps code there, but not strings or comments.
- **async/await** instead of promise chains.

### Naming Conventions

| Kind | Convention |
|---|---|
| Functions | `camelCase`, or `snake_case` for decoder functions, to match the C++ API |
| Classes | `PascalCase` |
| Constants | `UPPER_SNAKE_CASE` |
| Variables | `camelCase` |

## Continuous Integration

`.github/workflows/ci.yml` runs on pushes to `main` and on pull requests. A `changes` job picks
the jobs to run from the changed paths (a push to `main` runs them all). Skipped jobs report
success, so all of them can be required checks.

| Status check | Runs when these change | What it does |
|---|---|---|
| `audit` | always | `npm audit --omit=dev`: no known vulnerability in the runtime dependencies |
| `reader (node 20)`, `reader (node 22)` | `packages/{core,texture,node,mesh,audio,spine,shader,animation,write,encode,cli}/**`, `fixtures/**`, `scripts/**`, `.github/**`, root config | `npm ci && npm run verify` (`check:lint`, build, test, `check:browser`, `check:types`, no-C# guard) |
| `reader floor (node 20.19.0)`, `reader floor (node 22.12.0)` | same as `reader` | Tests the lowest versions of the packages' `engines`: `npm ci && npm run verify`, then `node scripts/check-node-floor.mjs` (`import` and `require()` of `unity-asset-reader`, `unity-asset-reader-texture`, `unity-asset-reader-node` and `unity-asset-reader-encode`) |
| `decoder` | `packages/{decoder,core,texture,encode,cli}/**`, `fixtures/**`, `examples/**`, the `docs/` demo, `scripts/check-node-floor.mjs`, `.github/**`, root config | Checks out the submodules, then `check:lint`, `build:wasm` (Docker), `build:rollup`, `npm test -w texture2ddecoder-wasm`, the texture package's, the encode package's and the CLI's tests with the WASM, and the Playwright tests (`npm run test:smoke`). Then `scripts/check-node-floor.mjs` with the WASM (`initTexture()`, decodes and an ETC encode) on Node.js 20.19.0 and 22.12.0 |

Run the reader job locally with `npm ci && npm run verify`.

`.github/workflows/audit.yml` audits every dependency, dev ones included, on Mondays and on demand.
It fails on a high or critical finding (`npm audit --audit-level=high`); fix it with a dependency
update.

`.github/workflows/release.yml` publishes to npm; see [Releases](#releases).

## Releases

Every package has its own version. Put each user-facing change under the `Unreleased` heading of
its package's section in [CHANGELOG.md](CHANGELOG.md).

Do not change a `version` in a feature PR: merging a version change to `main` publishes that
package. The release procedure is in [RELEASING.md](RELEASING.md).

## Reporting Issues

### Bug Reports

Please include:

1. What you did, with minimal code that reproduces the bug. For a file that does not read, the
   Unity version that built it, if you know it. Do not attach files from a game you have no rights
   to.
2. What you expected, and what happened instead, with the error message and stack trace.
3. The package versions, the Node.js or browser version, and the operating system.

### Feature Requests

Describe why you need it, how you see it working, and any alternatives you considered.

## Project Structure

```
./                                # repo root: npm workspaces root (private)
├── package.json                  # workspaces: ["packages/*"]
├── docs/                         # plan, rules, the demo site (GitHub Pages)
├── examples/                     # browser examples and their Playwright tests
├── fixtures/                     # test bundles and their goldens
├── scripts/                      # oracle, guard and release scripts, and their tests
└── packages/
    ├── core/                     # unity-asset-reader
    ├── texture/                  # unity-asset-reader-texture
    ├── node/                     # unity-asset-reader-node
    ├── mesh/                     # unity-asset-reader-mesh
    ├── audio/                    # unity-asset-reader-audio
    ├── spine/                    # unity-asset-reader-spine
    ├── shader/                   # unity-asset-reader-shader
    ├── animation/                # unity-asset-reader-animation
    ├── write/                    # unity-asset-reader-write
    ├── encode/                   # unity-asset-reader-encode (its etcpak/ and astc-encoder/ are git submodules, C++)
    ├── cli/                      # unity-asset-reader-cli (the command line tool)
    └── decoder/                  # texture2ddecoder-wasm
        ├── src/                  # TypeScript source (index.ts)
        ├── tests/
        ├── scripts/              # build-wasm.sh, patch-glue.mjs, copy-wasm.js
        ├── texture2ddecoder/     # Git submodule (C++ source)
        ├── wasm_bindings.cpp     # C++ to WASM bindings
        ├── wasm/                 # Generated WASM files
        └── dist/                 # Rollup output
```

## Additional Resources

- [WebAssembly Documentation](https://webassembly.org/)
- [Emscripten Documentation](https://emscripten.org/docs/)
- [TypeScript Handbook](https://www.typescriptlang.org/docs/)
- [Original Texture2DDecoder](https://github.com/K0lb3/texture2ddecoder)

## Questions?

If this guide does not answer your question, open an
[issue](https://github.com/fatal10110/unity-asset-reader/issues).

## License

By contributing to this project, you agree that your contributions will be licensed under the
MIT License.

The reader packages are hand-ported from AssetStudio and UnityPy (MIT).

- The root [`NOTICE`](NOTICE) lists every upstream the repo derives from.
- `packages/*/NOTICE` are the per-tarball notices.
- Code you port from a new upstream needs three things: a stanza in the `NOTICE` of the package
  it lands in, a stanza in the root `NOTICE`, and the one-line attribution at the top of each
  ported file (rule R3 in [docs/unity-asset-reader-rules.md](docs/unity-asset-reader-rules.md)).

Thank you for contributing!
