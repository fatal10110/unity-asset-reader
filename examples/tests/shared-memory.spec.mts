// Bytes in shared memory (#488): Chromium's `TextDecoder` and
// `DecompressionStream` refuse them, so `load()` and `open()` copy them first.
// Node's take them, so only a browser shows that this works.
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import type { Golden } from "../../fixtures/helpers.ts";

const GOLDENS: Record<string, Golden> = JSON.parse(
  readFileSync(new URL("../../fixtures/goldens.json", import.meta.url), "utf8"),
).fixtures;

test("load(), open() and gunzip() read bytes in shared memory", async ({ page }) => {
  await page.goto("/examples/cdn.html");
  const seen = await page.evaluate(async () => {
    const core = "/npm/unity-asset-reader/+esm";
    const { gunzip, load, open } = await import(core);
    // The page is not cross-origin isolated, so it has no `SharedArrayBuffer`
    // global; WebAssembly gives it shared memory all the same.
    const shared = async (name: string): Promise<Uint8Array> => {
      const bytes = new Uint8Array(await (await fetch(`/fixtures/bundles/${name}`)).arrayBuffer());
      const pages = Math.ceil(bytes.length / 65536);
      const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
      const view = new Uint8Array(memory.buffer, 0, bytes.length);
      view.set(bytes);
      return view;
    };
    const hashes = async (env: any) => {
      const out: Record<string, string> = {};
      for (const { path, data } of env.files) {
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
        out[path] = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
      }
      return out;
    };

    const bundle = await shared("lz4.bundle");
    const wrapped = await shared("gzip-lz4.bundle.gz");
    return {
      tag: Object.prototype.toString.call(bundle.buffer),
      envs: [
        await hashes(load(bundle)),
        await hashes(await open(bundle)),
        await hashes(await open(wrapped)),
        await hashes(load(await gunzip(wrapped))),
      ],
    };
  });

  expect(seen.tag).toBe("[object SharedArrayBuffer]");
  const files = Object.entries(GOLDENS["lz4.bundle"]!.files);
  const expected = Object.fromEntries(files.map(([path, { sha256 }]) => [path, sha256]));
  expect(seen.envs).toEqual([expected, expected, expected, expected]);
});
