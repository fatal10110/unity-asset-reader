// Worker body for web-worker.test.ts. It runs in a Node `worker_threads` Worker, makes the
// global scope look like a browser Web Worker (`WorkerGlobalScope` exists, `window`,
// `document` and `process` do not), then loads the decoder, runs initialize(), optionally
// dispose() (and initialize() again), a Crunch unpack and one BC1 decode, and posts the outcome
// of the decode back.
//
// Plain JS, and the decoder arrives already transpiled: the Worker runs without tsx (the test
// starts it with an empty `execArgv`). tsx's require hook reads `process`, which is gone by the
// time the decoder loads (the decoder detects its environment on load), and tsx 4.23.1+ on
// Node.js 22.22.3+ sends the WASM glue through that hook (#460).
import { parentPort, workerData } from "node:worker_threads";
import { readFile } from "node:fs/promises";

/**
 * @type {{
 *   decoderJs: string, wasmPath?: string, locateDir?: string, bc1?: Uint8Array,
 *   dispose?: "before decode" | "before initialize", crunch?: Uint8Array,
 * }}
 */
const job = workerData;

Object.defineProperty(globalThis, "WorkerGlobalScope", {
  value: class WorkerGlobalScope {},
  configurable: true,
});
// Every Worker scope has `self` and `self.location` (the worker script's URL). The emsdk 4.0.7
// glue reads `self.location.href` in worker mode before preferring its own import.meta.url.
globalThis.self = globalThis;
globalThis.location = new URL(import.meta.url);
delete globalThis.process;

// The glue fetches the .wasm next to itself (`new URL(..., import.meta.url)`), which a browser
// does over HTTP. Node's fetch has no `file:` support, so stand in for the browser's here.
globalThis.fetch = async (input) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.protocol !== "file:") throw new TypeError(`unexpected fetch of ${url.href}`);
  return new Response(await readFile(url), { headers: { "content-type": "application/wasm" } });
};

try {
  const decoder = await import(`data:text/javascript,${encodeURIComponent(job.decoderJs)}`);
  // A function cannot be posted to a worker, so a job names the directory locateFile returns.
  const { wasmPath, locateDir } = job;
  const locateFile = locateDir === undefined ? undefined : (path) => `${locateDir}/${path}`;
  await decoder.initialize({ wasmPath, locateFile });
  if (job.dispose) decoder.dispose();
  if (job.dispose === "before initialize") await decoder.initialize({ wasmPath, locateFile });
  if (job.crunch && (await decoder.unpack_unity_crunch(job.crunch)) !== null) {
    throw new Error("the damaged Crunch data unpacked");
  }
  const out = job.bc1 ? await decoder.decode_bc1(job.bc1, 4, 4) : null;
  parentPort.postMessage({ ok: true, out });
} catch (error) {
  parentPort.postMessage({
    ok: false,
    message: error instanceof Error ? error.message : String(error),
  });
}
