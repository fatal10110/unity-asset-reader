// images() with an onError callback (#427): which images it reports, once
// each. No test here needs a built WASM; a decoder that does not load is in
// images-load-failure.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { load, TextureFormat, UnsupportedError } from "unity-asset-reader";
import type { Asset, Env, Failure, ObjectReader, OnError } from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { images, type DecodedImage } from "../src/image.js";
import { packedSprites } from "../src/sprite.js";

const PLAIN = "editor/6000.3.25f1/plain/textures";
const PACKED = "editor/6000.6.4f1/variant/sprites";

const loadEnv = (name: string): Env => load([{ name, data: loadFixture(name) }]);

/** An object's own bytes, a view into its env's file: a change is seen by the next read. */
function bytesOf(env: Env, reader: ObjectReader): Uint8Array {
  const file = env.files.find((f) => !f.path.endsWith(".resS"))!.data;
  return file.subarray(reader.byteStart, reader.byteStart + reader.byteSize);
}

/** Rewrite a texture's `m_TextureFormat`, found next to its width and height. */
function setFormat(env: Env, asset: Asset<"Texture2D">, to: number): void {
  const bytes = bytesOf(env, asset.reader);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { m_Width, m_Height, m_TextureFormat } = asset.reader.read<Record<string, number>>();
  const hits: number[] = [];
  for (let at = 0; at + 24 <= bytes.length; at += 4) {
    // m_Width, m_Height, m_CompleteImageSize, m_MipsStripped, m_TextureFormat (2020.1+)
    const found = [0, 4, 16].map((offset) => view.getInt32(at + offset, true));
    if (found[0] === m_Width && found[1] === m_Height && found[2] === m_TextureFormat)
      hits.push(at);
  }
  assert.equal(hits.length, 1, asset.name);
  view.setInt32(hits[0]! + 16, to, true);
}

async function collect(env: Env, onError?: OnError): Promise<DecodedImage[]> {
  const out: DecodedImage[] = [];
  for await (const image of images(env, { onError })) out.push(image);
  return out;
}

/** What `images(env)` rejects with. */
async function rejection(env: Env, onError?: OnError): Promise<Error> {
  try {
    await collect(env, onError);
  } catch (error) {
    return error as Error;
  }
  return assert.fail("did not reject");
}

test("a callback gets the one broken image, and the good ones are yielded", async () => {
  const env = loadEnv(PLAIN);
  const all = [...env.assets("Texture2D")];
  const broken = all[1]!;
  setFormat(env, broken, TextureFormat.ARGBFloat); // no decoder here or upstream
  const failures: Failure[] = [];
  const good = await collect(env, (failure) => failures.push(failure));
  const thrown = await rejection(env);
  assert.ok(thrown instanceof UnsupportedError);
  assert.deepStrictEqual(failures, [
    { where: { file: broken.file, pathId: broken.pathId }, error: thrown },
  ]);
  const ids = all.filter((a) => a !== broken).map((a) => a.pathId);
  assert.deepStrictEqual(
    good.map((i) => i.pathId),
    ids,
  );
  assert.deepStrictEqual(await collect(env, "skip"), good);
  assert.deepStrictEqual(await rejection(env, "throw"), thrown);
});

test("a packed sprite is reported as a part of its atlas", async () => {
  const env = loadEnv(PACKED);
  for (const texture of env.assets("Texture2D")) setFormat(env, texture, TextureFormat.ARGBFloat);
  const failures: Failure[] = [];
  assert.deepStrictEqual(await collect(env, (failure) => failures.push(failure)), []);
  const want = [...env.assets("Texture2D", "SpriteAtlas")].flatMap(({ file, pathId, ...asset }) =>
    asset.type === "Texture2D"
      ? [{ file, pathId }]
      : packedSprites([...env.assets("SpriteAtlas")].find((a) => a.pathId === pathId)!).map(
          ({ index }) => ({ file, pathId, part: { kind: "sprite", index } }),
        ),
  );
  assert.ok(want.some((where) => "part" in where));
  assert.deepStrictEqual(
    failures.map((f) => f.where),
    want,
  );
});

test("an atlas that cannot be read is reported once, without a part", async () => {
  const env = loadEnv(PACKED);
  const [atlas] = env.assets("SpriteAtlas");
  const { file, pathId } = atlas!;
  bytesOf(env, atlas!.reader).fill(0xff);
  const failures: Failure[] = [];
  const good = await collect(env, (failure) => failures.push(failure));
  const own = failures.filter((f) => f.where.pathId === pathId);
  assert.deepStrictEqual(
    own.map((f) => f.where),
    [{ file, pathId }],
  );
  assert.ok(own[0]!.error instanceof Error);
  assert.ok(good.length > 0);
});

test("what the callback throws ends the iteration, as it is", async () => {
  const env = loadEnv(PLAIN);
  setFormat(env, [...env.assets("Texture2D")][0]!, TextureFormat.ARGBFloat);
  const stop = new Error("stop");
  let calls = 0;
  const onError = (): never => {
    calls++;
    throw stop;
  };
  assert.strictEqual(await rejection(env, onError), stop);
  assert.equal(calls, 1);
});
