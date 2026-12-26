// Compares a bundle with what Unity's own WebExtract and binary2text say about
// it, as scripts/make-unity-tool-goldens.py records it (#558).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { readBundle } from "../src/bundle/BundleFile.js";
import { load } from "../src/env.js";
import { readSerializedFile } from "../src/serialized/SerializedFile.js";
import { readTypeTree } from "../src/serialized/TypeTreeReader.js";

interface UnityToolType {
  classId: number;
  /** An `m_RefTypes` entry. */
  ref: boolean;
  oldTypeHash: string;
  /** Class, namespace and assembly of a ref type. */
  script?: [string, string, string];
  /** `[level, type, name, byteSize, version]` in pre-order. */
  nodes: [number, string, string, number, number][];
}

/** One bundle of fixtures/unity-tool-goldens.json. */
export interface UnityToolGolden {
  files: Record<string, { size: number; sha256: string }>;
  serialized: Record<
    string,
    { types: UnityToolType[]; objects: Record<string, { classId: number; value: unknown }> }
  >;
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

/** `value` in the golden's notation, `expected` telling the forms of a float and a char array apart. */
function normalize(value: unknown, expected: unknown): unknown {
  if (typeof value === "bigint") return String(value);
  if (value instanceof Uint8Array) {
    return typeof expected === "string" && expected.startsWith("chars:")
      ? `chars:${value.length}`
      : `hex:${hex(value)}`;
  }
  if (typeof value === "number" && typeof expected === "string") {
    if (expected.startsWith("g6:")) {
      const same = Number(value.toPrecision(6)) === Number(expected.slice(3));
      return same ? expected : `g6:${value}`;
    }
    const bytes = Buffer.alloc(expected.startsWith("f32:") ? 4 : 8);
    if (bytes.length === 4) bytes.writeFloatBE(value);
    else bytes.writeDoubleBE(value);
    return `${bytes.length === 4 ? "f32" : "f64"}:${hex(bytes)}`;
  }
  if (Array.isArray(value)) {
    const items = Array.isArray(expected) ? expected : [];
    return value.map((item, i) => normalize(item, items[i]));
  }
  if (value !== null && typeof value === "object") {
    const fields = (expected ?? {}) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, normalize(item, fields[key])]),
    );
  }
  return value;
}

/**
 * Assert that every file, type tree and object value of `data` is what Unity's
 * tools give.
 *
 * @returns how many objects were compared
 */
export function assertMatchesUnityTools(
  name: string,
  data: Uint8Array,
  golden: UnityToolGolden,
): number {
  const { files } = readBundle(data);
  assert.deepEqual(
    Object.fromEntries(
      files.map((file) => [
        file.path,
        {
          size: file.data.length,
          sha256: createHash("sha256").update(file.data).digest("hex"),
        },
      ]),
    ),
    golden.files,
    `${name}: files`,
  );

  let compared = 0;
  const { objects } = load([{ name, data }]);
  for (const [path, expected] of Object.entries(golden.serialized)) {
    const parsed = readSerializedFile(files.find((file) => file.path === path)!.data);
    const types = [
      ...parsed.types.map((type) => ({ type, ref: false })),
      ...parsed.refTypes.map((type) => ({ type, ref: true })),
    ].map(({ type, ref }) => ({
      classId: type.classId,
      ref,
      nodes: type.nodes!.map((n) => [n.level, n.type, n.name, n.byteSize, n.version]),
      oldTypeHash: hex(type.oldTypeHash!),
      ...(ref ? { script: [type.className, type.namespace, type.assemblyName] } : {}),
    }));
    assert.deepEqual(types, expected.types, `${name}: types of ${path}`);

    const ofFile = objects.filter((object) => object.fileName === path);
    assert.deepEqual(
      ofFile.map((object) => String(object.pathId)).sort(),
      Object.keys(expected.objects).sort(),
      `${name}: objects of ${path}`,
    );
    for (const object of ofFile) {
      const { classId, value } = expected.objects[String(object.pathId)]!;
      const what = `${name}: object ${object.pathId} of class ${classId}`;
      assert.equal(object.type, classId, what);
      assert.deepEqual(normalize(readTypeTree(object), value), value, what);
      compared++;
    }
  }
  return compared;
}
