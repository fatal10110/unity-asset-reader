import assert from "node:assert/strict";
import { test } from "node:test";

import { loadFixture } from "../../../fixtures/helpers.js";
import {
  CorruptError,
  diff,
  load,
  ResourceNotFoundError,
  type Asset,
  type DiffEntry,
  type Env,
  type Failure,
} from "../src/index.js";

// `diff()` past an asset it cannot compare, and its field names (#381), on the
// `diff` bundles (fixtures/BUILDING.md §30). See diff.test.ts for what differs
// between v1 and v2.
const DIR = "editor/2019.4.41f2/diff";

interface Files {
  cab: string;
  data: Uint8Array;
  resS: Uint8Array;
}

/** The `textures` bundle of a build, unpacked: its SerializedFile and its `.resS`. */
function textures(version: string): Files {
  const { files } = load([
    { name: "textures", data: loadFixture(`${DIR}/${version}/textures`) },
  ]);
  const cab = files.find((f) => !f.path.endsWith(".resS"))!;
  const resS = files.find((f) => f.path === `${cab.path}.resS`)!;
  return { cab: cab.path, data: cab.data.slice(), resS: resS.data };
}

function loose({ cab, data, resS }: Files): Env {
  return load([
    { name: cab, data },
    { name: `${cab}.resS`, data: resS },
  ]);
}

const withoutResS = ({ cab, data }: Files): Env => load([{ name: cab, data }]);

function byName(env: Env, name: string): Asset {
  const found = [...env.assets()].find((a) => a.name === name);
  assert.ok(found, `no asset ${name}`);
  return found;
}

/** `diff` with a callback: its entries, and what it reported. */
function tolerant(before: Env, after: Env): { entries: DiffEntry[]; failures: Failure[] } {
  const failures: Failure[] = [];
  const entries = diff(before, after, { onError: (failure) => failures.push(failure) });
  assert.deepEqual(summary(diff(before, after, { onError: "skip" })), summary(entries));
  return { entries, failures };
}

const summary = (entries: DiffEntry[]): string[] => entries.map((e) => `${e.change} ${e.name}`);

/** Where `needle` (one byte per character) starts in `data`, from `from` on. */
function find(data: Uint8Array, needle: string, from = 0): number {
  const bytes = [...needle].map((c) => c.charCodeAt(0));
  for (let i = from; i + bytes.length <= data.length; i++) {
    if (bytes.every((b, j) => data[i + j] === b)) return i;
  }
  throw new Error(`${needle} not found`);
}

/** Make the name of the asset `name` run past its object: its length is the first field. */
function breakName(files: Files, name: string): Files {
  const data = files.data.slice();
  data.set([0xff, 0xff, 0xff, 0x7f], byName(loose(files), name).reader.byteStart);
  return { ...files, data };
}

/** Make the `.resS` path of the texture `name` run past its object, leaving its name readable. */
function breakStreamPath(files: Files, name: string): Files {
  const data = files.data.slice();
  const at = find(data, "archive:/", byName(loose(files), name).reader.byteStart);
  data.set([0xff, 0xff, 0xff, 0x7f], at - 4);
  return { ...files, data };
}

for (const name of ["constructor", "toString", "hasOwnProperty"]) {
  test(`a field renamed to ${name} is listed under both names`, () => {
    const from = "m_CompleteImageSize";
    const after = textures("v2");
    const renamed = new TextEncoder().encode(name.padEnd(from.length, "\0"));
    after.data.set(renamed, find(after.data, from));
    const changed = diff(loose(textures("v1")), loose(after)).find((e) => e.name === "changed");
    assert.deepEqual(changed?.fields, [
      "m_Width",
      from,
      "m_TextureFormat",
      "m_StreamData",
      name,
    ]);
  });
}

test("a missing .resS throws by default, naming the file, class and path id", () => {
  const files = textures("v1");
  const env = withoutResS(files);
  const first = [...env.assets("Texture2D")][0]!;
  for (const options of [undefined, {}, { onError: "throw" } as const]) {
    assert.throws(
      () => diff(env, env, options),
      (error) => {
        assert.ok(error instanceof ResourceNotFoundError);
        assert.equal(error.fileName, `${files.cab}.resS`);
        const where = `${files.cab}: Texture2D ${first.pathId}: `;
        assert.ok(error.message.startsWith(`${where}resource file `), error.message);
        return true;
      },
    );
  }
});

test("a self-diff without the .resS reports every texture and lists nothing", () => {
  const files = textures("v1");
  const env = withoutResS(files);
  const { entries, failures } = tolerant(env, withoutResS(files));
  assert.deepEqual(summary(entries), []);
  const ids = [...env.assets("Texture2D")].map((a) => a.pathId);
  assert.equal(ids.length, 4);
  // A loose file came out of no container, so `where` has none.
  assert.deepEqual(
    failures.map((f) => f.where),
    ids.map((pathId) => ({ file: files.cab, pathId })),
  );
  for (const { error } of failures) assert.ok(error instanceof ResourceNotFoundError);
});

test("the assets that can be compared are listed when others cannot", () => {
  const before = textures("v1");
  const env = withoutResS(before);
  const { entries, failures } = tolerant(env, loose(textures("v2")));
  // The object itself and the size of its streamed data are known without the .resS.
  assert.deepEqual(summary(entries), ["modified textures", "removed removed", "added added"]);
  assert.equal(entries[1]!.sizeDelta, -(192 + 16 * 16 * 4));
  assert.deepEqual(
    failures.map((f) => f.where.pathId),
    ["changed", "same", "repainted"].map((name) => byName(env, name).pathId),
  );
});

test("a failure is reported with the containers and error of the side that has it", () => {
  const good = loadFixture("editor/2019.4.41f2/uncompressed/texture");
  const cab = "CAB-f04fab77212e693fb63bdad7458f66fe";
  const bad = good.slice();
  // The texture's reference to its .resS, not the bundle's own list of files.
  const at = find(bad, `${cab}/${cab}.resS`) + `${cab}/${cab}.res`.length;
  bad[at] = "X".charCodeAt(0);
  const before = load([{ name: "old.bundle", data: good }]);
  const after = load([{ name: "new.bundle", data: bad }]);
  const { pathId } = [...after.assets("Texture2D")][0]!;

  const { entries, failures } = tolerant(before, after);
  assert.deepEqual(summary(entries), []);
  assert.deepEqual(
    failures.map((f) => f.where),
    [{ file: cab, container: "new.bundle", pathId }],
  );
  const { message } = failures[0]!.error;
  assert.ok(message.startsWith(`new.bundle: ${cab}: Texture2D ${pathId}: `), message);
  // The callback gets the error the default throws.
  assert.throws(() => diff(before, after), { name: "ResourceNotFoundError", message });
});

test("an asset whose name cannot be read is reported once, not listed as added or removed", () => {
  // Read by its type tree, a string whose length is too large is "", as upstream has it.
  const good = textures("v1-notypetree");
  const cases = ["same", "note"].flatMap((name) => {
    const bad = breakName(good, name);
    return [
      { name, before: good, after: bad },
      { name, before: bad, after: good },
      { name, before: bad, after: bad },
    ];
  });
  // Comparing a Texture2D reads its name again. Comparing a TextAsset compares only its bytes.
  for (const { name, before, after } of cases) {
    const { pathId, type } = byName(loose(good), name);
    const { entries, failures } = tolerant(loose(before), loose(after));
    assert.deepEqual(summary(entries), []);
    assert.deepEqual(
      failures.map((f) => f.where),
      [{ file: good.cab, pathId }],
    );
    const { error } = failures[0]!;
    assert.ok(error instanceof CorruptError);
    // Named once, though `asset.name` adds the context itself.
    assert.equal(error.message.split(`${type} ${pathId}: `).length, 2, error.message);
    assert.throws(() => diff(loose(before), loose(after)), { message: error.message });
  }
});

test("an asset without a container path whose name cannot be read is reported too", () => {
  // Without an AssetBundle object no asset has a path, so matching reads no name.
  const files = breakName(textures("v1-notypetree"), "note");
  const { pathId } = [...loose(files).assets("TextAsset")][0]!;
  // The AssetBundle type entry (class 142, not stripped, no script) made an unknown class.
  files.data[find(files.data, "\x8e\0\0\0\0\xff\xff") + 1] = 0x7f;
  const bad = loose(files);
  assert.ok([...bad.assets()].every((a) => a.path === undefined));

  const { entries, failures } = tolerant(load([]), bad);
  assert.equal(entries.length, 5);
  assert.deepEqual(
    failures.map((f) => f.where),
    [{ file: files.cab, pathId }],
  );
  assert.throws(() => diff(load([]), bad), { message: failures[0]!.error.message });
  // Its bytes say that it did not change, whatever its name.
  assert.deepEqual(tolerant(bad, bad), { entries: [], failures: [] });
});

test("an added or removed asset that cannot be read is reported, not listed", () => {
  const v1 = textures("v1");
  const bad = loose(breakStreamPath(v1, "removed"));
  const { pathId } = byName(bad, "removed");
  const v2 = loose(textures("v2"));
  for (const [before, after] of [
    [bad, v2],
    [v2, bad],
  ] as const) {
    const { entries, failures } = tolerant(before, after);
    assert.equal(entries.length, 4);
    assert.equal(entries.find((e) => e.name === "removed"), undefined);
    assert.deepEqual(
      failures.map((f) => f.where),
      [{ file: v1.cab, pathId }],
    );
    assert.ok(failures[0]!.error instanceof CorruptError);
    assert.throws(() => diff(before, after), {
      name: "CorruptError",
      message: new RegExp(`^${v1.cab}: Texture2D ${pathId}: `),
    });
  }
});

test("an AssetBundle object that cannot be read throws in every mode", () => {
  // Without its m_Container no asset of the build has a known path.
  const files = textures("v1");
  const bad = loose(breakName(files, "textures"));
  for (const onError of ["throw", "skip", () => assert.fail("reported")] as const) {
    assert.throws(() => diff(loose(files), bad, { onError }), {
      name: "CorruptError",
      message: new RegExp(`^${files.cab}: AssetBundle 1: `),
    });
  }
});

test("what the callback throws comes out of diff as it is", () => {
  const env = withoutResS(textures("v1"));
  const stop = new Error("stop");
  let calls = 0;
  const onError = (): never => {
    calls++;
    throw stop;
  };
  assert.throws(
    () => diff(env, env, { onError }),
    (error) => error === stop,
  );
  assert.equal(calls, 1);
  assert.equal(stop.message, "stop");
});

test("any other onError is a TypeError, with nothing to report", () => {
  const env = load([]);
  assert.throws(() => diff(env, env, { onError: "ignore" as "skip" }), {
    name: "TypeError",
    message: 'diff: onError must be "throw", "skip" or a function, got ignore',
  });
});
