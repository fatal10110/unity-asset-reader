// Which curves sceneToGltf() takes from a clip: a legacy clip's compressed rotation
// curves (#484), and no binding it writes no channel for (#485). No fixture has either,
// so the clip `walk` of the 2019.4 legacy-animation bundle is patched in memory.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as gltfValidator from "gltf-validator";
import {
  CorruptError,
  load,
  UnsupportedError,
  type AnimationClip,
  type CompressedAnimationCurve,
  type Env,
  type GameObject,
  type GenericBinding,
  type ObjectReader,
} from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { clipCurves, sceneToGltf } from "../src/index.js";

const f32 = Math.fround;

/** The bundle, its GameObject `legacy` (with Body, Body/Arm and Skin below it) and `walk`. */
function legacyScene(): { env: Env; root: ObjectReader; walk: ObjectReader } {
  const env = load(loadFixture("editor/2019.4.41f2/legacy-animation/lz4/legacy-animation"));
  const named = (type: number, name: string) =>
    env.objects.find((o) => o.type === type && o.read<GameObject>().m_Name === name)!;
  return { env, root: named(1, "legacy"), walk: named(74, "walk") };
}

/** Make `clip.read()` return its data with `change` applied. */
function patch(clip: ObjectReader, change: (data: AnimationClip) => Partial<AnimationClip>): void {
  const data = clip.read<AnimationClip>();
  const patched = { ...data, ...change(data) };
  Object.defineProperty(clip, "read", { value: () => patched, configurable: true });
}

interface Channel {
  path: string;
  interpolation: string;
  input: number[];
  output: number[];
}

/** The .glb's mesh count and its first animation's channels by "<node name>.<path>". */
function parse(glb: Uint8Array): { meshes: number; channels: Record<string, Channel> } {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const length = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)));
  const floats = (index: number) => {
    const { bufferView, count, type } = json.accessors[index];
    const start = 28 + length + json.bufferViews[bufferView].byteOffset;
    const width = ({ SCALAR: 1, VEC3: 3, VEC4: 4 } as Record<string, number>)[type]!;
    return Array.from({ length: count * width }, (_, i) => view.getFloat32(start + i * 4, true));
  };
  const channels: Record<string, Channel> = {};
  for (const { sampler, target } of json.animations?.[0].channels ?? []) {
    const { input, output, interpolation } = json.animations[0].samplers[sampler];
    const id = `${json.nodes[target.node].name}.${target.path}`;
    assert.ok(!(id in channels), `one channel for ${id}`);
    channels[id] = { path: id, interpolation, input: floats(input), output: floats(output) };
  }
  return { meshes: json.meshes?.length ?? 0, channels };
}

const words = (list: number[]) => new Uint8Array(Uint32Array.from(list, (w) => w >>> 0).buffer);

// Four keys, each leaving out another component. The packed integers of the other three
// are in x, y, z, w order; the one after the left out component has 9 bits, the others 10.
const VALUES = words([
  3 | (300 << 3) | (400 << 12) | (600 << 22), // w left out: x in 9 bits, y, z
  0 | 4 | (200 << 3) | (700 << 12) | (450 << 22), // x left out and negative: y in 9 bits, z, w
  2 | (350 << 3) | (512 << 13) | (255 << 23), // z left out: x, y, w in 9 bits
  1 | 4 | (511 << 3) | (100 << 13) | (640 << 22), // y left out and negative: x, z in 9 bits, w
]);
// Seven bits each: 5, 45, 75 and 100 hundredths of a second after the key before.
const TIMES = words([5 | (45 << 7) | (75 << 14) | (100 << 21)]);

const compressed = (change: Partial<CompressedAnimationCurve> = {}): CompressedAnimationCurve => ({
  m_Path: "Body/Arm",
  m_Times: { m_NumItems: 4, m_Data: TIMES, m_BitSize: 7 },
  m_Values: { m_NumItems: 4, m_Data: VALUES },
  m_Slopes: { m_NumItems: 0, m_Range: 0, m_Start: 0, m_Data: new Uint8Array(0), m_BitSize: 0 },
  m_PreInfinity: 2,
  m_PostInfinity: 2,
  ...change,
});

// AssetStudio's formula by hand (AnimationClip.cs:324, PackedQuatVector.UnpackQuats):
// x / (0.5f * ((1 << bitSize) - 1)) - 1, and Sqrt(1 - the sum of the squares).
const ten = (x: number) => f32(f32(x / 511.5) - 1);
const nine = (x: number) => f32(f32(x / 255.5) - 1);
const fourth = (...c: number[]) => {
  const sum = c.reduce((s, v) => f32(s + f32(v * v)), 0);
  return f32(Math.sqrt(f32(1 - sum)));
};
const ROTATIONS = [
  [nine(300), ten(400), ten(600), fourth(nine(300), ten(400), ten(600))],
  [-fourth(nine(200), ten(700), ten(450)), nine(200), ten(700), ten(450)],
  [ten(350), ten(512), fourth(ten(350), ten(512), nine(255)), nine(255)],
  [ten(511), -fourth(ten(511), nine(100), ten(640)), nine(100), ten(640)],
];
/** ModelConverter.cs:827 mirrors them: y and z negated. */
const EXPECTED = ROTATIONS.flatMap(([x, y, z, w]) => [x!, -y!, -z!, w!]);
/** ModelConverter.cs:823: the running sum, times 0.01f. */
const EXPECTED_TIMES = [5, 50, 125, 225].map((t) => f32(t * f32(0.01)));

const zero = { x: 0, y: 0, z: 0 };
const positionCurve = {
  path: "Body",
  curve: {
    m_Curve: [
      { time: 0, value: zero, inSlope: zero, outSlope: zero },
      { time: 1, value: { x: 1, y: 2, z: 3 }, inSlope: zero, outSlope: zero },
    ],
  },
} as unknown as AnimationClip["m_PositionCurves"][number];

/** `walk` as a legacy clip: a position curve on Body, `curves` compressed, no muscle clip data. */
function makeLegacy(
  walk: ObjectReader,
  curves: CompressedAnimationCurve[],
  change: Partial<AnimationClip> = {},
): void {
  patch(walk, (data) => {
    const clip = data.m_MuscleClip.m_Clip.data;
    return {
      m_Legacy: true,
      m_PositionCurves: [positionCurve],
      m_CompressedRotationCurves: curves,
      m_MuscleClip: {
        ...data.m_MuscleClip,
        m_Clip: {
          data: {
            ...clip,
            m_StreamedClip: { ...clip.m_StreamedClip, data: [], curveCount: 0 },
            m_DenseClip: { ...clip.m_DenseClip, m_FrameCount: 0, m_CurveCount: 0 },
            m_ConstantClip: { data: [] },
          },
        },
      } as unknown as AnimationClip["m_MuscleClip"],
      m_ClipBindingConstant: { genericBindings: [], pptrCurveMapping: [] },
      ...change,
    };
  });
}

test("a legacy clip's compressed rotation curve is a rotation channel (#484)", async () => {
  const { env, root, walk } = legacyScene();
  makeLegacy(walk, [compressed()]);
  const glb = sceneToGltf(env, root, { clips: [walk] });
  const { channels } = parse(glb);
  assert.deepEqual(Object.keys(channels).sort(), ["Arm.rotation", "Body.translation"]);
  const arm = channels["Arm.rotation"]!;
  assert.equal(arm.interpolation, "LINEAR");
  assert.deepEqual(arm.input, EXPECTED_TIMES);
  assert.deepEqual(arm.output, EXPECTED);
  const report = await gltfValidator.validateBytes(glb);
  assert.equal(report.issues.numErrors, 0, JSON.stringify(report.issues.messages));
});

test("a legacy clip is not moved to a start time below 0: no Animator plays it (#412)", () => {
  const { env, root, walk } = legacyScene();
  makeLegacy(walk, [compressed()]);
  patch(walk, (data) => ({ m_MuscleClip: { ...data.m_MuscleClip, m_StartTime: -0.5 } }));
  const { channels } = parse(sceneToGltf(env, root, { clips: [walk] }));
  assert.deepEqual(channels["Arm.rotation"]!.input, EXPECTED_TIMES);
  assert.deepEqual(channels["Body.translation"]!.input, [0, 1]);
});

test("clipCurves() leaves the compressed rotation curves out, as the .anim export does", () => {
  const { env, walk } = legacyScene();
  makeLegacy(walk, [compressed()]);
  const curves = clipCurves(env, walk);
  assert.deepEqual(curves.rotation, []);
  assert.deepEqual(
    curves.position.map((c) => c.path),
    ["Body"],
  );
});

test("only a legacy clip's compressed rotation curves are read, as in ModelConverter", () => {
  const { env, root, walk } = legacyScene();
  makeLegacy(walk, [compressed()], { m_Legacy: false });
  const { channels } = parse(sceneToGltf(env, root, { clips: [walk] }));
  assert.deepEqual(Object.keys(channels), ["Body.translation"]);
});

test("a path has one rotation channel: the plain curve, then the first compressed one", () => {
  const q = { x: 0, y: 0, z: 0, w: 1 };
  const none = { x: 0, y: 0, z: 0, w: 0 };
  const plain = {
    path: "Body/Arm",
    curve: { m_Curve: [{ time: 0, value: q, inSlope: none, outSlope: none }] },
  } as unknown as AnimationClip["m_RotationCurves"][number];
  const euler = { ...positionCurve, path: "Body" } as AnimationClip["m_EulerCurves"][number];
  const { env, root, walk } = legacyScene();
  makeLegacy(
    walk,
    [
      compressed(),
      compressed({ m_Path: "Body" }),
      compressed({ m_Path: "Body", m_Times: { m_NumItems: 1, m_Data: TIMES, m_BitSize: 7 } }),
    ],
    { m_RotationCurves: [plain], m_EulerCurves: [euler] },
  );
  const { channels } = parse(sceneToGltf(env, root, { clips: [walk] }));
  assert.deepEqual(channels["Arm.rotation"]!.output, [0, -0, -0, 1]);
  assert.deepEqual(channels["Body.rotation"]!.output, EXPECTED);
});

test("keys at the same time are one sample, the last of them", async () => {
  const { env, root, walk } = legacyScene();
  // 0 bits per time: every key is at 0.
  const m_Times = { m_NumItems: 4, m_Data: new Uint8Array(0), m_BitSize: 0 };
  makeLegacy(walk, [compressed({ m_Times })]);
  const glb = sceneToGltf(env, root, { clips: [walk] });
  const arm = parse(glb).channels["Arm.rotation"]!;
  assert.deepEqual([arm.input, arm.output], [[0], EXPECTED.slice(12)]);
  const report = await gltfValidator.validateBytes(glb);
  assert.equal(report.issues.numErrors, 0, JSON.stringify(report.issues.messages));
});

test("a damaged compressed rotation curve is a CorruptError", () => {
  const cases: [string, Partial<CompressedAnimationCurve>, RegExp][] = [
    ["few quaternions", { m_Values: { m_NumItems: 3, m_Data: VALUES } }, /3 quaternions but 4/],
    [
      "short m_Values",
      { m_Values: { m_NumItems: 4, m_Data: VALUES.subarray(0, 15) } },
      /m_Values\.m_Data has 15 bytes but its items need 16/,
    ],
    [
      "short m_Times",
      { m_Times: { m_NumItems: 4, m_Data: TIMES.subarray(0, 3), m_BitSize: 7 } },
      /m_Times\.m_Data has 3 bytes but its items need 4/,
    ],
    [
      "2^32 - 1 times of 0 bits",
      {
        m_Times: { m_NumItems: 0xffffffff, m_Data: TIMES, m_BitSize: 0 },
        m_Values: { m_NumItems: 0xffffffff, m_Data: VALUES },
      },
      /m_Values\.m_Data has 16 bytes/,
    ],
    [
      "times past an Int32",
      { m_Times: { m_NumItems: 2, m_Data: words([0xffffffff, 0xffffffff]), m_BitSize: 31 } },
      /the time of key 1 is out of range/,
    ],
    [
      "components longer than a unit quaternion's",
      { m_Values: { m_NumItems: 4, m_Data: words([0xfffffffb, 0, 0, 0]) } },
      /key 0 is not a unit quaternion/,
    ],
  ];
  for (const [what, change, message] of cases) {
    const { env, root, walk } = legacyScene();
    makeLegacy(walk, [compressed(change)]);
    assert.throws(
      () => sceneToGltf(env, root, { clips: [walk] }),
      (e) => {
        assert.ok(e instanceof CorruptError, what);
        assert.match(e.message, message);
        return true;
      },
    );
  }
});

/** Change the one binding of `clip` that `find` picks. */
function patchBinding(
  clip: ObjectReader,
  find: (b: GenericBinding) => boolean,
  change: Partial<GenericBinding>,
): void {
  patch(clip, ({ m_ClipBindingConstant: bindings }) => {
    assert.equal(bindings.genericBindings.filter(find).length, 1);
    return {
      m_ClipBindingConstant: {
        ...bindings,
        genericBindings: bindings.genericBindings.map((b) => (find(b) ? { ...b, ...change } : b)),
      },
    };
  });
}

const isActive = (b: GenericBinding) => b.typeID === 1;

test("a binding glTF has no channel for does not stop the scene (#485)", () => {
  const plain = legacyScene();
  const expected = parse(sceneToGltf(plain.env, plain.root, { clips: [plain.walk] }));
  assert.equal(expected.meshes, 1);
  assert.deepEqual(Object.keys(expected.channels).sort(), [
    "Arm.rotation",
    "Body.translation",
    "Skin.weights",
  ]);

  const cases: [string, Partial<GenericBinding>, typeof UnsupportedError | typeof CorruptError][] =
    [
      ["an unknown customType", { customType: 45 }, UnsupportedError],
      [
        "an unknown Light property",
        { typeID: 108, customType: 25, attribute: 1 },
        UnsupportedError,
      ],
      [
        "an unknown muscle without a humanoid Avatar",
        { customType: 8, attribute: 999 },
        UnsupportedError,
      ],
      [
        "an object reference out of range",
        { typeID: 212, customType: 23, attribute: 0, isPPtrCurve: 1 },
        CorruptError,
      ],
    ];
  for (const [what, change, error] of cases) {
    const { env, root, walk } = legacyScene();
    patchBinding(walk, isActive, change);
    assert.deepEqual(parse(sceneToGltf(env, root, { clips: [walk] })), expected, what);
    assert.throws(() => clipCurves(env, walk), error, what);
  }
});

test("an unknown Transform channel is stepped over, as ReadCurveData does", () => {
  const plain = legacyScene();
  const expected = parse(sceneToGltf(plain.env, plain.root, { clips: [plain.walk] }));
  const { env, root, walk } = legacyScene();
  patchBinding(walk, isActive, { typeID: 4, attribute: 5 });
  assert.deepEqual(parse(sceneToGltf(env, root, { clips: [walk] })), expected);
  assert.throws(() => clipCurves(env, walk), CorruptError);
});

test("a muscle binding no human bone is posed by does not stop a humanoid scene", () => {
  const humanoidScene = () => {
    const env = load(loadFixture("editor/2019.4.41f2/scene/lz4/scene"));
    const named = (type: number, name: string) =>
      env.objects.find((o) => o.type === type && o.read<GameObject>().m_Name === name)!;
    return { env, root: named(1, "humanoid"), muscle: named(74, "muscle") };
  };
  const write = (attribute: number) => {
    const { env, root, muscle } = humanoidScene();
    patchBinding(muscle, (b) => b.attribute === 42, { attribute });
    return parse(sceneToGltf(env, root, { clips: [muscle] }));
  };
  // 137 is SpineTDOF.x: a name AssetStudio knows, and no muscle either.
  const expected = write(137);
  const plain = humanoidScene();
  const all = parse(sceneToGltf(plain.env, plain.root, { clips: [plain.muscle] }));
  assert.deepEqual(Object.keys(expected.channels), Object.keys(all.channels));
  // Muscle 42 is written: without its curve the pose differs.
  assert.notDeepEqual(expected, all);
  // The first value past the last muscle, and others.
  for (const attribute of [200, 201, 999]) {
    assert.deepEqual(write(attribute), expected, `attribute ${attribute}`);
    const { env, muscle } = humanoidScene();
    patchBinding(muscle, (b) => b.attribute === 42, { attribute });
    assert.throws(() => clipCurves(env, muscle), UnsupportedError);
  }
});

test("an unknown binding before a dense or a constant curve is stepped over (#485)", () => {
  // An unknown property's curve (1 float), then Body's position (3 floats). A missing
  // skip throws for the property, a wrong step starts inside the position.
  const frame = (t: number) => [100 + t, 1 + t, 2 + t, 3 + t];
  const none = { m_FrameCount: 0, m_CurveCount: 0, m_SampleArray: [] };
  const cases = {
    dense: [
      { m_FrameCount: 2, m_CurveCount: 4, m_SampleArray: [...frame(0), ...frame(10)] },
      { data: [] },
      [-1, 2, 3, -11, 12, 13],
    ],
    // A constant has a key at 0 and one at the clip's end, here the dense clip's: 2 frames.
    constant: [{ ...none, m_FrameCount: 2 }, { data: frame(0) }, [-1, 2, 3, -1, 2, 3]],
  } as const;
  for (const [what, [dense, constant, expected]] of Object.entries(cases)) {
    const { env, root, walk } = legacyScene();
    patch(walk, (data) => {
      const clip = data.m_MuscleClip.m_Clip.data;
      const bindings = data.m_ClipBindingConstant.genericBindings;
      const position = bindings.find((b) => b.typeID === 4 && b.attribute === 1)!;
      return {
        m_MuscleClip: {
          ...data.m_MuscleClip,
          m_Clip: {
            data: {
              ...clip,
              m_StreamedClip: { ...clip.m_StreamedClip, data: [], curveCount: 0 },
              m_DenseClip: { ...clip.m_DenseClip, ...dense, m_SampleRate: 2 },
              m_ConstantClip: constant,
            },
          },
        } as unknown as AnimationClip["m_MuscleClip"],
        m_ClipBindingConstant: {
          genericBindings: [{ ...bindings.find(isActive)!, customType: 45 }, position],
          pptrCurveMapping: [],
        },
      };
    });
    const { channels } = parse(sceneToGltf(env, root, { clips: [walk] }));
    assert.deepEqual(Object.keys(channels), ["Body.translation"], what);
    const { input, output, interpolation } = channels["Body.translation"]!;
    assert.equal(interpolation, "CUBICSPLINE", what);
    assert.deepEqual(input, [0, what === "dense" ? 0.5 : 1], what);
    // Each key is its in tangent, its value (x mirrored) and its out tangent.
    assert.equal(output.length, 18, what);
    assert.deepEqual([...output.slice(3, 6), ...output.slice(12, 15)], expected, what);
    assert.throws(() => clipCurves(env, walk), UnsupportedError, what);
  }
});
