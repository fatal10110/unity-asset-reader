// `open()` when a download fails after the response headers arrived (#405), in the
// source and in both built entry points.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import * as source from "../src/index.js";

type Core = typeof source;
const dist = (file: string) => fileURLToPath(new URL(`../dist/${file}`, import.meta.url));
const require = createRequire(import.meta.url);
const ENTRIES: [string, () => Promise<Core>][] = [
  ["src", async () => source],
  ["dist/index.mjs", () => import(dist("index.mjs")) as Promise<Core>],
  ["dist/index.cjs", async () => require(dist("index.cjs")) as Core],
];

/** Sends the headers and a part of the body, then stalls until the connection is closed. */
const server = createServer((_req, res) => {
  res.writeHead(200, { "content-length": "1000" });
  res.write(new Uint8Array(10));
});
let url = "";

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/bundles/a.bundle?v=1`;
});
after(() => {
  server.close();
  server.closeAllConnections();
});

/** Fetch `url`, and drop the connection once the headers are here. */
async function fetchDropped(): Promise<Response> {
  const response = await fetch(url);
  server.closeAllConnections();
  return response;
}

/** Fetch `url`, and call `end` with the request's controller once the headers are here. */
async function fetchEnded(end: (controller: AbortController) => void): Promise<Response> {
  const controller = new AbortController();
  const response = await fetch(url, { signal: controller.signal });
  end(controller);
  return response;
}

function assertNamesUrl(error: unknown): true {
  assert.ok(error instanceof TypeError);
  const { cause } = error as { cause?: unknown };
  assert.ok(cause instanceof TypeError);
  assert.equal(error.message, `${url}: ${cause.message}`);
  return true;
}

for (const [entry, core] of ENTRIES) {
  test(`${entry}: a connection dropped mid-body names the URL`, async () => {
    const { open } = await core();
    for (const input of [url, new URL(url), new Request(url)]) {
      await assert.rejects(open(input, { fetch: fetchDropped }), assertNamesUrl);
    }
    // A Response passed in is read the same way.
    await assert.rejects(open(await fetchDropped()), assertNamesUrl);
  });

  test(`${entry}: an abort or a timeout mid-body keeps its name`, async () => {
    const { open } = await core();
    const ends: [string, (controller: AbortController) => void][] = [
      ["AbortError", (controller) => controller.abort()],
      [
        "TimeoutError",
        // Started after the headers, so that it cannot fire before the body.
        (controller) => {
          const timeout = AbortSignal.timeout(20);
          timeout.addEventListener("abort", () => controller.abort(timeout.reason));
        },
      ],
    ];
    for (const [name, end] of ends) {
      await assert.rejects(open(url, { fetch: () => fetchEnded(end) }), (error: unknown) => {
        assert.ok(error instanceof DOMException);
        assert.equal(error.name, name);
        assert.doesNotMatch(error.message, /^http:/);
        return true;
      });
    }
  });

  test(`${entry}: other body errors are rethrown untouched`, async () => {
    const { open } = await core();
    const failing = (error: Error) =>
      new Response(new ReadableStream({ start: (controller) => controller.error(error) }));
    class DecryptError extends Error {}
    const own = new DecryptError("bad key");
    await assert.rejects(
      open(url, { fetch: () => Promise.resolve(failing(own)) }),
      (error: unknown) => error === own,
    );
    // A Response made by hand has no URL to name.
    const typeError = new TypeError("terminated");
    await assert.rejects(open(failing(typeError)), (error: unknown) => error === typeError);
  });
}
