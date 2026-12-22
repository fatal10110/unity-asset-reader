// `onError` on `load()` and `open()`, `env.errors`, and inputs whose name says
// they are resource files (#383).

import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";

import { loadFixture } from "../../../fixtures/helpers.js";
import { readBundle } from "../src/bundle/BundleFile.js";
import { detectFileType, isResourceFileName } from "../src/bundle/detect.js";
import { load, type Env, type LoadInput } from "../src/env.js";
import { CorruptError, UnsupportedError, type Failure, type OnError } from "../src/errors.js";
import { open, type OpenSource, type ResponseLike } from "../src/open.js";

const bundle = loadFixture("editor/6000.3.25f1/lz4/texture");
const good: LoadInput = { name: "texture.bundle", data: bundle };
const [serialized, resS] = load(good).files as [
  { path: string; data: Uint8Array },
  { path: string; data: Uint8Array },
];

/** A SerializedFile by its header, with metadata that does not parse. */
const corrupt = Uint8Array.from(serialized.data).fill(0xff, 48);
/** A bundle by its signature, cut short. */
const truncated = bundle.subarray(0, 64);

/** A `UnityWebData1.0` container: a flat entry table, then the file bytes. */
function webData(files: LoadInput[]): Uint8Array {
  const u32 = (value: number) => Buffer.from(Uint32Array.of(value).buffer);
  const signature = Buffer.from("UnityWebData1.0\0");
  const head = signature.length + 4 + files.reduce((sum, f) => sum + 12 + f.name.length, 0);
  let offset = head;
  const parts: Uint8Array[] = [signature, u32(head)];
  for (const { name, data } of files) {
    parts.push(u32(offset), u32(data.byteLength), u32(name.length), Buffer.from(name));
    offset += data.byteLength;
  }
  return new Uint8Array(Buffer.concat([...parts, ...files.map((f) => f.data as Uint8Array)]));
}

const paths = (env: Env) => env.files.map((f) => f.path);
const wheres = (failures: Failure[]) => failures.map((f) => f.where);

/** What `run` throws. */
function thrown(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  return assert.fail("did not throw");
}

/** The texture of {@link good}, read in full through every way in. */
function assertServesTexture(env: Env): void {
  const expected = load(good);
  assert.deepEqual(
    env.objects.map((o) => o.pathId),
    expected.objects.map((o) => o.pathId),
  );
  const [texture] = env.assets("Texture2D");
  const [same] = expected.assets("Texture2D");
  assert.ok(texture && same?.path);
  assert.equal(env.get(same.path)?.reader.pathId, expected.get(same.path)!.reader.pathId);
  assert.deepEqual(texture.data.imageData, same.data.imageData);
}

// --- a SerializedFile that does not parse ------------------------------------

test("onError: the good bundle stays readable next to a corrupted SerializedFile", () => {
  const inputs = [{ name: "other.assets", data: corrupt }, good];
  const strict = load(inputs);
  const error = thrown(() => strict.objects);
  assert.ok(error instanceof CorruptError);
  assert.match(error.message, /^other\.assets: (?!other)/);
  assert.throws(() => strict.errors, CorruptError);
  assert.throws(() => load(inputs, { onError: "throw" }).objects, CorruptError);

  const env = load(inputs, { onError: "skip" });
  assertServesTexture(env);
  assert.deepEqual(wheres(env.errors), [{ file: "other.assets" }]);
  // The error "throw" throws, class and message, and its bytes stay in files.
  assert.ok(env.errors[0]!.error instanceof CorruptError);
  assert.equal(env.errors[0]!.error.message, error.message);
  assert.deepEqual(paths(env), ["other.assets", serialized.path, resS.path]);
  assert.equal(env.errors, env.errors);
});

test("env.errors is empty when nothing failed, in every mode", () => {
  for (const onError of [undefined, "throw", "skip", () => assert.fail()] as const) {
    assert.deepEqual(load(good, { onError }).errors, []);
  }
});

// --- containers ---------------------------------------------------------------

/** A container with a good bundle between two files that fail, one each way. */
const game: LoadInput = {
  name: "game.data",
  data: webData([
    { name: "broken.bundle", data: truncated },
    { name: "data.unity3d", data: bundle },
    { name: "bad.assets", data: corrupt },
  ]),
};

test("a file in a container is left out alone, reported with its container trail", () => {
  const reported: Failure[] = [];
  const env = load([game, { name: "cut.bundle", data: truncated }], {
    onError: (failure) => void reported.push(failure),
  });

  // Unpacking failures during the call, the rest when the files are parsed.
  const unpacking = [{ file: "broken.bundle", container: "game.data" }, { file: "cut.bundle" }];
  assert.deepEqual(wheres(reported), unpacking);
  assertServesTexture(env);
  const all = [...unpacking, { file: "bad.assets", container: "game.data" }];
  assert.deepEqual(wheres(reported), all);
  assert.deepEqual(env.errors, reported);
  assert.equal(reported.length, 3);

  assert.deepEqual(paths(env), [serialized.path, resS.path, "bad.assets"]);
  assert.match(reported[0]!.error.message, /^game\.data: broken\.bundle: (?!broken|game)/);
  assert.match(reported[2]!.error.message, /^game\.data: bad\.assets: (?!bad|game)/);
  // The same message as under "throw".
  assert.equal(reported[0]!.error.message, thrown(() => load(game)).message);
});

test("a container two levels up is in the trail, outermost first", () => {
  const outer = webData([{ name: "inner.data", data: game.data as Uint8Array }]);
  const env = load({ name: "outer.data", data: outer }, { onError: "skip" });
  assertServesTexture(env);
  assert.deepEqual(wheres(env.errors), [
    { file: "broken.bundle", container: "outer.data: inner.data" },
    { file: "bad.assets", container: "outer.data: inner.data" },
  ]);
});

test("what the callback throws comes out as it is", () => {
  const stop = new Error("stop");
  const throwStop = (): void => {
    throw stop;
  };
  // Not taken for the failure of the container around the file.
  assert.equal(
    thrown(() => load(game, { onError: throwStop })),
    stop,
  );
  assert.equal(stop.message, "stop");

  // From the access that parses: nothing is kept, so the next one starts over.
  const seen: (string | undefined)[] = [];
  let failing = true;
  const env = load(
    [{ name: "a.assets", data: corrupt }, good, { name: "b.assets", data: corrupt }],
    {
      onError: ({ where }) => {
        seen.push(where.file);
        if (failing && where.file === "b.assets") throw stop;
      },
    },
  );
  assert.deepEqual(seen, []);
  assert.equal(
    thrown(() => env.errors),
    stop,
  );
  failing = false;
  assertServesTexture(env);
  assert.deepEqual(seen, ["a.assets", "b.assets", "a.assets", "b.assets"]);
  assert.equal(env.errors.length, 2);
});

test("an input over maxDecompressedBytes, or gzip for load(), is left out like any other", () => {
  const web = webData([{ name: "small.resS", data: new Uint8Array(4) }]);
  const env = load(
    [good, { name: "small.data", data: web }, { name: "a.bundle.gz", data: gzipSync(bundle) }],
    { onError: "skip", maxDecompressedBytes: 16 },
  );
  assert.deepEqual(paths(env), ["small.resS"]);
  assert.deepEqual(wheres(env.errors), [{ file: "texture.bundle" }, { file: "a.bundle.gz" }]);
  assert.deepEqual(
    env.errors.map(({ error }) => (error as UnsupportedError).kind),
    ["decompressed size", "container"],
  );
});

test("nested bundles that fail in their blocks info count against maxDecompressedBytes", () => {
  const { header, blocks } = readBundle(bundle);
  // One byte more than its LZ4 blocks info holds: it is decompressed, then refused.
  const infoSize = header.uncompressedBlocksInfoSize + 1;
  const damaged = Uint8Array.from(bundle);
  const sizeAt =
    "UnityFS\0".length + 4 + `${header.unityVersion}\0${header.unityRevision}\0`.length + 12;
  const view = new DataView(damaged.buffer);
  assert.equal(view.getUint32(sizeAt), header.uncompressedBlocksInfoSize);
  view.setUint32(sizeAt, infoSize);

  // Room for the good bundle and one damaged blocks info.
  const unpacked = blocks.reduce((sum, block) => sum + block.uncompressedSize, 0);
  const data = webData([
    { name: "a.bundle", data: damaged },
    { name: "data.unity3d", data: bundle },
    { name: "b.bundle", data: damaged },
    { name: "c.bundle", data: damaged },
    { name: "last.resS", data: new Uint8Array(4) },
  ]);
  const env = load(
    { name: "game.data", data },
    { onError: "skip", maxDecompressedBytes: infoSize + unpacked },
  );
  assert.deepEqual(
    env.errors.map(({ where, error }) => [where.file, (error as UnsupportedError).kind]),
    [
      ["a.bundle", undefined],
      ["b.bundle", "decompressed size"],
      ["c.bundle", "decompressed size"],
    ],
  );
  assert.ok(env.errors[0]!.error instanceof CorruptError);
  // Only the bundles over the limit are left out.
  assertServesTexture(env);
  assert.deepEqual(paths(env), [serialized.path, resS.path, "last.resS"]);
});

test("a bad argument throws in every mode", async () => {
  for (const onError of ["ignore", null, true, {}] as unknown as OnError[]) {
    assert.throws(() => load(good, { onError }), { name: "TypeError", message: /^load: onError/ });
    await assert.rejects(open(good, { onError }), { name: "TypeError", message: /^open: onError/ });
  }
  for (const onError of ["skip", () => assert.fail("reported")] as const) {
    const notBytes = [{ name: "a", data: "text" }, 42] as unknown as LoadInput[];
    for (const input of notBytes) {
      assert.throws(() => load([good, input], { onError }), TypeError);
      await assert.rejects(open([good, input], { onError }), TypeError);
    }
    assert.throws(() => load(good, { onError, maxDecompressedBytes: -1 }), RangeError);
  }
});

// --- open() -------------------------------------------------------------------

test("open(): a source that cannot be fetched, read or inflated is left out", async () => {
  const response = (status: number, url: string, data: Uint8Array): ResponseLike => ({
    ok: status === 200,
    status,
    statusText: "",
    url,
    arrayBuffer: async () => Uint8Array.from(data).buffer,
  });
  const fetch = async (input: unknown): Promise<ResponseLike> => {
    const url = String(input);
    if (url.includes("offline")) throw new TypeError("fetch failed");
    return url.includes("missing") ? response(404, url, bundle) : response(200, url, bundle);
  };
  const unreadable = {
    size: 1,
    type: "",
    name: "disk.bundle",
    arrayBuffer: () => Promise.reject(new Error("gone")),
  };
  const damaged = gzipSync(bundle).subarray(0, 40);
  const sources: OpenSource[] = [
    "https://cdn.test/a/missing.bundle?v=2",
    new URL("https://cdn.test/offline%20.bundle"),
    response(500, "", bundle),
    unreadable,
    { name: "damaged.gz", data: damaged },
    "https://cdn.test/texture.bundle",
    { name: "other.assets", data: corrupt },
  ];

  const reported: Failure[] = [];
  const env = await open(sources, { fetch, onError: (failure) => void reported.push(failure) });
  const opening = [
    { file: "missing.bundle" },
    { file: "offline .bundle" },
    { file: "input 2" },
    { file: "disk.bundle" },
    { file: "damaged.gz" },
  ];
  assert.deepEqual(wheres(reported), opening);
  assertServesTexture(env);
  assert.deepEqual(wheres(env.errors), [...opening, { file: "other.assets" }]);
  assert.deepEqual(env.errors, reported);
  assert.deepEqual(paths(env), [serialized.path, resS.path, "other.assets"]);

  // Each is the error "throw" rejects with.
  for (const [index, { error }] of reported.slice(0, opening.length).entries()) {
    const source = sources[index]!;
    await assert.rejects(open(source, { fetch }), {
      name: error.name,
      message: error.message,
    });
  }
});

test("open(): an input after one left out keeps its own gzip count", async () => {
  const data = new Uint8Array(gzipSync(new Uint8Array(100)));
  const env = await open(
    [
      { name: "big.gz", data: new Uint8Array(gzipSync(new Uint8Array(200))) },
      { name: "a.gz", data },
    ],
    { onError: "skip", maxDecompressedBytes: 150 },
  );
  assert.deepEqual(paths(env), ["a.gz"]);
  assert.deepEqual(wheres(env.errors), [{ file: "big.gz" }]);
});

test("open(): having nothing to fetch with throws in every mode", async () => {
  const real = globalThis.fetch;
  // @ts-expect-error - a platform without fetch
  globalThis.fetch = undefined;
  try {
    const sources = [good, "https://cdn.test/a.bundle"];
    await assert.rejects(open(sources, { onError: "skip" }), {
      name: "TypeError",
      message: /no global fetch/,
    });
  } finally {
    globalThis.fetch = real;
  }
});

// --- names that mark a resource file -------------------------------------------

const MAGICS = { gzip: [0x1f, 0x8b], zip: [0x50, 0x4b, 0x03, 0x04] };

for (const [type, magic] of Object.entries(MAGICS)) {
  test(`a sidecar whose bytes start like ${type} loads through load() and open()`, async () => {
    const data = Uint8Array.from(resS.data);
    data.set(magic);
    assert.equal(detectFileType(data), type);

    const inputs = [serialized, { path: resS.path, data }].map((f) => ({
      name: f.path,
      data: f.data,
    }));
    for (const env of [load(inputs), await open(inputs)]) {
      assert.deepEqual(env.files[1], { path: resS.path, data });
      const [texture] = env.assets("Texture2D");
      assert.deepEqual([...texture!.data.imageData.subarray(0, magic.length)], magic);
    }
    for (const name of ["level0.resource", "A.RESS"]) {
      assert.deepEqual(load({ name, data }).files, [{ path: name, data }]);
      assert.deepEqual((await open({ name, data })).files, [{ path: name, data }]);
    }
    // Any other name is still classified by the magic.
    assert.throws(() => load({ name: "level0", data }), UnsupportedError);
    await assert.rejects(open({ name: "level0", data }));
  });
}

test("a bundle named like a resource file is still opened, by Unity's signature", async () => {
  const input = { name: "texture.resource", data: bundle };
  assertServesTexture(load(input));
  assertServesTexture(await open(input));
});

test("isResourceFileName takes the last extension, ignoring case", () => {
  for (const name of ["a.resS", "a.resource", "dir/CAB-1.RESOURCE", "sharedassets0.assets.resS"]) {
    assert.ok(isResourceFileName(name), name);
  }
  for (const name of ["resS", "a.resS.gz", "a.resources", "a.resource/b", "sharedassets0.assets"]) {
    assert.ok(!isResourceFileName(name), name);
  }
});
