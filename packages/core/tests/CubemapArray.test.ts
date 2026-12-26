// The CubemapArray reader (#357): on the cubemap-array bundles
// (fixtures/BUILDING.md section 38), built with and without type trees, each
// object against UnityPy's read_typetree() dump and its own type tree; and on
// objects laid out from Unity's own player type trees at every version TPK
// records from 2019.1 (fixtures/tpk-trees.json), R12. The layouts of 2019.1 to
// 2020.1 have no fixture: only those hand-built objects check them.
import assert from "node:assert/strict";
import { test } from "node:test";

import { loadFixture } from "../../../fixtures/helpers.js";
import { readCubemapArray } from "../src/classes/CubemapArray.js";
import { GraphicsFormat, textureFormatOfGraphicsFormat } from "../src/classes/GraphicsFormat.js";
import type { CubemapArrayData } from "../src/classes/registry.js";
import { diff } from "../src/diff.js";
import { load, type Env } from "../src/env.js";
import { CorruptError, UnsupportedError } from "../src/errors.js";
import { BuildTarget } from "../src/serialized/BuildTarget.js";
import { ClassID } from "../src/serialized/ClassID.js";
import type { UnityVersion } from "../src/serialized/SerializedFile.js";
import { objectsOf } from "./class-readers.js";
import { goldenForm, goldenTree, readerOf, template, versionRefusal, withTail } from "./media.js";
import { filled, serializedOf, TPK, tpkReader, treeAt, versionOf } from "./tpk-layouts.js";

const EDITORS = ["2022.3.62f3", "6000.3.26f1"];
const COUNTS = { windows: 6, android: 4, streamed: 2 };
const bundle = (editor: string, kind: string, name: string) =>
  `editor/${editor}/cubemap-array/${kind}/${name}`;
const BUNDLES = EDITORS.flatMap((editor) =>
  ["lz4", "lz4-notypetree"].flatMap((kind) =>
    Object.entries(COUNTS).map(([name, count]) => ({ name: bundle(editor, kind, name), count })),
  ),
);
const WINDOWS_2022 = bundle("2022.3.62f3", "lz4", "windows");

for (const { name, count } of BUNDLES) {
  const typed = !name.includes("/lz4-notypetree/");
  test(`${name}: every field equals UnityPy's dump${typed ? " and readTypeTree()" : ", without a type tree"}`, () => {
    const objects = objectsOf(name, ClassID.CubemapArray);
    assert.equal(objects.length, count);
    const tree = goldenTree(name, ClassID.CubemapArray);
    for (const { reader, dump, enableTypeTree } of objects) {
      assert.equal(enableTypeTree, typed);
      assert.ok(dump, `${name} ${reader.pathId}: no dump`);
      const data = readCubemapArray(reader);
      assert.equal(reader.position, reader.byteSize, "byteSize not consumed exactly");
      // Every field, in Unity's order, with the oracle's values.
      assert.deepEqual(Object.keys(data), Object.keys(dump));
      assert.deepEqual(goldenForm(tree, data), dump);
      // obj.read() adds the resolved image data and the platform, nothing else.
      const { imageData, platform, ...fields } = reader.read<CubemapArrayData>();
      assert.deepEqual(fields, data);
      assert.equal(imageData.length, data.m_DataSize);
      assert.equal(
        platform,
        name.endsWith("/android") ? BuildTarget.Android : BuildTarget.StandaloneWindows64,
      );
      if (typed) {
        // The same object through its type tree: only the offset's type differs.
        const own = reader.readTypeTree() as Record<string, unknown>;
        const stream = own.m_StreamData as { offset: bigint };
        assert.deepEqual(data, {
          ...own,
          m_StreamData: { ...stream, offset: Number(stream.offset) },
        });
      }
    }
  });
}

test("asset.data: the friendly names, a cube count and no height or depth", () => {
  for (const { name, count } of BUNDLES) {
    const assets = [...load(loadFixture(name)).assets("CubemapArray")];
    assert.equal(assets.length, count, name);
    for (const asset of assets) {
      const { data } = asset;
      assert.equal(data.name, asset.name);
      assert.deepEqual([data.width, data.cubemapCount, data.mipCount], [16, 2, 5]);
      assert.equal(data.dataSize, data.imageData.length);
      assert.ok(!("height" in data) && !("depth" in data));
      // The editor's own TextureFormat and color space, which name the texture.
      assert.equal(textureFormatOfGraphicsFormat(data.format), Number(asset.name.split("_")[1]));
      const key = Object.entries(GraphicsFormat).find(([, v]) => v === data.format)![0];
      assert.equal(key.endsWith("_SRGB"), asset.name.endsWith("_sRGB"), asset.name);
    }
  }
});

test("image data in the .resS is the bytes the readable copy holds inline", () => {
  for (const editor of EDITORS) {
    const inline = new Map(
      [...load(loadFixture(bundle(editor, "lz4", "windows"))).assets("CubemapArray")].map((a) => [
        a.name.replace("cubes", "streamed"),
        a.reader.read<CubemapArrayData>().imageData,
      ]),
    );
    for (const kind of ["lz4", "lz4-notypetree"]) {
      const offsets: number[] = [];
      for (const { reader } of objectsOf(bundle(editor, kind, "streamed"), ClassID.CubemapArray)) {
        const data = reader.read<CubemapArrayData>();
        assert.equal(data["image data"].length, 0);
        assert.match(data.m_StreamData.path, /\.resS$/);
        assert.deepEqual(data.imageData, inline.get(data.m_Name), data.m_Name);
        offsets.push(data.m_StreamData.offset);
      }
      // One of the two does not start the .resS.
      assert.equal(offsets.filter((offset) => offset > 0).length, 1);
    }
  }
});

// --- diff() without type trees ------------------------------------------------------------

/** The files of a bundle without type trees, its `.resS` replaced by `edit`'s result. */
function rebuilt(name: string, edit: (resS: Uint8Array) => Uint8Array): Env {
  const { files } = load(loadFixture(name));
  assert.equal(files.length, 2);
  return load(
    files.map(({ path, data }) => ({
      name: path,
      data: path.endsWith(".resS") ? edit(data) : data,
    })),
  );
}

test("diff() without type trees reports a same-size repaint in the .resS", () => {
  for (const editor of EDITORS) {
    const name = bundle(editor, "lz4-notypetree", "streamed");
    const before = rebuilt(name, (resS) => resS);
    assert.deepEqual(
      diff(
        before,
        rebuilt(name, (resS) => resS.slice()),
      ),
      [],
    );
    for (const { reader } of objectsOf(name, ClassID.CubemapArray)) {
      const { m_Name, m_StreamData } = readCubemapArray(reader);
      const after = rebuilt(name, (resS) => {
        const out = resS.slice();
        out[m_StreamData.offset + 5]! ^= 0xff;
        return out;
      });
      assert.deepEqual(
        diff(before, after).map((e) => [e.change, e.type, e.name, e.sizeDelta, e.fields]),
        [["modified", "CubemapArray", m_Name, 0, undefined]],
      );
    }
  }
});

test("diff() without type trees counts the streamed bytes of a removed one", () => {
  const name = bundle("6000.3.26f1", "lz4-notypetree", "streamed");
  const removed = diff(load(loadFixture(name)), load([])).filter((e) => e.type === "CubemapArray");
  const sizes = objectsOf(name, ClassID.CubemapArray).map(
    ({ reader }) => -(reader.byteSize + readCubemapArray(reader).m_DataSize),
  );
  assert.deepEqual(
    removed.map((e) => e.sizeDelta),
    sizes,
  );
});

// --- hand-built layouts at every TPK version ------------------------------------------------

/** The one TPK key whose layout no release has (the ponytail on `readTexture`). */
const INTERIM = "2020.2.0a11";
const LAYOUTS = TPK[String(ClassID.CubemapArray)]!;

for (const [key, nodes] of Object.entries(LAYOUTS)) {
  const interim = key === INTERIM;
  test(`TPK CubemapArray ${key}: ${interim ? "an interim alpha is misread" : "a filled object reads the same through Unity's type tree"}`, () => {
    const from = template(WINDOWS_2022, ClassID.CubemapArray);
    const reader = tpkReader(from, filled(nodes), nodes, versionOf(key));
    const tree = reader.readTypeTree() as Record<string, unknown>;
    assert.equal(reader.position, reader.byteSize);
    const stream = tree.m_StreamData as { offset: bigint | number };
    const want = { ...tree, m_StreamData: { ...stream, offset: Number(stream.offset) } };
    if (interim) {
      let got: unknown;
      try {
        got = readCubemapArray(reader);
      } catch (error) {
        assert.ok(error instanceof CorruptError, String(error));
        return;
      }
      assert.notDeepEqual(got, want);
      return;
    }
    const data = readCubemapArray(reader);
    assert.equal(reader.position, reader.byteSize);
    assert.deepEqual(Object.keys(data), Object.keys(tree));
    assert.deepEqual(data, want);
  });
}

test("the releases at each gate read as Unity's type tree of that version", () => {
  assert.ok(Object.keys(LAYOUTS).includes(INTERIM));
  const from = template(WINDOWS_2022, ClassID.CubemapArray);
  // Either side of 2020.1 (64-bit stream offset), 2020.2 and 2023.2.
  for (const text of [
    "2019.1.0f1",
    "2019.4.41f2",
    "2020.1.17f1",
    "2020.2.0f1",
    "2023.1.22f1",
    "2023.2.0f1",
    "6000.6.4f1",
  ]) {
    const version = versionOf(text);
    const nodes = treeAt(ClassID.CubemapArray, version.unity);
    const reader = tpkReader(from, filled(nodes), nodes, version);
    const data = readCubemapArray(reader);
    const tree = reader.readTypeTree() as Record<string, unknown>;
    assert.deepEqual(Object.keys(data), Object.keys(tree), text);
    assert.equal(data.m_CubemapCount, tree.m_CubemapCount, text);
    assert.equal("m_UsageMode" in data, !/^(2019|2020\.1)/.test(text), text);
    assert.equal("m_DownscaleFallback" in data, !/^(2023\.2|6000)/.test(text), text);
  }
});

// --- refusals -------------------------------------------------------------------------------

test("older than 2019.1, of an unknown version or an editor file is refused", () => {
  const from = template(WINDOWS_2022, ClassID.CubemapArray);
  const bytes = serializedOf(WINDOWS_2022).bytes(from.info.pathId);
  const at = (unity: UnityVersion, platform?: BuildTarget) =>
    readerOf(from, bytes, platform === undefined ? { unity } : { unity, platform });
  assert.throws(() => readCubemapArray(at([2018, 4, 36, 1])), versionRefusal("2018.4.36"));
  assert.throws(
    () => readCubemapArray(readerOf(from, bytes, { unity: [0, 0, 0, 0], text: "0.0.0" })),
    (err: unknown) => err instanceof UnsupportedError && err.kind === "Unity version",
  );
  assert.throws(
    () => readCubemapArray(at([2022, 3, 62, 3], BuildTarget.NoTarget)),
    (err: unknown) => err instanceof UnsupportedError && err.kind === "build target",
  );
});

test("a truncated object or one with bytes left over is corrupt", () => {
  const from = template(WINDOWS_2022, ClassID.CubemapArray);
  const bytes = serializedOf(WINDOWS_2022).bytes(from.info.pathId);
  const origin = { unity: [2022, 3, 62, 3] as UnityVersion };
  assert.ok(readCubemapArray(readerOf(from, bytes, origin)));
  assert.throws(
    () => readCubemapArray(readerOf(from, bytes.subarray(0, bytes.length - 2), origin)),
    CorruptError,
  );
  assert.throws(
    () => readCubemapArray(readerOf(from, withTail(bytes, 0, 0, 0, 0), origin)),
    (err: unknown) => err instanceof CorruptError && /ends at/.test(err.message),
  );
});
