// Long clips and many clips stay cheap (#380): decoding, glTF sampling and object
// reads grow with the data, not with its square. Each old loop, put back alone,
// takes over 10 s at these sizes; one pass takes a second or two.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CorruptError,
  load,
  type AnimationClip,
  type GenericBinding,
  type ObjectReader,
} from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { convertMuscleClip, type Curves } from "../src/converter.js";
import { evaluator, sampleCurves, type ScalarKey } from "../src/cubic.js";
import { sceneToGltf } from "../src/index.js";
import { CLASS } from "../src/tos.js";

const nullPtr = { m_FileID: 0, m_PathID: 0n };

/** `run()`'s result, which must come within `limit` ms (a synchronous loop outlasts a runner's timeout). */
function within<T>(limit: number, run: () => T): T {
  const start = performance.now();
  const result = run();
  const elapsed = performance.now() - start;
  assert.ok(elapsed < limit, `took ${Math.round(elapsed)} ms, over ${limit}`);
  return result;
}

const scalar = (time: number, value: number, inSlope = 0, outSlope = 0): ScalarKey => ({
  time,
  value,
  inSlope,
  outSlope,
});

test("sampling a 100,000-key channel is one pass over its keys", () => {
  const keys = Array.from({ length: 100_000 }, (_, i) => scalar(i, i % 7, 1, 1));
  const { samples } = within(5000, () => sampleCurves([keys, keys, keys, keys]));
  assert.equal(samples.length, keys.length);
  assert.deepEqual(samples[99_999]!.value, Array(4).fill(99_999 % 7));
  assert.ok(samples.every((s) => s.keyed));
});

test("evaluator follows ascending times across, on and outside the keys", () => {
  // Two keys at time 2: the last one holds from there, as before.
  const keys = [scalar(1, 10, 0, 4), scalar(2, 14, 4, 0), scalar(2, 20), scalar(4, 30)];
  const at = evaluator(keys);
  const times = [0, 1, 1.5, 1.5, 2, 3, 4, 9];
  assert.deepEqual(times.map(at), [10, 10, 12, 12, 20, 25, 30, 30]);
  // One jump over every key finds the same segment.
  assert.deepEqual(
    times.map((t) => evaluator(keys)(t)),
    [10, 10, 12, 12, 20, 25, 30, 30],
  );
});

type Key = [index: number, c0: number, c1: number, outSlope: number, value: number];

/** The `m_StreamedClip.data` words of the frames, with the closing frame at +infinity. */
function streamWords(frames: [time: number, keys: Key[]][]): number[] {
  const all: typeof frames = [...frames, [Infinity, []]];
  const size = all.reduce((sum, [, keys]) => sum + 8 + keys.length * 20, 0);
  const view = new DataView(new ArrayBuffer(size));
  let pos = 0;
  for (const [time, keys] of all) {
    view.setFloat32(pos, time, true);
    view.setInt32(pos + 4, keys.length, true);
    pos += 8;
    for (const [index, ...coeff] of keys) {
      view.setInt32(pos, index, true);
      coeff.forEach((c, i) => view.setFloat32(pos + 4 + i * 4, c, true));
      pos += 20;
    }
  }
  return Array.from({ length: size / 4 }, (_, i) => view.getUint32(i * 4, true));
}

/** Convert a clip of streamed curves, each Transform binding at the path hash of its place. */
function convertStream(attributes: number[], frames: [number, Key[]][]): Curves {
  const genericBindings = attributes.map(
    (attribute, path): GenericBinding => ({
      path,
      attribute,
      script: nullPtr,
      typeID: CLASS.Transform,
      customType: 0,
      isPPtrCurve: 0,
    }),
  );
  const clip = {
    m_Name: "synthetic",
    m_MuscleClip: {
      m_Clip: {
        data: {
          m_StreamedClip: { data: streamWords(frames), curveCount: 0 },
          m_DenseClip: { m_FrameCount: 0, m_CurveCount: 0, m_SampleRate: 30, m_SampleArray: [] },
          m_ConstantClip: { data: [] },
        },
      },
    },
    m_ClipBindingConstant: { genericBindings, pptrCurveMapping: [] },
  } as unknown as AnimationClip;
  return convertMuscleClip(clip, new Map(), () => assert.fail("no custom binding"));
}

const POSITION = 1;
const ROTATION = 2;

test("a streamed clip of 24,000 bones and 8 frames decodes in linear time", () => {
  // Many bones, few frames: the binding and the earlier key searches cost bones² x frames.
  const bones = Array<number>(24_000).fill(ROTATION);
  const frames = Array.from({ length: 8 }, (_, f): [number, Key[]] => [
    f / 30,
    Array.from({ length: bones.length * 4 }, (_, i): Key => [i, 1, 0, 0, i + f]),
  ]);
  const { rotation } = within(5000, () => convertStream(bones, frames));
  assert.equal(rotation.length, bones.length);
  // The first frame only gives slopes.
  assert.ok(rotation.every((c) => c.keyframes.length === frames.length - 1));
  assert.deepEqual(rotation[23_999]!.keyframes[6]!.value, {
    x: 96_003,
    y: 96_004,
    z: 96_005,
    w: 96_006,
  });
});

test("an in slope comes from the curve's latest earlier key, however far back", () => {
  // With coefficients (1, 0, m, v) the slope into v2 after dx is (3 (v2 - v) - 2 m dx) / dx.
  const xyz = (first: number, slope: number, value: number): Key[] =>
    [0, 1, 2].map((i) => [first + i, 1, 0, slope, value]);
  const { position } = convertStream(
    [POSITION, POSITION],
    [
      [0, [...xyz(0, 0, 0), ...xyz(3, 0, 0)]],
      [1, [...xyz(0, 1, 2), ...xyz(3, 0, 1)]],
      [2, xyz(3, 0, 5)],
      [3, [...xyz(0, 0, 6), ...xyz(3, 0, 6)]],
    ],
  );
  const slopes = position.map((c) => c.keyframes.map((k) => [k.time, k.inSlope.x, k.inSlope.z]));
  assert.deepEqual(slopes, [
    [
      [1, 6, 6],
      [3, 4, 4],
    ],
    [
      [1, 3, 3],
      [2, 12, 12],
      [3, 3, 3],
    ],
  ]);
});

test("where a frame repeats a curve index, its first key is the earlier one, as upstream", () => {
  // GetPreviousFrame returns the first match, and the components are counted on from it.
  const { position } = convertStream(
    [POSITION],
    [
      [
        0,
        [
          [0, 1, 0, 0, 1],
          [0, 1, 0, 0, 2],
          [1, 1, 0, 0, 3],
          [2, 1, 0, 0, 4],
        ],
      ],
      [
        1,
        [
          [0, 1, 0, 0, 10],
          [1, 1, 0, 0, 10],
          [2, 1, 0, 0, 10],
        ],
      ],
    ],
  );
  assert.deepEqual(position[0]!.keyframes[0]!.inSlope, { x: 27, y: 24, z: 21 });
});

test("a streamed curve without an earlier key or a binding is still a CorruptError", () => {
  const xyz = (first: number): Key[] => [0, 1, 2].map((i) => [first + i, 1, 0, 0, 1]);
  const corrupt = (message: RegExp) => (e: unknown) =>
    e instanceof CorruptError && message.test(e.message);
  // Keyed in its own frame and a later one only: neither is an earlier key.
  assert.throws(
    () =>
      convertStream(
        [POSITION, POSITION],
        [
          [0, xyz(0)],
          [1, xyz(3)],
          [2, xyz(3)],
        ],
      ),
    corrupt(/no curve with index 3 in any of previous frames/),
  );
  assert.throws(
    () =>
      convertStream(
        [POSITION],
        [
          [0, xyz(3)],
          [1, xyz(3)],
        ],
      ),
    corrupt(/no binding for curve 3: the bindings hold 3 curves/),
  );
});

test("sceneToGltf reads each object once, however many clips it writes", () => {
  const env = load(loadFixture("editor/2019.4.41f2/scene/lz4/scene"));
  const reads = new Map<ObjectReader, number>();
  for (const obj of env.objects) {
    const read = obj.read.bind(obj);
    const value = () => {
      reads.set(obj, (reads.get(obj) ?? 0) + 1);
      return read();
    };
    Object.defineProperty(obj, "read", { value });
  }
  const clips = env.objects.filter((o) => o.type === CLASS.AnimationClip);
  assert.ok(clips.length > 1);
  const animator = env.objects.find((o) => o.type === CLASS.Animator)!;
  sceneToGltf(env, animator, { clips });
  assert.ok(clips.every((clip) => reads.has(clip)));
  assert.deepEqual(
    [...reads].filter(([, n]) => n > 1).map(([o, n]) => [o.type, o.pathId, n]),
    [],
  );
});
