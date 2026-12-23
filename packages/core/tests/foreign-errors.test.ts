// Errors of another realm (#488): Jest runs the package in a `vm` context whose
// `Error` is not the one that the platform's `fetch` and streams throw.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";

import * as source from "../src/index.js";

const entry = fileURLToPath(new URL("../dist/index.cjs", import.meta.url));

/** The built package in a context of its own, with this realm's platform, as Jest runs it. */
function underJest(): typeof source {
  const module = { exports: {} };
  runInNewContext(`(function (module, exports, require) {${readFileSync(entry, "utf8")}\n})`, {
    fetch,
    DecompressionStream,
    TextDecoder,
    Uint8Array,
    ArrayBuffer,
  })(module, module.exports, createRequire(entry));
  return module.exports as typeof source;
}

test("open() names the URL of a failed fetch in another realm", async () => {
  // A port that `fetch` refuses by itself: no request is made.
  const url = "http://127.0.0.1:1/a.bundle";
  await assert.rejects(underJest().open(url), (error: Error & { cause?: unknown }) => {
    assert.ok(error.cause instanceof TypeError, "the platform's error, of this realm");
    assert.equal(error.name, "TypeError");
    assert.equal(error.message, `${url}: ${error.cause.message}`);
    return true;
  });
});

test("an abort of another realm is rethrown untouched", async () => {
  const abort = new DOMException("stopped", "AbortError");
  const opening = underJest().open("https://example.com/a.bundle", {
    fetch: () => Promise.reject(abort),
  });
  await assert.rejects(opening, (error) => error === abort);
});

test("gunzip() gives the platform's reason in another realm too", async () => {
  const damaged = Uint8Array.from(gzipSync(new Uint8Array(100)));
  damaged[damaged.length - 5]! ^= 0xff;
  const message = await source.gunzip(damaged).then(
    () => assert.fail("inflated"),
    (error: Error) => error.message,
  );
  await assert.rejects(underJest().gunzip(damaged), { name: "CorruptError", message });
});
