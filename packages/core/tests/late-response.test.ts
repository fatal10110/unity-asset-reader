// A response that arrives after an abort is cancelled whatever its status (#488).

import assert from "node:assert/strict";
import { test } from "node:test";

import { open } from "../src/open.js";

for (const status of [200, 404, 500]) {
  test(`a response with status ${status} after an abort is cancelled`, async () => {
    const controller = new AbortController();
    let respond = (_: Response): void => {};
    const opening = open("https://example.com/a.bundle", {
      fetch: () => new Promise<Response>((resolve) => (respond = resolve)),
      signal: controller.signal,
    });
    controller.abort();
    await assert.rejects(opening, { name: "AbortError" });

    let cancelled = false;
    const body = new ReadableStream({
      cancel: () => {
        cancelled = true;
      },
    });
    respond(new Response(body, { status }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cancelled, true);
  });
}
