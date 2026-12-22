// Which names of a MonoBehaviour are header and which are the script's own
// fields in `asset.data` (#382): the editor-only header names are header only
// in a file built for the editor, by its Unity version.

import assert from "node:assert/strict";
import { test } from "node:test";

import { loadFixture, suppliedTypeTreeGoldens } from "../../../fixtures/helpers.js";
import { toMonoBehaviourFields } from "../src/classes/fields.js";
import type { MonoBehaviourData } from "../src/classes/registry.js";
import { load } from "../src/env.js";
import { BuildTarget } from "../src/serialized/BuildTarget.js";
import { ClassID } from "../src/serialized/ClassID.js";
import type { UnityVersion } from "../src/serialized/SerializedFile.js";
import type { TypeTreeNodeData } from "../src/serialized/supplied.js";
import { objectBytes, synthetic } from "./class-readers.js";

/** Each editor-only header name, and its name in `asset.data`. */
const EDITOR_NAMES = {
  m_ObjectHideFlags: "objectHideFlags",
  m_ExtensionPtr: "extensionPtr",
  m_PrefabParentObject: "prefabParentObject",
  m_CorrespondingSourceObject: "correspondingSourceObject",
  m_PrefabInternal: "prefabInternal",
  m_PrefabInstance: "prefabInstance",
  m_PrefabAsset: "prefabAsset",
  m_EditorHideFlags: "editorHideFlags",
  m_EditorClassIdentifier: "editorClassIdentifier",
} as const;
type EditorName = keyof typeof EDITOR_NAMES;
const ALL = Object.keys(EDITOR_NAMES) as EditorName[];

// --- player build -------------------------------------------------------------------

const STRIPPED = "editor/2019.4.41f2/spine/lz4-notypetree/skeletons";
const SKELETON = "Assembly-CSharp.dll:Spine.Unity.SkeletonDataAsset";
const NODES: TypeTreeNodeData[] = Object.values(suppliedTypeTreeGoldens()[STRIPPED]!.objects)
  .find((object) => object.script === SKELETON)!
  .nodes.map(([level, type, name, byteSize, metaFlag]) => ({
    level,
    type,
    name,
    byteSize,
    metaFlag,
  }));

/** The first SkeletonDataAsset, its script's `atlasAssets` field declared as `name`. */
function skeleton(name: string) {
  const nodes = NODES.map((node) =>
    node.level === 1 && node.name === "atlasAssets" ? { ...node, name } : node,
  );
  const env = load([{ name: STRIPPED, data: loadFixture(STRIPPED) }], {
    typeTrees: { [SKELETON]: nodes },
  });
  const asset = [...env.assets("MonoBehaviour")].find((a) => a.data.fields)!;
  assert.notEqual(asset.reader.platform, BuildTarget.NoTarget);
  return asset.data;
}

for (const name of ALL) {
  test(`player build: a script field named ${name} stays in fields`, () => {
    const { fields: plain, ...header } = skeleton("atlasAssets");
    const { atlasAssets, ...others } = plain!;
    assert.ok(Array.isArray(atlasAssets) && atlasAssets.length > 0);

    const { fields, ...rest } = skeleton(name);
    assert.deepStrictEqual(fields, { ...others, [name]: atlasAssets });
    assert.deepStrictEqual(rest, header);
  });
}

// --- editor file --------------------------------------------------------------------

const FROM = objectBytes("editor/6000.3.25f1/lz4/main", ClassID.MonoBehaviour);

const POINTERS_2018_3 = [
  "m_CorrespondingSourceObject",
  "m_PrefabInstance",
  "m_PrefabAsset",
] as const;
const FLAGS = ["m_ObjectHideFlags", "m_EditorHideFlags"] as const;

/** The editor-only names in the header of each version, as `readEditorExtension()` gates them. */
const VERSIONS: { unity: UnityVersion; header: readonly EditorName[] }[] = [
  { unity: [6000, 3, 25, 1], header: [...FLAGS, ...POINTERS_2018_3, "m_EditorClassIdentifier"] },
  { unity: [2018, 3, 0, 1], header: [...FLAGS, ...POINTERS_2018_3, "m_EditorClassIdentifier"] },
  {
    unity: [2018, 2, 21, 1],
    header: [
      ...FLAGS,
      "m_CorrespondingSourceObject",
      "m_PrefabInternal",
      "m_EditorClassIdentifier",
    ],
  },
  {
    unity: [2018, 1, 9, 2],
    header: [...FLAGS, "m_PrefabParentObject", "m_PrefabInternal", "m_EditorClassIdentifier"],
  },
  {
    unity: [4, 2, 0, 1],
    header: [...FLAGS, "m_PrefabParentObject", "m_PrefabInternal", "m_EditorClassIdentifier"],
  },
  { unity: [4, 1, 5, 1], header: [...FLAGS, "m_PrefabParentObject", "m_PrefabInternal"] },
  { unity: [3, 5, 0, 1], header: [...FLAGS, "m_PrefabParentObject", "m_PrefabInternal"] },
  { unity: [3, 4, 2, 1], header: [...FLAGS, "m_ExtensionPtr"] },
  // No layout is known for these, so every name counts as header.
  { unity: [3, 3, 0, 1], header: ALL },
  { unity: [0, 0, 0, 0], header: ALL },
];

for (const { unity, header } of VERSIONS) {
  test(`editor file, Unity ${unity.slice(0, 3).join(".")}: its version's names are header`, () => {
    const reader = synthetic(FROM, FROM.bytes, unity, undefined, BuildTarget.NoTarget);
    const plain = reader.read() as MonoBehaviourData;
    // A distinct value per name; the mapping passes values through as they are.
    const editor = Object.fromEntries(ALL.map((name, i) => [name, i + 1]));
    const { fields, ...rest } = toMonoBehaviourFields({ ...editor, ...plain }, reader);

    const { m_GameObject, m_Enabled, m_Script, m_Name, ...script } = plain;
    assert.deepStrictEqual(rest, {
      gameObject: m_GameObject,
      enabled: m_Enabled !== 0,
      script: m_Script,
      name: m_Name,
      ...Object.fromEntries(header.map((name) => [EDITOR_NAMES[name], editor[name]])),
    });
    const left = ALL.filter((name) => !header.includes(name));
    assert.ok(Object.keys(script).length > 0);
    assert.deepStrictEqual(fields, {
      ...script,
      ...Object.fromEntries(left.map((name) => [name, editor[name]])),
    });
  });
}
