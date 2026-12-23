// initialize() inside a browser Web Worker scope (#149): no `window`, no `document`, no
// `process`, only `WorkerGlobalScope`. The scope is emulated in a Node worker_threads Worker
// (see web-worker-entry.mjs), so these run without a browser.
import { describe, it } from "node:test";
import assert from "node:assert";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import ts from "typescript";
import { decode_bc1 } from "../src/index.js";
import { DXT1_CRUNCHED } from "./crunch-file.js";

type Reply = { ok: true; out: Uint8Array | null } | { ok: false; message: string };

// The worker gets the decoder as plain JS (see web-worker-entry.mjs for why).
const decoderJs = ts.transpileModule(
  readFileSync(new URL("../src/index.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } },
).outputText;

function inWebWorker(job: {
  wasmPath?: string;
  locateDir?: string;
  bc1?: Uint8Array;
  dispose?: "before decode" | "before initialize";
  crunch?: Uint8Array;
}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./web-worker-entry.mjs", import.meta.url), {
      workerData: { ...job, decoderJs },
      // Without this the Worker inherits tsx's --require and --import (see web-worker-entry.mjs).
      execArgv: [],
    });
    worker.once("message", (reply: Reply) => {
      void worker.terminate();
      resolve(reply);
    });
    worker.once("error", reject);
  });
}

const wasmDir = new URL("../wasm", import.meta.url).href;
// One BC1 block: red and blue endpoints, all four palette entries used.
const bc1 = new Uint8Array([0x00, 0xf8, 0x1f, 0x00, 0xe4, 0xe4, 0xe4, 0xe4]);

describe("initialize() in a Web Worker scope", () => {
  it("loads the glue from wasmPath instead of rejecting the environment", async () => {
    const reply = await inWebWorker({
      wasmPath: new URL("../missing-wasm", import.meta.url).href,
    });
    assert.strictEqual(reply.ok, false);
    const message = reply.ok ? "" : reply.message;
    assert.doesNotMatch(message, /Unsupported environment/);
    assert.match(
      message,
      /Failed to load WASM module from file:.*\/missing-wasm\/texture2ddecoder\.js/,
    );
  });

  it("requires wasmPath, like the main thread", async () => {
    const reply = await inWebWorker({});
    assert.strictEqual(reply.ok, false);
    assert.match(reply.ok ? "" : reply.message, /requires wasmPath/);
  });

  it("requires wasmPath with a locateFile too (#388)", async () => {
    const reply = await inWebWorker({ locateDir: wasmDir });
    assert.strictEqual(reply.ok, false);
    assert.match(reply.ok ? "" : reply.message, /requires wasmPath/);
  });

  it("loads the glue from wasmPath and the .wasm from locateFile (#388)", async () => {
    // Only the glue is at wasmPath, so decoding proves the .wasm came through locateFile.
    const glueDir = mkdtempSync(join(tmpdir(), "texture2ddecoder-glue-"));
    try {
      copyFileSync(
        new URL("../wasm/texture2ddecoder.js", import.meta.url),
        join(glueDir, "texture2ddecoder.js"),
      );
      const wasmPath = pathToFileURL(glueDir).href;
      const reply = await inWebWorker({ wasmPath, locateDir: wasmDir, bc1 });
      assert.ok(reply.ok, reply.ok ? "" : reply.message);
      assert.deepStrictEqual(reply.out, await decode_bc1(bc1, 4, 4));
    } finally {
      rmSync(glueDir, { recursive: true, force: true });
    }
  });

  // #171: `import("/wasm/...")` is left to the bundler or the module's own URL to resolve (the
  // Vite dev server turns it into a `?import` request it refuses for `public/`). Here the
  // decoder is a data: module, which cannot resolve a root-relative specifier at all.
  it("resolves a root-relative wasmPath against the Worker's location", async () => {
    // The wasm directory as a root-relative path; `location` is the entry's file: URL.
    const rootRelative = new URL(wasmDir).pathname;
    assert.ok(rootRelative.startsWith("/") && !rootRelative.startsWith("//"));
    const reply = await inWebWorker({ wasmPath: rootRelative, bc1 });
    assert.ok(reply.ok, reply.ok ? "" : reply.message);
    assert.deepStrictEqual(reply.out, await decode_bc1(bc1, 4, 4));
  });

  it("initializes from wasmPath and decodes like Node does", async () => {
    const reply = await inWebWorker({ wasmPath: wasmDir, bc1 });
    assert.ok(reply.ok, reply.ok ? "" : reply.message);
    assert.ok(reply.out);
    assert.deepStrictEqual(reply.out, await decode_bc1(bc1, 4, 4));
  });

  it("needs initialize() again after dispose() (#416)", async () => {
    const reply = await inWebWorker({ wasmPath: wasmDir, bc1, dispose: "before decode" });
    assert.strictEqual(reply.ok, false);
    assert.match(reply.ok ? "" : reply.message, /requires wasmPath/);
  });

  it("decodes after dispose() and another initialize() (#416)", async () => {
    const reply = await inWebWorker({ wasmPath: wasmDir, bc1, dispose: "before initialize" });
    assert.ok(reply.ok, reply.ok ? "" : reply.message);
    assert.deepStrictEqual(reply.out, await decode_bc1(bc1, 4, 4));
  });

  it("loads the module again from wasmPath after Crunch data trapped (#480)", async () => {
    const crunch = new Uint8Array(DXT1_CRUNCHED);
    crunch[97] = 0xff; // see crunch-damaged.test.ts
    const reply = await inWebWorker({ wasmPath: wasmDir, bc1, crunch });
    assert.ok(reply.ok, reply.ok ? "" : reply.message);
    assert.deepStrictEqual(reply.out, await decode_bc1(bc1, 4, 4));
  });
});
