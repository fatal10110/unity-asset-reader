// Skeletons that cannot be grouped, and the pages paired with the atlas text's
// page names (#396), on the spine fixtures of fixtures/BUILDING.md section 19.
// The expected page names are those of the atlas texts written there. What no
// fixture has is patched into the bytes of `spine/lz4/skeletons`.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CorruptError,
  load,
  ResourceNotFoundError,
  UnsupportedError,
  type Asset,
  type Env,
  type Failure,
} from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { spineSkeletons, type SpineAtlas, type SpineSkeleton } from "../src/index.js";

const DIR = "editor/2019.4.41f2/spine";

interface Files {
  cab: string;
  data: Uint8Array;
  others: { name: string; data: Uint8Array }[];
}

/** The `skeletons` bundle (hero and imp), unpacked, with a SerializedFile to patch. */
function skeletonFiles(): Files {
  const { files } = load(loadFixture(`${DIR}/lz4/skeletons`));
  const isResource = (path: string) => /\.(resS|resource)$/.test(path);
  const cab = files.find((f) => !isResource(f.path))!;
  const others = files.filter((f) => isResource(f.path));
  return {
    cab: cab.path,
    data: cab.data.slice(),
    others: others.map((f) => ({ name: f.path, data: f.data })),
  };
}

const loose = ({ cab, data, others }: Files): Env => load([{ name: cab, data }, ...others]);

function byName(env: Env, type: string, name: string): Asset {
  const found = [...env.assets()].filter((a) => a.type === type && a.name === name);
  assert.equal(found.length, 1, `${type} ${name}`);
  return found[0]!;
}

/** Overwrite the one place of `asset` that holds `from` with `to`, of the same length. */
function patch(files: Files, asset: Asset, from: Uint8Array, to: Uint8Array): void {
  assert.equal(to.length, from.length);
  const { byteStart } = asset.reader;
  const object = Buffer.from(files.data.subarray(byteStart, byteStart + asset.byteSize));
  const at = object.indexOf(from);
  assert.ok(at >= 0 && object.indexOf(from, at + 1) < 0, `${asset.name}: not there exactly once`);
  files.data.set(to, byteStart + at);
}

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

function int64(value: bigint): Uint8Array {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigInt64(0, value, true);
  return bytes;
}

/** Make a skeleton's `skeletonJSON` a null pointer. */
function nullSkeletonJson(files: Files, skeleton: string, json: string): bigint {
  const env = loose(files);
  const asset = byName(env, "MonoBehaviour", skeleton);
  patch(files, asset, int64(byName(env, "TextAsset", json).pathId), int64(0n));
  return asset.pathId;
}

/** Rename the `_MainTex` slot of the Material of a page. */
function dropMainTex(files: Files, page: string): void {
  const env = loose(files);
  const pathId = byName(env, "Texture2D", page).pathId;
  const materials = [...env.assets("Material")].filter((m) =>
    m.data.savedProperties.texEnvs.some(([, { texture }]) => texture.m_PathID === pathId),
  );
  assert.equal(materials.length, 1, page);
  patch(files, materials[0]!, utf8("_MainTex"), utf8("_MainTux"));
}

/** Replace hero's atlas text, filling it up to its length with line ends. */
function heroAtlasText(files: Files, text: string): void {
  const asset = byName(loose(files), "TextAsset", "hero.atlas") as Asset<"TextAsset">;
  const before = asset.data.bytes.slice();
  const after = new Uint8Array(before.length).fill(0x0a);
  after.set(utf8(text));
  patch(files, asset, before, after);
}

const names = (skeletons: SpineSkeleton[]): string[] => skeletons.map((s) => s.name).sort();

/** `namedPages` as `[page name, texture name]`. */
const pairs = ({ namedPages }: SpineAtlas): [string, string | undefined][] =>
  namedPages.map(({ name, texture }) => [name, texture?.name]);

function heroAtlas(files: Files): SpineAtlas {
  const hero = spineSkeletons(loose(files)).find((s) => s.name === "hero_SkeletonData");
  return hero!.atlases[0]!;
}

/** `spineSkeletons` with a callback: what it returned and what it reported. */
function tolerant(env: Env): { skeletons: SpineSkeleton[]; failures: Failure[] } {
  const failures: Failure[] = [];
  const skeletons = spineSkeletons(env, { onError: (failure) => failures.push(failure) });
  assert.deepEqual(names(spineSkeletons(env, { onError: "skip" })), names(skeletons));
  return { skeletons, failures };
}

/** The error `spineSkeletons` throws for an env by default. */
function thrown(env: Env): unknown {
  let first: unknown;
  for (const options of [undefined, {}, { onError: "throw" } as const]) {
    assert.throws(
      () => spineSkeletons(env, options),
      (error) => {
        first ??= error;
        assert.deepEqual(error, first);
        return true;
      },
    );
  }
  return first;
}

test("a skeleton with a null skeletonJSON is left out, the other one returned", () => {
  const files = skeletonFiles();
  const pathId = nullSkeletonJson(files, "hero_SkeletonData", "hero");
  const env = loose(files);
  const error = thrown(env);
  assert.ok(error instanceof CorruptError);
  assert.match(error.message, /hero_SkeletonData.*skeletonJSON/);

  const { skeletons, failures } = tolerant(env);
  assert.deepEqual(names(skeletons), ["imp_SkeletonData"]);
  assert.equal(skeletons[0]!.atlases.length, 2);
  assert.deepEqual(failures, [{ where: { file: files.cab, pathId }, error }]);
  assert.deepEqual(env.errors, [], "env.errors holds files only");
});

test("a skeleton whose page Material has no _MainTex is left out, the other one returned", () => {
  const files = skeletonFiles();
  dropMainTex(files, "imp-fx");
  const env = loose(files);
  const error = thrown(env);
  assert.ok(error instanceof CorruptError);
  assert.match(error.message, /has no _MainTex slot/);

  const { skeletons, failures } = tolerant(env);
  assert.deepEqual(names(skeletons), ["hero_SkeletonData"]);
  const { pathId } = byName(env, "MonoBehaviour", "imp_SkeletonData");
  assert.deepEqual(failures, [{ where: { file: files.cab, pathId }, error }]);
});

test("a skeleton is left out whatever the class of its error", () => {
  // `split` misses its atlas bundle, `ondemand` and `otheratlas` hold atlases
  // that are not supported.
  const env = load(
    ["skeletons", "split", "ondemand", "otheratlas"].map((name) => ({
      name,
      data: loadFixture(`${DIR}/lz4/${name}`),
    })),
  );
  const { skeletons, failures } = tolerant(env);
  assert.deepEqual(names(skeletons), ["hero_SkeletonData", "imp_SkeletonData"]);
  const byAsset = new Map(
    failures.map(({ where, error }) => {
      const asset = [...env.assets()].find(
        (a) => a.file === where.file && a.pathId === where.pathId,
      );
      return [asset?.name, error.constructor];
    }),
  );
  assert.equal(failures.length, 3);
  assert.deepEqual(
    byAsset,
    new Map<string | undefined, unknown>([
      ["wisp_SkeletonData", ResourceNotFoundError],
      ["ghost_SkeletonData", UnsupportedError],
      ["shade_SkeletonData", UnsupportedError],
    ]),
  );
});

test("skeletons without type trees are each reported", () => {
  const { skeletons, failures } = tolerant(load(loadFixture(`${DIR}/lz4-notypetree/skeletons`)));
  assert.deepEqual(skeletons, []);
  assert.equal(failures.length, 2);
  assert.ok(failures.every(({ error }) => error instanceof UnsupportedError));
});

test("what the callback throws ends the call as it is", () => {
  const files = skeletonFiles();
  nullSkeletonJson(files, "hero_SkeletonData", "hero");
  nullSkeletonJson(files, "imp_SkeletonData", "imp");
  const stop = new Error("stop");
  let calls = 0;
  assert.throws(
    () =>
      spineSkeletons(loose(files), {
        onError: () => {
          calls++;
          throw stop;
        },
      }),
    (error) => error === stop,
  );
  assert.equal(calls, 1);
});

test("an onError of any other value is a TypeError, even with nothing to skip", () => {
  for (const onError of ["ignore", true, null]) {
    assert.throws(
      () => spineSkeletons(load([]), { onError: onError as never }),
      (error) =>
        error instanceof TypeError &&
        error.message ===
          `spineSkeletons: onError must be "throw", "skip" or a function, got ${onError}`,
    );
  }
});

test("every page the atlas texts name comes with its texture", () => {
  const skeletons = spineSkeletons(load(loadFixture(`${DIR}/lz4/skeletons`)));
  const actual = Object.fromEntries(skeletons.map((s) => [s.name, s.atlases.map(pairs)]));
  assert.deepEqual(actual, {
    hero_SkeletonData: [
      [
        ["hero.png", "hero"],
        ["hero2.png", "hero2"],
      ],
    ],
    imp_SkeletonData: [[["imp.png", "imp"]], [["imp-fx.png", "imp-fx"]]],
  });
  for (const { pages, namedPages } of skeletons.flatMap((s) => s.atlases)) {
    for (const { texture } of namedPages) assert.ok(pages.includes(texture!));
  }
});

test("page names pair in any case and order, with a folder, a header and CRLF", () => {
  const files = skeletonFiles();
  heroAtlasText(
    files,
    "\uFEFF\r\npma: true\r\n\r\nimg/HERO2.PNG\r\nsize: 8,8\r\nbody\r\n \r\nHero.webp\r\nhead\r\n",
  );
  const atlas = heroAtlas(files);
  assert.deepEqual(pairs(atlas), [
    ["img/HERO2.PNG", "hero2"],
    ["Hero.webp", "hero"],
  ]);
  assert.deepEqual(
    atlas.pages.map((page) => page.name),
    ["hero", "hero2"],
    "pages keeps the materials' order",
  );
});

test("a page no texture is named after has none, and pages keeps every texture", () => {
  const files = skeletonFiles();
  heroAtlasText(files, "hero.png\nsize:8,8\nhead\nbounds:0,0,8,8\n\nhero3.png\nsize:8,8\n");
  const atlas = heroAtlas(files);
  assert.deepEqual(pairs(atlas), [
    ["hero.png", "hero"],
    ["hero3.png", undefined],
  ]);
  assert.equal(atlas.pages.length, 2);
});

test("a texture of exactly the page's name wins over one in another case", () => {
  const files = skeletonFiles();
  const env = loose(files);
  // Rename hero to HERO and hero2 to hero. A name is its length, then its bytes.
  const hero = byName(env, "Texture2D", "hero");
  const hero2 = byName(env, "Texture2D", "hero2");
  patch(files, hero, utf8("\x04\0\0\0hero"), utf8("\x04\0\0\0HERO"));
  patch(files, hero2, utf8("\x05\0\0\0hero2"), utf8("\x04\0\0\0hero\0"));
  const atlas = heroAtlas(files);
  assert.deepEqual(
    atlas.pages.map((page) => page.name),
    ["HERO", "hero"],
  );
  assert.equal(atlas.namedPages[0]!.name, "hero.png");
  assert.equal(atlas.namedPages[0]!.texture, atlas.pages[1]);
});
