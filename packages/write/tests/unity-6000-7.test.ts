// Unity 6000.7 writes UnityFS format 9 and SerializedFile format 26 (#558). Core reads
// both; nothing here writes them, so each entry point has to refuse them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { load, readBundle, readSerializedFile, UnsupportedError } from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { edit, writeBundle, writeSerializedFile, writeTypeTree } from "../src/index.js";

const MAIN = loadFixture("editor/6000.7.0f1/lz4/main");

const refuses =
  (kind: string, found: unknown) =>
  (error: unknown): boolean =>
    error instanceof UnsupportedError && error.kind === kind && error.found === found;

test("a UnityFS 9 bundle and a format 26 file are refused", () => {
  const { header, files } = readBundle(MAIN);
  assert.throws(() => writeBundle(header, files), refuses("UnityFS format version to write", 9));
  assert.throws(
    () => writeSerializedFile(files[0]!.data, new Map()),
    refuses("SerializedFile format version to write", 26),
  );
});

test("saving a changed 6000.7 bundle is refused", () => {
  const env = load(MAIN);
  const edits = edit(env);
  edits.setBytes(env.objects[0]!, new Uint8Array(8));
  assert.throws(() => edits.save(), UnsupportedError);
});

test("[SerializeReference] data of 6000.7 is refused, also without its registry", () => {
  const file = readSerializedFile(readBundle(MAIN).files[0]!.data);
  const script = load(MAIN).objects.find((object) => object.type === 114)!;
  const nodes = script.serializedType!.nodes!;
  const { references, ...fields } = script.readTypeTree();
  assert.ok(references);
  for (const value of [{ ...fields, references }, fields]) {
    assert.throws(
      () => writeTypeTree(nodes, value, file),
      (error: unknown) =>
        error instanceof UnsupportedError && error.kind === "[SerializeReference] data to write",
    );
  }
});
