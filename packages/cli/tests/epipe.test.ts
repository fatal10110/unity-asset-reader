// A reader that closes the pipe early (`ls ... | head -1`) ends the output, not the command (#385).

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { test } from "node:test";

import { cli, CLI, EDITOR, fixture, tempDir, written } from "./helpers.js";

/** Run the bin with its standard output closed before it writes anything to it. */
async function closedPipe(...args: string[]): Promise<{ status: number | null; stderr: string }> {
  const child = spawn(process.execPath, ["--no-warnings", CLI, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.destroy();
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
  const [status] = (await once(child, "close")) as [number | null];
  return { status, stderr };
}

test("ls exits 0 without a word when its reader is gone", async () => {
  const dir = fixture(`${EDITOR}/lz4`);
  assert.deepEqual(await closedPipe("ls", dir, "--json"), { status: 0, stderr: "" });
  assert.deepEqual(await closedPipe("ls", dir), { status: 0, stderr: "" });
});

test("diff keeps its exit status when its reader is gone: 1 differ, 2 error", async () => {
  const v1 = fixture("editor/2019.4.41f2/diff/v1");
  const v2 = fixture("editor/2019.4.41f2/diff/v2");
  assert.deepEqual(await closedPipe("diff", v1, v2), { status: 1, stderr: "" });
  assert.deepEqual(await closedPipe("diff", v1, v2, "--json"), { status: 1, stderr: "" });
  // `[]` for two builds that do not differ is output too, and not a difference.
  assert.deepEqual(await closedPipe("diff", v1, v1, "--json"), { status: 0, stderr: "" });
  assert.equal((await closedPipe("diff", v1, join(v1, "nope"))).status, 2);
});

test("extract still writes every file when its reader is gone", async () => {
  const input = fixture(`${EDITOR}/lz4`);
  const [cut, whole] = [tempDir(), tempDir()];
  const args = ["extract", input, "--type", "TextAsset,AudioClip,Mesh", "-o"];
  const expected = cli(...args, whole);
  const run = await closedPipe(...args, cut);
  assert.equal(run.status, expected.status, run.stderr);
  assert.doesNotMatch(run.stderr, /EPIPE/);
  assert.ok(written(whole).size > 1);
  assert.deepEqual(written(cut), written(whole));
});
