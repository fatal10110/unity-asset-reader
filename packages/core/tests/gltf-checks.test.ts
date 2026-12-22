// The checks of GltfWriter.toGlb() (#391). Each case breaks one rule of a valid
// file, and is written twice: by `assemble` below, which follows the glTF 2.0
// spec and checks nothing, so that the Khronos validator can say what is wrong
// with the file; and by the writer, which must refuse it.

import assert from "node:assert/strict";
import { test } from "node:test";
import * as gltfValidator from "gltf-validator";

import {
  GltfWriter,
  UnsupportedError,
  type GltfAccessor,
  type GltfAnimation,
  type GltfComponentArray,
  type GltfMesh,
  type GltfNode,
  type GltfSkin,
} from "../src/index.js";

/** The part of the validator's report the tests read (it ships no types). */
interface Report {
  issues: {
    numErrors: number;
    numWarnings: number;
    messages: { code: string; message: string; severity: number; pointer?: string }[];
  };
}
const validator = gltfValidator as unknown as {
  validateBytes(data: Uint8Array, options: object): Promise<Report>;
};
const validate = async (glb: Uint8Array): Promise<Report["issues"]> =>
  (await validator.validateBytes(glb, { format: "glb", writeTimestamp: false, maxIssues: 0 }))
    .issues;

/** A file's content, as passed to the writer's `add` methods. */
interface Doc {
  accessors: GltfAccessor[];
  meshes: GltfMesh[];
  nodes: GltfNode[];
  skins: GltfSkin[];
  animations: GltfAnimation[];
  scene: number[];
}

// The accessors of `valid`, by index.
const [POSITION, INDICES, COLOR, JOINTS, WEIGHTS, DELTAS, TIMES, MOVES, FADES] = [
  0, 1, 2, 3, 4, 5, 6, 7, 8,
] as const;

/** A valid file: a skinned triangle with a color and a morph target, two joints, an animation. */
function valid(): Doc {
  const vertex = { target: "ARRAY_BUFFER" } as const;
  return {
    accessors: [
      {
        data: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        type: "VEC3",
        bounds: true,
        ...vertex,
      },
      { data: new Uint16Array([0, 1, 2]), type: "SCALAR", target: "ELEMENT_ARRAY_BUFFER" },
      { data: new Uint8Array(12).fill(255), type: "VEC4", normalized: true, ...vertex },
      { data: new Uint8Array([0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]), type: "VEC4", ...vertex },
      { data: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), type: "VEC4", ...vertex },
      {
        data: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        type: "VEC3",
        bounds: true,
        ...vertex,
      },
      { data: new Float32Array([0, 0.5, 1]), type: "SCALAR", bounds: true },
      { data: new Float32Array([0, 0, 0, 0, 1, 0, 0, 2, 0]), type: "VEC3" },
      { data: new Float32Array([0, 1, 0]), type: "SCALAR" },
    ],
    meshes: [
      {
        primitives: [
          {
            attributes: {
              POSITION,
              COLOR_0: COLOR,
              JOINTS_0: JOINTS,
              WEIGHTS_0: WEIGHTS,
            },
            indices: INDICES,
            targets: [{ POSITION: DELTAS }],
          },
        ],
        weights: [0],
      },
    ],
    nodes: [{ mesh: 0, skin: 0 }, { name: "hip", children: [2] }, { name: "spine" }],
    skins: [{ joints: [1, 2] }],
    animations: [
      {
        channels: [
          { sampler: 0, target: { node: 1, path: "translation" } },
          { sampler: 1, target: { node: 0, path: "weights" } },
        ],
        samplers: [
          { input: TIMES, output: MOVES },
          { input: TIMES, output: FADES },
        ],
      },
    ],
    scene: [0, 1],
  };
}

const WIDTHS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function componentType(data: GltfComponentArray): number {
  if (data instanceof Float32Array) return 5126;
  if (data instanceof Uint32Array) return 5125;
  if (data instanceof Uint16Array) return 5123;
  if (data instanceof Int16Array) return 5122;
  return data instanceof Uint8Array ? 5121 : 5120;
}

/** The document as a .glb, without a single check (glTF 2.0 spec, GLB File Format). */
function assemble(doc: Doc): Uint8Array {
  const bin: number[] = [];
  const bufferViews: object[] = [];
  const accessors = doc.accessors.map(({ data, type, target, normalized, bounds }, bufferView) => {
    bufferViews.push({
      buffer: 0,
      byteOffset: bin.length,
      byteLength: data.byteLength,
      target: target && { ARRAY_BUFFER: 34962, ELEMENT_ARRAY_BUFFER: 34963 }[target],
    });
    bin.push(...new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    while (bin.length % 4 !== 0) bin.push(0);
    const width = WIDTHS[type];
    const component = (c: number) => Array.from(data).filter((_, i) => i % width === c);
    const each = (pick: (...values: number[]) => number) =>
      Array.from({ length: width }, (_, c) => pick(...component(c)));
    return {
      bufferView,
      componentType: componentType(data),
      normalized,
      count: data.length / width,
      type,
      ...(bounds && { min: each(Math.min), max: each(Math.max) }),
    };
  });
  const json = Buffer.from(
    JSON.stringify({
      asset: { version: "2.0", generator: "test" },
      scene: 0,
      scenes: [{ nodes: doc.scene }],
      nodes: doc.nodes,
      meshes: doc.meshes,
      skins: doc.skins,
      animations: doc.animations,
      accessors,
      bufferViews,
      buffers: [{ byteLength: bin.length }],
    }),
  );
  const chunk = (type: string, bytes: Buffer, fill: string): Buffer => {
    const padded = Buffer.alloc(bytes.length + (-bytes.length & 3), fill);
    bytes.copy(padded);
    const header = Buffer.alloc(8);
    header.writeUInt32LE(padded.length, 0);
    header.write(type, 4, "latin1");
    return Buffer.concat([header, padded]);
  };
  const chunks = [chunk("JSON", json, " "), chunk("BIN\0", Buffer.from(bin), "\0")];
  const header = Buffer.from("glTF\x02\0\0\0\0\0\0\0", "latin1");
  header.writeUInt32LE(12 + chunks[0]!.length + chunks[1]!.length, 8);
  return new Uint8Array(Buffer.concat([header, ...chunks]));
}

/** A writer holding the document. */
function writer(doc: Doc): GltfWriter {
  const gltf = new GltfWriter("test");
  for (const accessor of doc.accessors) gltf.addAccessor(accessor);
  for (const mesh of doc.meshes) gltf.addMesh(mesh);
  for (const node of doc.nodes) gltf.addNode(node);
  for (const skin of doc.skins) gltf.addSkin(skin);
  for (const animation of doc.animations) gltf.addAnimation(animation);
  gltf.addScene(doc.scene);
  return gltf;
}

test("the file the cases start from is valid, from the writer and from the test", async () => {
  for (const glb of [writer(valid()).toGlb(), assemble(valid())]) {
    const { numErrors, numWarnings, messages } = await validate(glb);
    const found = { numErrors, numWarnings };
    assert.deepEqual(found, { numErrors: 0, numWarnings: 0 }, JSON.stringify(messages, null, 2));
  }
});

/** What is broken, how, the validator's code for it, and the writer's message. */
const CASES: [what: string, spoil: (doc: Doc) => void, code: string, message: RegExp][] = [
  [
    "POSITION without bounds",
    (d) => delete d.accessors[POSITION]!.bounds,
    "MESH_PRIMITIVE_POSITION_ACCESSOR_WITHOUT_BOUNDS",
    /mesh 0 primitive 0 POSITION: accessor 0 \(written without bounds\)/,
  ],
  [
    "a morph target's POSITION without bounds",
    (d) => delete d.accessors[DELTAS]!.bounds,
    "MESH_PRIMITIVE_POSITION_ACCESSOR_WITHOUT_BOUNDS",
    /mesh 0 primitive 0 target 0 POSITION: accessor 5 \(written without bounds\)/,
  ],
  [
    "attributes of different counts",
    (d) => (d.accessors[COLOR]!.data = new Uint8Array(8)),
    "MESH_PRIMITIVE_UNEQUAL_ACCESSOR_COUNT",
    /primitive 0 COLOR_0: 2 elements \(every attribute needs one per vertex, 3\)/,
  ],
  [
    "a morph target of another count than its primitive",
    (d) => (d.accessors[DELTAS]!.data = new Float32Array(6)),
    "MESH_PRIMITIVE_MORPH_TARGET_INVALID_ATTRIBUTE_COUNT",
    /primitive 0 target 0 POSITION: 2 elements \(every attribute needs one per vertex, 3\)/,
  ],
  [
    "float indices",
    (d) => (d.accessors[INDICES]!.data = new Float32Array([0, 1, 2])),
    "MESH_PRIMITIVE_INDICES_ACCESSOR_INVALID_FORMAT",
    /primitive 0 indices: SCALAR of component type 5126 \(indices are SCALAR unsigned integers\)/,
  ],
  [
    "float JOINTS_0",
    (d) => {
      // In a mesh no skin uses: the validator itself fails on reading a skin's float joints.
      const JOINTS_0 = d.accessors.push({ data: new Float32Array(12), type: "VEC4" }) - 1;
      const attributes = { POSITION, JOINTS_0, WEIGHTS_0: WEIGHTS };
      d.meshes.push({ primitives: [{ attributes }] });
    },
    "MESH_PRIMITIVE_ATTRIBUTES_ACCESSOR_INVALID_FORMAT",
    /mesh 1 primitive 0 JOINTS_0: VEC4 of component type 5126 \(joints are VEC4 of unsigned bytes/,
  ],
  [
    "a node below itself",
    (d) => {
      d.nodes.push({ children: [4] }, { children: [3] });
    },
    "NODE_LOOP",
    /node 3: below itself \(the nodes' children form a loop\)/,
  ],
  [
    "a node with two parents",
    (d) => {
      d.nodes.push({ children: [2] });
    },
    "NODE_PARENT_OVERRIDE",
    /node 3 child: 2 \(already a child of node 1\)/,
  ],
  [
    "empty children",
    (d) => (d.nodes[2]!.children = []),
    "EMPTY_ENTITY",
    /node 2 children: empty list/,
  ],
  [
    "empty targets",
    (d) => {
      d.meshes.push({ primitives: [{ attributes: { POSITION }, targets: [] }] });
    },
    "EMPTY_ENTITY",
    /mesh 1 primitive 0 targets: empty list/,
  ],
  [
    "a morph target without attributes",
    (d) => {
      d.meshes.push({ primitives: [{ attributes: { POSITION }, targets: [{}] }] });
    },
    "EMPTY_ENTITY",
    /mesh 1 primitive 0 target 0 attributes: empty list/,
  ],
  [
    "empty attributes",
    (d) => {
      d.meshes.push({ primitives: [{ attributes: {} }] });
    },
    "EMPTY_ENTITY",
    /mesh 1 primitive 0 attributes: empty list/,
  ],
  [
    "empty mesh weights",
    (d) => {
      d.meshes.push({ primitives: [{ attributes: { POSITION } }], weights: [] });
    },
    "EMPTY_ENTITY",
    /mesh 1 weights: empty list/,
  ],
  [
    "empty node weights",
    (d) => {
      d.meshes.push({ primitives: [{ attributes: { POSITION } }] });
      d.nodes.push({ mesh: 1, weights: [] });
    },
    "EMPTY_ENTITY",
    /node 3 weights: empty list/,
  ],
  [
    "a keyframe time repeated",
    (d) => (d.accessors[TIMES]!.data = new Float32Array([0, 0.5, 0.5])),
    "ACCESSOR_ANIMATION_INPUT_NON_INCREASING",
    /animation 0 sampler 0 input keyframe 2: 0.5 after 0.5 \(keyframe times strictly increase\)/,
  ],
  [
    "a keyframe time before the previous one",
    (d) => (d.accessors[TIMES]!.data = new Float32Array([0, 1, 0.5])),
    "ACCESSOR_ANIMATION_INPUT_NON_INCREASING",
    /sampler 0 input keyframe 2: 0.5 after 1/,
  ],
  [
    "two channels with one target",
    (d) => {
      d.animations[0]!.channels.push({ sampler: 0, target: { node: 1, path: "translation" } });
    },
    "ANIMATION_DUPLICATE_TARGETS",
    /animation 0 channel 2 target: node 1 translation \(already the target of channel 0\)/,
  ],
  [
    "a joint twice in a skin",
    (d) => (d.skins[0]!.joints = [1, 2, 1]),
    "DUPLICATE_ELEMENTS",
    /skin 0 joint 2: node 1 \(already joint 0\)/,
  ],
  [
    "3-byte colors without a target",
    (d) => {
      d.accessors[COLOR] = { data: new Uint8Array(9), type: "VEC3", normalized: true };
    },
    "MESH_PRIMITIVE_ACCESSOR_UNALIGNED",
    /primitive 0 COLOR_0: 3-byte elements \(a vertex attribute needs a multiple of 4 bytes\)/,
  ],
  [
    "a scene root that is another node's child (#421)",
    (d) => d.scene.push(2),
    "SCENE_NON_ROOT_NODE",
    /scene 0 node: 2 \(not a root: a child of node 1\)/,
  ],
  [
    "a skin on a node whose mesh has no JOINTS_0 (#421)",
    (d) => {
      d.meshes.push({ primitives: [{ attributes: { POSITION } }] });
      d.scene.push(d.nodes.push({ mesh: 1, skin: 0 }) - 1);
    },
    "NODE_SKIN_WITH_NON_SKINNED_MESH",
    /node 3 skin: 0 \(mesh 1 has no JOINTS_0\)/,
  ],
  [
    "an index past the vertices (#421)",
    (d) => (d.accessors[INDICES]!.data = new Uint16Array([0, 3, 2])),
    "ACCESSOR_INDEX_OOB",
    /mesh 0 primitive 0 indices element 1: 3 \(the vertices are 3\)/,
  ],
  [
    "a JOINTS_0 value past the skin's joints (#421)",
    (d) => (d.accessors[JOINTS]!.data = new Uint8Array([0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0])),
    "ACCESSOR_JOINTS_INDEX_OOB",
    /node 0 skin: joint 2 in mesh 0 primitive 0 JOINTS_0, vertex 2 \(skin 0 has 2 joints\)/,
  ],
  [
    "POSITION of VEC2 (#421)",
    (d) => {
      const data = new Float32Array(6);
      d.accessors.push({ data, type: "VEC2", target: "ARRAY_BUFFER", bounds: true });
      d.meshes.push({ primitives: [{ attributes: { POSITION: 9 } }] });
    },
    "MESH_PRIMITIVE_ATTRIBUTES_ACCESSOR_INVALID_FORMAT",
    /mesh 1 primitive 0 POSITION: VEC2 of component type 5126 \(POSITION is VEC3 of FLOAT\)/,
  ],
  [
    "TEXCOORD_1 of integers that are not normalized (#421)",
    (d) => {
      d.accessors.push({ data: new Uint16Array(6), type: "VEC2", target: "ARRAY_BUFFER" });
      d.meshes.push({ primitives: [{ attributes: { POSITION, TEXCOORD_0: 9, TEXCOORD_1: 9 } }] });
    },
    "MESH_PRIMITIVE_ATTRIBUTES_ACCESSOR_INVALID_FORMAT",
    /primitive 0 TEXCOORD_0: VEC2 of component type 5123 \(TEXCOORD_0 is VEC2 of FLOAT or normal/,
  ],
  [
    "a morph target's TANGENT of VEC4 (#421)",
    (d) => {
      d.accessors.push({ data: new Float32Array(12), type: "VEC4", target: "ARRAY_BUFFER" });
      d.meshes[0]!.primitives[0]!.targets![0]!.TANGENT = 9;
    },
    "MESH_PRIMITIVE_ATTRIBUTES_ACCESSOR_INVALID_FORMAT",
    /primitive 0 target 0 TANGENT: VEC4 of component type 5126 \(TANGENT is VEC3 of FLOAT\)/,
  ],
  ...["COLOUR_0", "TEXCOORD", "TEXCOORD_01", "position"].map((key): (typeof CASES)[number] => [
    `the attribute ${key} (#421)`,
    (d) => {
      d.meshes.push({ primitives: [{ attributes: { POSITION, [key]: COLOR } }] });
    },
    "MESH_PRIMITIVE_INVALID_ATTRIBUTE",
    new RegExp(`mesh 1 primitive 0 ${key}: unknown semantic \\(.* starts with _\\)`),
  ]),
  [
    "a morph target's JOINTS_0 (#421)",
    (d) => (d.meshes[0]!.primitives[0]!.targets![0]!.JOINTS_0 = JOINTS),
    "MESH_PRIMITIVE_INVALID_ATTRIBUTE",
    /primitive 0 target 0 JOINTS_0: unknown semantic/,
  ],
  [
    "a vertex attribute with the target of indices (#421)",
    (d) => (d.accessors[COLOR]!.target = "ELEMENT_ARRAY_BUFFER"),
    "BUFFER_VIEW_TARGET_OVERRIDE",
    /primitive 0 COLOR_0: accessor 2 \(written with the target of indices, ELEMENT_ARRAY_BUFFER\)/,
  ],
  [
    "indices with the target of vertex attributes (#421)",
    (d) => {
      d.accessors[INDICES] = {
        data: new Uint32Array([0, 1, 2]),
        type: "SCALAR",
        target: "ARRAY_BUFFER",
      };
    },
    "BUFFER_VIEW_TARGET_OVERRIDE",
    /primitive 0 indices: accessor 1 \(written with the target of vertex attributes, ARRAY_BUFF/,
  ],
  [
    "inverse bind matrices that are not MAT4 (#421)",
    (d) => {
      d.accessors.push({ data: new Float32Array(8), type: "VEC4" });
      d.skins[0]!.inverseBindMatrices = 9;
    },
    "SKIN_IBM_INVALID_FORMAT",
    /skin 0 inverseBindMatrices: VEC4 of component type 5126 \(inverse bind matrices are MAT4 of/,
  ],
];

for (const [what, spoil, code, message] of CASES) {
  test(`${what}: invalid to the validator, refused by toGlb()`, async () => {
    const doc = valid();
    spoil(doc);
    const { messages } = await validate(assemble(doc));
    const codes = messages.filter((m) => m.severity <= 1).map((m) => m.code);
    assert.ok(codes.includes(code), `the validator found ${codes.join(", ") || "nothing"}`);

    const gltf = writer(doc);
    assert.throws(
      () => gltf.toGlb(),
      (error: unknown) => {
        assert.ok(error instanceof UnsupportedError);
        assert.match(error.message, message);
        return true;
      },
    );
  });
}

test("an accessor holds a copy of its data, also of a view into a larger buffer", async () => {
  const whole = new Float32Array([9, 0, 0, 0, 1, 0, 0, 0, 1, 0, 9]);
  const doc = valid();
  doc.accessors[POSITION]!.data = whole.subarray(1, 10);
  const gltf = writer(doc);
  whole.fill(7);
  assert.deepEqual(gltf.toGlb(), writer(valid()).toGlb());
});

test("every attribute format glTF allows is written, and custom attributes of any (#421)", async () => {
  const doc = valid();
  const add = (data: GltfComponentArray, type: GltfAccessor["type"], normalized = false) =>
    doc.accessors.push({ data, type, normalized, target: "ARRAY_BUFFER" }) - 1;
  const base: GltfMesh["primitives"][number] = {
    attributes: {
      POSITION,
      TEXCOORD_0: add(new Float32Array(6), "VEC2"),
      TEXCOORD_1: add(new Uint16Array(6), "VEC2", true),
      COLOR_0: add(new Float32Array(9), "VEC3"),
      COLOR_1: add(new Uint16Array(12), "VEC4", true),
      _TEMPERATURE: add(new Float32Array(3), "SCALAR"),
      _id_0: add(new Int16Array(6), "VEC2"),
    },
    targets: [
      {
        TEXCOORD_0: add(new Int16Array(6), "VEC2", true),
        COLOR_1: add(new Int8Array(12), "VEC4", true),
        _TEMPERATURE: add(new Float32Array(3), "SCALAR"),
      },
    ],
  };
  doc.meshes.push({ primitives: [base] });
  doc.scene.push(doc.nodes.push({ mesh: 1 }) - 1);
  const { messages } = await validate(writer(doc).toGlb());
  assert.deepEqual(
    messages.filter((m) => m.severity === 0),
    [],
  );
});

test("negative key times and rounded rotations are written, as toGlb()'s JSDoc says (#421)", async () => {
  const doc = valid();
  doc.accessors[TIMES]!.data = new Float32Array([-0.25, 0.5, 1]);
  doc.nodes[2]!.rotation = [0, 0, 0, 1 + 2 ** -23]; // a unit quaternion after float32 rounding
  const { messages } = await validate(writer(doc).toGlb());
  assert.deepEqual(
    new Set(messages.filter((m) => m.severity === 0).map((m) => m.code)),
    new Set(["ACCESSOR_ANIMATION_INPUT_NEGATIVE", "VALUE_NOT_IN_RANGE"]),
  );
});
