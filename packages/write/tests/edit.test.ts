import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import {
  type Env,
  load,
  type ObjectReader,
  open,
  readBundle,
  readSerializedFile,
  readTexture2D,
  type StreamFile,
  type TextAsset,
  type TypeTreeObject,
  UnsupportedError,
} from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { edit, writeBundle, writeSerializedFile, writeTypeTree } from "../src/index.js";
import { build } from "./files.js";

const EDITORS = ["2019.4.41f2", "6000.3.25f1"];
/** `spine/lz4/skeletons` has both classes in one file. */
const SPINE = "editor/2019.4.41f2/spine/lz4/skeletons";

/** Bytes that are not valid UTF-8. */
const BINARY = Uint8Array.of(0xff, 0x00, 0xc3, 0x28, 0x80);

/** Two mip levels of RGBA32: 4 x 4 and 2 x 2. */
const IMAGE = {
  width: 4,
  height: 4,
  format: 4,
  mipCount: 2,
  data: Uint8Array.from({ length: 80 }, (_, i) => (i * 13 + 5) & 0xff),
};

const find = (env: Env, type: "TextAsset" | "Texture2D"): ObjectReader => {
  const [asset] = env.assets(type);
  assert.ok(asset, `no ${type}`);
  return asset.reader;
};

/** The object in `env` with the path id of `object`. */
const again = (env: Env, { pathId }: ObjectReader): ObjectReader =>
  env.objects.find((object) => object.pathId === pathId)!;

/** What an env holds: its files, and for a SerializedFile its objects, by name. */
function contents(env: Env): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const serialized = new Set(env.objects.map((object) => object.fileName));
  for (const { path, data } of env.files) {
    if (!serialized.has(path)) {
      out.set(path, data);
      continue;
    }
    for (const { pathId, byteStart, byteSize } of readSerializedFile(data).objects) {
      out.set(`${path}: ${pathId}`, data.subarray(byteStart, byteStart + byteSize));
    }
  }
  return out;
}

/** Check that `after` has what `before` has, except for the bytes of the `edited` objects. */
function assertOthersEqual(before: Env, after: Env, edited: ObjectReader[]): void {
  const old = contents(before);
  const now = contents(after);
  assert.deepEqual([...now.keys()], [...old.keys()]);
  const different = [...old.keys()].filter(
    (key) => !Buffer.from(old.get(key)!).equals(now.get(key)!),
  );
  assert.deepEqual(
    different.sort(),
    edited.map(({ fileName, pathId }) => `${fileName}: ${pathId}`).sort(),
  );
}

function assertImage(before: ObjectReader, after: ObjectReader): void {
  const old = readTexture2D(before);
  const now = readTexture2D(after);
  assert.deepEqual(Buffer.from(now["image data"]), Buffer.from(IMAGE.data));
  assert.deepEqual(
    { ...now, "image data": null },
    {
      ...old,
      m_Width: 4,
      m_Height: 4,
      m_CompleteImageSize: 80,
      m_TextureFormat: 4,
      m_MipCount: 2,
      "image data": null,
      m_StreamData: { offset: 0, size: 0, path: "" },
    },
  );
}

// --- Acceptance -----------------------------------------------------------------

for (const editor of EDITORS) {
  for (const codec of ["uncompressed", "lz4", "lzma"]) {
    test(`${editor} ${codec}: a changed TextAsset and Texture2D read back, the rest is as before`, () => {
      const names = ["shared", "texture"].map((name) => `editor/${editor}/${codec}/${name}`);
      const inputs = names.map((name) => ({ name, data: loadFixture(name) }));
      const copies = inputs.map(({ data }) => data.slice());
      const env = load(inputs);
      const loaded = new Map([...contents(env)].map(([key, bytes]) => [key, bytes.slice()]));

      const text = find(env, "TextAsset");
      const texture = find(env, "Texture2D");
      assert.notEqual(readTexture2D(texture).m_StreamData!.path, "", "the data is in a .resS");
      const edits = edit(env);
      // Not in the order of the inputs, which the result has.
      edits.setTexture2D(texture, IMAGE);
      edits.setTextAsset(text, "changed \u{1f600}");
      const saved = edits.save();
      assert.deepEqual(
        saved.map(({ name }) => name),
        names,
      );
      for (const { data } of saved) assert.equal(readBundle(data).header.signature, "UnityFS");

      const after = load(saved);
      assertOthersEqual(env, after, [text, texture]);
      const { m_Script, ...rest } = again(after, text).read<TextAsset>();
      const { m_Script: _, ...oldRest } = text.read<TextAsset>();
      assert.equal(Buffer.from(m_Script).toString(), "changed \u{1f600}");
      assert.deepEqual(rest, oldRest);
      assertImage(texture, again(after, texture));

      // The env and the inputs are as they were.
      assert.deepEqual(contents(env), loaded);
      inputs.forEach(({ data }, i) => assert.ok(Buffer.from(data).equals(copies[i]!)));
    });
  }
}

test("a TextAsset and a Texture2D of one file change together", () => {
  const env = load(loadFixture(SPINE));
  const text = find(env, "TextAsset");
  const texture = find(env, "Texture2D");
  const edits = edit(env);
  edits.setTextAsset(text, BINARY);
  edits.setTexture2D(texture, IMAGE);
  const saved = edits.save();
  assert.equal(saved.length, 1);
  assert.equal(saved[0]!.name, "input 0");
  const after = load(saved);
  assertOthersEqual(env, after, [text, texture]);
  assert.deepEqual(Buffer.from(again(after, text).read<TextAsset>().m_Script), Buffer.from(BINARY));
  assertImage(texture, again(after, texture));
});

test("with nothing changed, save() returns an empty list", () => {
  const env = load([loadFixture(SPINE), loadFixture("editor/6000.3.25f1/lz4/shared")]);
  const edits = edit(env);
  assert.deepEqual(edits.save(), []);

  // Edits that give the bytes an object has change nothing either.
  for (const object of env.objects) edits.setValue(object, object.readTypeTree());
  const text = find(env, "TextAsset");
  edits.setTextAsset(text, "changed");
  assert.equal(edits.save().length, 1);
  edits.setTextAsset(text, text.read<TextAsset>().m_Script.slice());
  assert.deepEqual(edits.save(), []);
});

// --- Edits ----------------------------------------------------------------------

test("setValue() and setBytes() replace an object, and the last edit of it wins", () => {
  const env = load(loadFixture(SPINE));
  const object = find(env, "TextAsset");
  const value = { ...object.readTypeTree(), m_Name: "renamed" };
  const edits = edit(env);
  edits.setTextAsset(object, "lost");
  edits.setValue(object, value);
  assert.deepEqual(again(load(edits.save()), object).readTypeTree(), value);

  const bytes = writeTypeTree(
    object.serializedType!.nodes!,
    { ...value, m_Script: "from bytes" },
    { bigEndian: false },
  );
  edits.setBytes(object, bytes);
  const after = load(edits.save());
  assert.deepEqual(again(after, object).readTypeTree(), { ...value, m_Script: "from bytes" });
  assertOthersEqual(env, after, [object]);
});

test("a TextAsset changes without a type tree, to text, bytes and nothing", () => {
  for (const editor of EDITORS) {
    const env = load(loadFixture(`editor/${editor}/lz4-notypetree/shared`));
    const object = find(env, "TextAsset");
    assert.equal(object.serializedType!.nodes!, null);
    for (const content of ["", "a", "four", "\ufeffbom é", BINARY, new Uint8Array(0)]) {
      const edits = edit(env);
      edits.setTextAsset(object, content);
      const after = load(edits.save());
      assertOthersEqual(env, after, [object]);
      const { m_Name, m_Script } = again(after, object).read<TextAsset>();
      assert.equal(m_Name, object.read<TextAsset>().m_Name);
      assert.deepEqual(Buffer.from(m_Script), Buffer.from(content as string));
    }
  }
});

test("a loose TextAsset of Unity 5.0 keeps its m_PathName, in both byte orders", () => {
  for (const bigEndian of [false, true]) {
    const string = (text: string): Buffer => {
      const out = Buffer.alloc(4 + Math.ceil(text.length / 4) * 4);
      if (bigEndian) out.writeInt32BE(text.length);
      else out.writeInt32LE(text.length);
      out.write(text, 4);
      return out;
    };
    const object = (script: string): Buffer =>
      Buffer.concat([string("notes"), string(script), string("Assets/notes.txt")]);
    const old = object("old text");
    const table = [{ pathId: 7n, start: 0, size: old.length }];
    const data = build(15, table, old, { bigEndian });
    const env = load({ name: "level0", data });
    const edits = edit(env);
    edits.setTextAsset(env.objects[0]!, "a new text");
    assert.deepEqual(edits.save(), [
      {
        name: "level0",
        data: writeSerializedFile(data, new Map([[7n, new Uint8Array(object("a new text"))]])),
      },
    ]);
    const [asset] = load(edits.save()).assets("TextAsset");
    assert.equal(asset!.data.text, "a new text");
    assert.equal(asset!.data.pathName, "Assets/notes.txt");
  }
});

test("a Texture2D from before Unity 5.2 has a mip flag, and no stream data to clear", () => {
  // No fixture is that old: give a texture the fields it would have.
  const [file] = load(loadFixture("editor/2019.4.41f2/uncompressed/texture")).files;
  /** Load `data` with the older type tree. */
  const loadOld = (data: Uint8Array): ObjectReader & { env: Env } => {
    const env = load({ name: "old", data });
    const object = find(env, "Texture2D");
    const nodes = object.serializedType!.nodes!;
    nodes.splice(nodes.findIndex(({ name }) => name === "m_StreamData"));
    const flag = nodes.find(({ name }) => name === "m_MipCount")!;
    Object.assign(flag, { name: "m_MipMap", type: "bool", byteSize: 1 });
    return Object.assign(object, { env });
  };
  const object = find(load(file!.data), "Texture2D");
  const { m_MipCount: _, m_StreamData: __, ...value } = object.readTypeTree();
  const nodes = loadOld(file!.data).serializedType!.nodes!;
  const old: TypeTreeObject = { ...value, m_MipMap: false };
  const bytes = writeTypeTree(nodes, old, { bigEndian: false });
  const texture = loadOld(writeSerializedFile(file!.data, new Map([[object.pathId, bytes]])));
  assert.deepEqual(texture.readTypeTree(), old);

  for (const mipCount of [2, 1]) {
    const edits = edit(texture.env);
    edits.setTexture2D(texture, { ...IMAGE, mipCount });
    assert.deepEqual(loadOld(edits.save()[0]!.data).readTypeTree(), {
      ...old,
      m_Width: 4,
      m_Height: 4,
      m_CompleteImageSize: 80,
      m_TextureFormat: 4,
      m_MipMap: mipCount > 1,
      "image data": IMAGE.data,
    });
  }
});

// --- Containers -----------------------------------------------------------------

const bundle = (files: StreamFile[]): Uint8Array =>
  writeBundle(readBundle(loadFixture("editor/2019.4.41f2/lz4/shared")).header, files);

/** A SerializedFile with one TextAsset, whose path id is `pathId`. */
const textFile = (pathId: bigint): Uint8Array => {
  const object = Buffer.from("\x01\0\0\0a\0\0\0\x03\0\0\0old\0\0\0\0\0", "latin1");
  return build(17, [{ pathId, start: 0, size: object.length }], object);
};

test("a bundle inside a bundle is written back into it", () => {
  const inner = bundle([
    { path: "CAB-1", data: textFile(1n), flags: 4 },
    { path: "CAB-1.resS", data: BINARY, flags: 0 },
  ]);
  const outer = bundle([
    { path: "CAB-2", data: textFile(2n), flags: 4 },
    { path: "inner.bundle", data: inner, flags: 0 },
    { path: "CAB-3", data: textFile(3n), flags: 4 },
  ]);
  const env = load({ name: "outer.bundle", data: outer });
  const edits = edit(env);
  for (const object of env.objects.slice(0, 2)) {
    edits.setTextAsset(object, `new ${object.pathId}`);
  }
  const saved = edits.save();
  assert.deepEqual(
    saved.map(({ name }) => name),
    ["outer.bundle"],
  );
  assert.deepEqual(
    readBundle(saved[0]!.data).files.map(({ path, flags }) => [path, flags]),
    [
      ["CAB-2", 4],
      ["inner.bundle", 0],
      ["CAB-3", 4],
    ],
  );
  const after = load(saved);
  assertOthersEqual(env, after, env.objects.slice(0, 2));
  assert.deepEqual(
    [...after.assets("TextAsset")].map((asset) => asset.data.text),
    ["new 2", "new 1", "old"],
  );
});

test("inputs of one name, and files with an error, are kept apart and kept", () => {
  const broken = textFile(9n);
  broken[11] = 1; // a format version no reader has
  const data = bundle([
    { path: "CAB-9", data: broken, flags: 4 },
    { path: "CAB-1", data: textFile(1n), flags: 4 },
  ]);
  const env = load(
    [data, data, data].map((data) => ({ name: "same", data })),
    { onError: "skip" },
  );
  assert.equal(env.errors.length, 3);
  const edits = edit(env);
  edits.setTextAsset(env.objects[2]!, "third");
  edits.setTextAsset(env.objects[1]!, "second");
  const saved = edits.save();
  assert.deepEqual(
    saved.map(({ name, data }) => [
      name,
      [...load(data, { onError: "skip" }).assets("TextAsset")][0]!.data.text,
    ]),
    [
      ["same", "second"],
      ["same", "third"],
    ],
  );
  assert.deepEqual(Buffer.from(readBundle(saved[0]!.data).files[0]!.data), Buffer.from(broken));
});

test("a file open() unwrapped from gzip is returned without that layer", async () => {
  const env = await open({ name: "level0.gz", data: new Uint8Array(gzipSync(textFile(1n))) });
  const edits = edit(env);
  edits.setTextAsset(env.objects[0]!, "new");
  const [saved] = edits.save();
  assert.equal(saved!.name, "level0.gz");
  assert.equal([...load(saved!).assets("TextAsset")][0]!.data.text, "new");
});

// --- Refusals -------------------------------------------------------------------

/** A `UnityWebData1.0` container with one file. */
function webData(path: string, data: Uint8Array): Uint8Array {
  const head = Buffer.alloc(16 + 4 + 12 + path.length);
  head.write("UnityWebData1.0\0", "latin1");
  head.writeInt32LE(head.length, 16);
  head.writeInt32LE(head.length, 20);
  head.writeInt32LE(data.length, 24);
  head.writeInt32LE(path.length, 28);
  head.write(path, 32, "latin1");
  return new Uint8Array(Buffer.concat([head, data]));
}

test("an object in a UnityWeb, UnityRaw or UnityWebData file is refused", () => {
  const fs = bundle([{ path: "CAB-1", data: textFile(1n), flags: 4 }]);
  // In format 6 the three share a layout, but for one byte after the flags.
  const signed = (signature: string): Uint8Array => {
    const files = [{ path: "CAB-1", data: textFile(1n), flags: 4 }];
    const header = { ...readBundle(fs).header, version: 6, unityRevision: "5.6.0f1", flags: 0 };
    const out = writeBundle(header, files);
    const flagsEnd = 8 + 4 + "5.x.x\0".length + "5.6.0f1\0".length + 8 + 4 + 4 + 4;
    return new Uint8Array(
      Buffer.concat([
        Buffer.from(`${signature}\0`),
        out.subarray(8, flagsEnd),
        Buffer.alloc(1),
        out.subarray(flagsEnd),
      ]),
    );
  };
  const cases: [found: string, data: Uint8Array][] = [
    ["UnityWeb", signed("UnityWeb")],
    ["UnityRaw", signed("UnityRaw")],
    ["UnityWebData", webData("level0", textFile(1n))],
    ["UnityWebData", webData("data.unity3d", fs)],
  ];
  for (const [found, data] of cases) {
    const env = load({ name: "the input", data });
    const object = find(env, "TextAsset");
    const edits = edit(env);
    for (const change of [
      () => edits.setBytes(object, BINARY),
      () => edits.setTextAsset(object, "new"),
    ]) {
      assert.throws(
        change,
        (error: unknown) =>
          error instanceof UnsupportedError &&
          error.kind === "container to write" &&
          error.found === found &&
          error.message.includes('"the input"'),
        found,
      );
    }
    assert.deepEqual(edits.save(), []);
  }
});

test("a class that needs a type tree is refused without one", () => {
  for (const editor of EDITORS) {
    const env = load(loadFixture(`editor/${editor}/lz4-notypetree/texture`));
    const texture = find(env, "Texture2D");
    const edits = edit(env);
    for (const change of [
      () => edits.setTexture2D(texture, IMAGE),
      () => edits.setValue(texture, { m_Name: "a" }),
    ]) {
      assert.throws(
        change,
        (error: unknown) =>
          error instanceof UnsupportedError && error.kind === "object without a type tree",
      );
    }
    assert.deepEqual(edits.save(), []);
  }
});

test("an object of another env or class, and values that do not fit, are refused", () => {
  const env = load(loadFixture(SPINE));
  const text = find(env, "TextAsset");
  const texture = find(env, "Texture2D");
  const edits = edit(env);
  const foreign = find(load(loadFixture(SPINE)), "TextAsset");
  assert.throws(() => edits.setBytes(foreign, BINARY), /was not loaded by this env/);
  assert.throws(() => edits.setTextAsset(texture, "a"), /Texture2D .* expected a TextAsset/);
  assert.throws(() => edits.setTexture2D(text, IMAGE), /TextAsset .* expected a Texture2D/);
  assert.throws(() => edits.setTextAsset(text, "\ud800"), /lone surrogate/);
  for (const wrong of [{ width: -1 }, { height: 1.5 }, { mipCount: 0 }, { format: 2 ** 31 }]) {
    assert.throws(() => edits.setTexture2D(texture, { ...IMAGE, ...wrong }), RangeError);
  }
  assert.deepEqual(edits.save(), []);
});

test("an error of save() starts with the names of the files", () => {
  const data = textFile(1n);
  const env = load({ name: "a.bundle", data: bundle([{ path: "CAB-1", data, flags: 4 }]) });
  const object = env.objects[0]!;
  const edits = edit(env);
  edits.setBytes(object, { length: 2 ** 32 } as Uint8Array);
  assert.throws(() => edits.save(), /^RangeError: a\.bundle: CAB-1: object 1 would take/);
});
