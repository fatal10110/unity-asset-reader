// `signal` and `onProgress` of `open()` (#400): an abort rejects with the signal's
// reason in every `onError` mode, and progress counts the bytes fetched and the
// storage blocks unpacked.

import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { gzipSync } from "node:zlib";

import { golden, loadFixture } from "../../../fixtures/helpers.js";
import { load } from "../src/env.js";
import { UnsupportedError, type OnError } from "../src/errors.js";
import { open, type OpenOptions, type OpenProgress } from "../src/open.js";

const NAME = "editor/6000.3.25f1/lz4/texture";
const bundle = loadFixture(NAME);

/** A UnityFS (format 6) bundle of stored blocks, with one node over all of them. */
function stored(node: string, ...blocks: Uint8Array[]): Uint8Array {
  const u32 = (n: number) => [n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  const u64 = (n: number) => [...u32(0), ...u32(n)];
  const cstr = (text: string) => [...Buffer.from(text), 0];
  const total = blocks.reduce((sum, { length }) => sum + length, 0);
  const info = [
    ...new Array<number>(16).fill(0),
    ...u32(blocks.length),
    ...blocks.flatMap(({ length }) => [...u32(length), ...u32(length), 0, 0]),
    ...[...u32(1), ...u64(0), ...u64(total), ...u32(0), ...cstr(node)],
  ];
  const start = [...cstr("UnityFS"), ...u32(6), ...cstr("5.x.x"), ...cstr("2022.3.0f1")];
  const size = start.length + 20 + info.length + total;
  const head = [...start, ...u64(size), ...u32(info.length), ...u32(info.length), ...u32(0x40)];
  return new Uint8Array(Buffer.concat([Uint8Array.from([...head, ...info]), ...blocks]));
}
/** Three blocks, holding a bundle of two. */
const inner = stored("a.resS", new Uint8Array(500), new Uint8Array(500));
const nested = stored(
  "inner.bundle",
  inner.subarray(0, 100),
  inner.subarray(100, 200),
  inner.subarray(200),
);

/** The bundle as a body that arrives in many small chunks. */
const inChunks = () =>
  new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      for (let at = 0; at < bundle.length; at += 97) {
        controller.enqueue(bundle.slice(at, at + 97));
      }
      controller.close();
    },
  });

/** Called with the response to each request that the server has received and leaves open. */
let onHeld = (_: ServerResponse): void => {};
let base = "";
const server = createServer((req, res) => {
  const path = new URL(req.url!, "http://x").pathname;
  if (path === "/never") return onHeld(res);
  if (path === "/stall") {
    res.writeHead(200, { "content-length": "1000" }).write(new Uint8Array(10));
    return onHeld(res);
  }
  if (path === "/a.bundle") {
    return void res.writeHead(200, { "content-length": bundle.length }).end(bundle);
  }
  if (path === "/chunked.bundle") {
    res.writeHead(200).write(bundle.subarray(0, 100));
    return void res.end(bundle.subarray(100));
  }
  if (path === "/encoded.bundle") {
    const body = gzipSync(bundle);
    const headers = { "content-encoding": "gzip", "content-length": body.length };
    return void res.writeHead(200, headers).end(body);
  }
  res.writeHead(404, "Not Found").end();
});
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  server.closeAllConnections();
});

const isAbortError = (error: unknown): true => {
  assert.ok(error instanceof DOMException, String(error));
  assert.equal(error.name, "AbortError");
  return true;
};
const MODES: (OnError | undefined)[] = [undefined, "throw", "skip", () => assert.fail("reported")];

/** `open()` collecting its progress. */
async function openWatched(source: Parameters<typeof open>[0], options: OpenOptions = {}) {
  const seen: OpenProgress[] = [];
  const env = await open(source, { ...options, onProgress: (p) => void seen.push(p) });
  return { env, fetched: seen.filter((p) => p.step === "fetch"), seen };
}

test("a signal that has aborted already rejects before anything is fetched", async () => {
  const fetch = () => assert.fail("fetched");
  for (const onError of MODES) {
    const signal = AbortSignal.abort();
    await assert.rejects(open(`${base}/a.bundle`, { signal, fetch, onError }), isAbortError);
    await assert.rejects(open(bundle, { signal, onError }), isAbortError);
  }
});

// The time limit only makes a request that never ends fail the test instead of hanging the suite.
const LIMIT = { timeout: 60_000 };
test(
  "an abort during the request or the body rejects with AbortError in every mode",
  LIMIT,
  async () => {
    for (const path of ["/never", "/stall"]) {
      for (const onError of MODES) {
        const controller = new AbortController();
        const { signal } = controller;
        const held = new Promise<ServerResponse>((resolve) => {
          onHeld = resolve;
        });
        let onProgress = (_: OpenProgress): void => {};
        const arrived = new Promise<void>((resolve) => {
          onProgress = ({ step }) => step === "fetch" && resolve();
        });
        const opening = open([`${base}${path}`, bundle], { signal, onError, onProgress });
        const rejected = assert.rejects(opening, isAbortError);
        // Abort once the server has the request, and for `/stall` once the client has
        // part of the body. `rejected` fails the test if `open()` ends before that.
        const response = await Promise.race([held, rejected]);
        assert.ok(response);
        const closed = new Promise((resolve) => response.on("close", resolve));
        if (path === "/stall") await Promise.race([arrived, rejected]);
        controller.abort();
        await rejected;
        // The global `fetch` got the signal, so the request itself has ended.
        await closed;
      }
    }
  },
);

test("an abort rejects with the reason it was given, and a timeout with TimeoutError", async () => {
  const controller = new AbortController();
  const reason = new Error("the user left");
  const opening = open(`${base}/stall`, { signal: controller.signal, onError: "skip" });
  setTimeout(() => controller.abort(reason), 10);
  await assert.rejects(opening, (error) => error === reason);
  await assert.rejects(
    open(`${base}/stall`, { signal: AbortSignal.timeout(20) }),
    (error) => error instanceof DOMException && error.name === "TimeoutError",
  );
});

test("a custom fetch gets the signal with a URL, and may ignore it", async () => {
  const { signal } = new AbortController();
  const calls: unknown[][] = [];
  const custom = (...args: unknown[]) => {
    calls.push(args);
    return fetch(args[0] as string | Request);
  };
  const url = `${base}/a.bundle`;
  const request = new Request(url);
  await open([url, new URL(url), request], { fetch: custom, signal });
  await open(url, { fetch: custom });
  assert.deepEqual(calls, [[url, { signal }], [url, { signal }], [request], [url]]);

  // One argument, no signal: open() rejects at once all the same, and drops the
  // response that comes later.
  const controller = new AbortController();
  let respond = (_: Response): void => {};
  const opening = open(url, {
    fetch: (_input) => new Promise<Response>((resolve) => (respond = resolve)),
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(opening, isAbortError);
  await new Promise<void>((cancel) => {
    respond(new Response(new ReadableStream({ cancel: () => cancel() })));
  });
});

test("an abort cancels a Response and does not wait for a Blob", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const body = new ReadableStream({
    cancel: () => {
      cancelled = true;
    },
  });
  const blob = { size: 1, type: "", arrayBuffer: () => new Promise<ArrayBuffer>(() => {}) };
  const opening = open([new Response(body), blob], { signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(opening, isAbortError);
  assert.equal(cancelled, true);
});

test("an abort stops inflating gzip", async () => {
  const Original = globalThis.DecompressionStream;
  const controller = new AbortController();
  let chunks = 0;
  // A stream that never ends by itself: only a cancel lets the test go on.
  const cancelled = new Promise<void>((resolve) => {
    globalThis.DecompressionStream = class {
      writable = { getWriter: () => ({ write: async () => {}, close: async () => {} }) };
      readable = {
        getReader: () => ({
          read: async () => {
            await new Promise((next) => setImmediate(next));
            if (++chunks === 3) controller.abort();
            return { done: false, value: new Uint8Array(1) };
          },
          cancel: async () => resolve(),
        }),
      };
    } as unknown as typeof Original;
  });
  try {
    const data = new Uint8Array(gzipSync(bundle));
    await assert.rejects(open(data, { signal: controller.signal, onError: "skip" }), isAbortError);
    await cancelled;
    assert.equal(chunks, 3);
  } finally {
    globalThis.DecompressionStream = Original;
  }
});

test("an abort from a callback inside load() rejects once load() is done", async () => {
  const controller = new AbortController();
  const steps: string[] = [];
  const opening = open(nested, {
    signal: controller.signal,
    onProgress: ({ step, done }) => {
      steps.push(`${step} ${done}`);
      controller.abort();
    },
  });
  await assert.rejects(opening, isAbortError);
  assert.deepEqual(steps, ["unpack 1"], "nothing is reported after the abort");
});

test("a call that is done leaves no listener on the signal", async () => {
  const { signal } = new AbortController();
  let listeners = 0;
  const counted = {
    aborted: false,
    reason: undefined,
    addEventListener: () => void listeners++,
    removeEventListener: () => void listeners--,
  };
  const passOn = (input: unknown) => fetch(input as string, { signal });
  await open(`${base}/a.bundle`, { signal: counted, fetch: passOn });
  await assert.rejects(open(`${base}/missing`, { signal: counted, fetch: passOn }));
  assert.equal(listeners, 0);
});

test("progress counts the bytes fetched, then the blocks unpacked", async () => {
  const { env, fetched, seen } = await openWatched([`${base}/a.bundle?v=1`, new Uint8Array(4)]);
  assert.deepEqual(
    env.files.map((f) => f.path),
    [...Object.keys(golden(NAME).files), "input 1"],
  );
  const { length } = bundle;
  const where = { index: 0, file: "a.bundle" };
  assert.deepEqual(fetched.at(-1), { step: "fetch", ...where, done: length, total: length });
  for (const [i, p] of fetched.entries()) {
    assert.equal(p.total, length);
    assert.ok(p.done > (fetched[i - 1]?.done ?? 0));
  }
  const unpacked = seen.slice(fetched.length);
  assert.ok(unpacked.length > 0);
  unpacked.forEach((p, i) => {
    assert.deepEqual(p, { step: "unpack", ...where, done: i + 1, total: unpacked.length });
  });
});

test("total is absent until the end when the length is unknown or that of other bytes", async () => {
  // Several chunks fit in the length of the last one's compressed bytes.
  const headers = { "content-encoding": "gzip", "content-length": "500" };
  const encoded = new Response(inChunks(), { headers });
  for (const source of [`${base}/chunked.bundle`, `${base}/encoded.bundle`, encoded]) {
    const { fetched } = await openWatched(source);
    const last = fetched.pop()!;
    assert.deepEqual([last.done, last.total], [bundle.length, bundle.length]);
    assert.ok(fetched.length > 0);
    for (const p of fetched) assert.equal("total" in p, false);
  }
  // A Content-Length below the size, as from a server whose encoding CORS hides.
  const { fetched } = await openWatched(
    new Response(bundle, { headers: { "content-length": "7" } }),
  );
  assert.ok(fetched.every((p) => p.total === undefined || p.total === p.done));
  assert.equal(fetched.at(-1)?.total, bundle.length);
});

test("a Blob and a response without a stream are reported once, bytes not at all", async () => {
  const plain = {
    ...{ ok: true, status: 200, statusText: "", url: "" },
    arrayBuffer: async () => bundle.slice().buffer,
  };
  const { env, fetched } = await openWatched([new File([bundle], "f.bundle"), plain, bundle]);
  assert.equal(env.files.length, 3 * load(bundle).files.length);
  const size = { done: bundle.length, total: bundle.length };
  assert.deepEqual(
    fetched.sort((a, b) => a.index - b.index),
    [
      { step: "fetch", index: 0, file: "f.bundle", ...size },
      { step: "fetch", index: 1, file: "input 1", ...size },
    ],
  );
});

test("a Response read before, whole or in part, still rejects, and a body in chunks is put together", async () => {
  const used = new Response(bundle);
  await used.arrayBuffer();
  await assert.rejects(openWatched(used), TypeError);

  // Its stream is open to a new reader, and would give the rest as if it were all.
  const begun = new Response(inChunks());
  const reader = begun.body!.getReader();
  await reader.read();
  reader.releaseLock();
  await assert.rejects(openWatched(begun), TypeError);

  const { env } = await openWatched(new Response(inChunks()));
  assert.deepEqual(env.files, load(bundle).files);
});

test("blocks of nested bundles name the bundle and its containers", async () => {
  const { seen } = await openWatched({ name: "outer.bundle", data: nested });
  const outer = { step: "unpack", index: 0, file: "outer.bundle", total: 3 };
  const own = {
    ...{ step: "unpack", index: 0, file: "inner.bundle", container: "outer.bundle" },
    total: 2,
  };
  assert.deepEqual(seen, [
    { ...outer, done: 1 },
    { ...outer, done: 2 },
    { ...outer, done: 3 },
    { ...own, done: 1 },
    { ...own, done: 2 },
  ]);
});

test("a bundle of one LZMA block, or a legacy one, is reported once", async () => {
  const lzma = "editor/6000.3.25f1/lzma/texture";
  for (const name of [lzma, "unityweb-lzma.bundle"]) {
    const { seen } = await openWatched({ name: "a", data: loadFixture(name) });
    assert.deepEqual(seen, [{ step: "unpack", index: 0, file: "a", done: 1, total: 1 }], name);
  }
});

test("what onProgress throws ends the call as it is, in every mode", async () => {
  for (const thrown of [new TypeError("stop"), "stop"]) {
    for (const step of ["fetch", "unpack"]) {
      for (const onError of MODES) {
        let calls = 0;
        const opening = open([`${base}/a.bundle`, { name: "outer.bundle", data: nested }], {
          onError,
          onProgress: (p) => {
            if (p.step !== step || (step === "unpack" && p.file !== "inner.bundle")) return;
            calls++;
            throw thrown;
          },
        });
        await assert.rejects(opening, (error) => error === thrown);
        if (thrown instanceof Error) assert.equal(thrown.message, "stop");
        assert.equal(calls, 1);
      }
    }
  }
});

test("a file that fails is left out, and progress goes on for the others", async () => {
  const { env, seen } = await openWatched([`${base}/missing`, `${base}/a.bundle`], {
    onError: "skip",
    signal: new AbortController().signal,
  });
  assert.deepEqual(
    env.errors.map(({ where, error }) => [where, error.message]),
    [[{ file: "missing" }, `${base}/missing: HTTP 404 Not Found`]],
  );
  assert.ok(seen.length > 0 && seen.every((p) => p.index === 1));
});

test("signal and onProgress work together with maxDecompressedBytes", async () => {
  const data = new Uint8Array(gzipSync(nested));
  const total = nested.length + inner.length + 1000;
  const { signal } = new AbortController();
  const input = { name: "a.gz", data };

  const within = await openWatched(input, { signal, maxDecompressedBytes: total });
  assert.equal(within.seen.length, 5);
  assert.deepEqual(
    within.env.files.map((f) => f.path),
    ["a.resS"],
  );

  // One byte less: the outer bundle is unpacked, the one in it refused before its first block.
  const seen: string[] = [];
  const options: OpenOptions = {
    ...{ signal, maxDecompressedBytes: total - 1 },
    onProgress: ({ file, done }) => void seen.push(`${file} ${done}`),
  };
  await assert.rejects(
    open(input, options),
    (error) => error instanceof UnsupportedError && error.kind === "decompressed size",
  );
  assert.deepEqual(seen, ["a.gz 1", "a.gz 2", "a.gz 3"]);
  const small = { name: "b.resS", data: new Uint8Array(4) };
  const env = await open([input, small], { ...options, onError: "skip" });
  assert.deepEqual([env.errors.length, env.files], [1, [{ path: small.name, data: small.data }]]);

  // Over the limit and aborted: the abort is what the call rejects with.
  await assert.rejects(
    open(input, { ...options, signal: AbortSignal.abort(), onError: "skip" }),
    isAbortError,
  );
});

test("a signal or onProgress of another kind is a TypeError in every mode", async () => {
  for (const options of [
    { signal: new AbortController() },
    { signal: null },
    { onProgress: "log" },
    { onProgress: null },
  ]) {
    const bad = { ...options, onError: "skip" } as unknown as OpenOptions;
    await assert.rejects(open(bundle, bad), /^TypeError: open: (signal|onProgress) must be /);
  }
});
