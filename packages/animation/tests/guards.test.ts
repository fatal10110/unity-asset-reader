// Damaged hierarchies and curve data (#378): each ends quickly in a typed error,
// never in a hang, a RangeError or curves with missing components.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CorruptError,
  load,
  UnsupportedError,
  type AnimationClip,
  type Env,
  type GameObject,
  type GenericBinding,
  type ObjectReader,
  type PPtr,
  type Transform,
} from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { convertMuscleClip } from "../src/converter.js";
import { clipCurves, sceneToGltf } from "../src/index.js";
import { buildTOS, CLASS, Scene } from "../src/tos.js";

const SCENE = "editor/2019.4.41f2/scene/lz4/scene";
const HUMANOID = "editor/2019.4.41f2/humanoid/lz4/humanoid";
const nullPtr = { m_FileID: 0, m_PathID: 0n };
const ptr = (obj: ObjectReader): PPtr => ({ m_FileID: 0, m_PathID: obj.pathId });

/** Make `obj.read()` return its data with `change` applied (fresh env per test). */
function patch<T>(obj: ObjectReader, change: (data: T) => Partial<T>): void {
  const data = obj.read<T>();
  const patched = { ...data, ...change(data) };
  Object.defineProperty(obj, "read", { value: () => patched, configurable: true });
}

const gameObject = (env: Env, name: string): ObjectReader =>
  env.objects.find((o) => o.type === CLASS.GameObject && o.read<GameObject>().m_Name === name)!;
/** The Transform at `path` below the GameObject `scene` (another rig has the same bone names). */
function transformAt(env: Env, path: string): ObjectReader {
  const scene = new Scene(env);
  let at = scene.component(gameObject(env, "scene"), CLASS.Transform)!;
  for (const name of path.split("/").filter(Boolean)) {
    at = scene
      .read<Transform>(at)
      .m_Children.map((child) => scene.tryGet(child, at, CLASS.Transform)!)
      .find((child) => {
        const go = scene.tryGet(
          scene.read<Transform>(child).m_GameObject,
          child,
          CLASS.GameObject,
        )!;
        return scene.read<GameObject>(go).m_Name === name;
      })!;
  }
  return at;
}
const clipNamed = (env: Env, name: string): ObjectReader =>
  [...env.assets("AnimationClip")].find((a) => a.name === name)!.reader;

test("an m_Children cycle is a CorruptError from sceneToGltf, clipCurves and buildTOS", () => {
  const env = load(loadFixture(SCENE));
  const hips = transformAt(env, "Armature/Hips");
  patch<Transform>(transformAt(env, "Armature/Hips/Spine/Chest"), () => ({
    m_Children: [ptr(hips)],
  }));
  const root = gameObject(env, "scene");
  const cycle = (e: unknown) =>
    e instanceof CorruptError && e.message.includes(`its child ${hips.pathId} is in the hierarchy`);
  assert.throws(() => sceneToGltf(env, root), cycle);
  assert.throws(() => buildTOS(new Scene(env), root), cycle);
  // Bindings no Avatar names, so that the search for the clip's paths walks the hierarchy.
  const move = clipNamed(env, "move");
  patch<AnimationClip>(move, ({ m_ClipBindingConstant: b }) => ({
    m_ClipBindingConstant: {
      ...b,
      genericBindings: [...b.genericBindings, ...[1, 2].map((path) => binding(114, 0, 0, 0, path))],
    },
  }));
  assert.throws(() => clipCurves(env, move), cycle);
});

test("a child listed twice is a CorruptError: each listing would repeat its subtree", () => {
  const env = load(loadFixture(SCENE));
  patch<Transform>(transformAt(env, "Armature/Hips"), ({ m_Children }) => ({
    m_Children: [...m_Children, ...m_Children],
  }));
  assert.throws(() => sceneToGltf(env, gameObject(env, "scene")), CorruptError);
});

test("an m_Father cycle is a CorruptError from sceneToGltf", () => {
  const env = load(loadFixture(SCENE));
  const root = transformAt(env, "");
  const chest = transformAt(env, "Armature/Hips/Spine/Chest");
  patch<Transform>(root, () => ({ m_Father: ptr(chest) }));
  assert.throws(
    () => sceneToGltf(env, gameObject(env, "scene")),
    (e: unknown) => e instanceof CorruptError && /m_Father .*cycle/.test(e.message),
  );
  // Its own father.
  patch<Transform>(root, () => ({ m_Father: ptr(root) }));
  assert.throws(() => sceneToGltf(env, gameObject(env, "scene")), CorruptError);
});

/** A chain of `levels` Transforms below a root, as `buildTOS` reads it. */
function chain(levels: number): { scene: Scene; root: ObjectReader } {
  const objects: ObjectReader[] = [];
  const data = new Map<bigint, unknown>();
  for (let i = 0; i <= levels; i++) {
    const [go, transform] = [BigInt(2 * i + 1), BigInt(2 * i + 2)];
    const at = (m_PathID: bigint) => ({ m_FileID: 0, m_PathID });
    data.set(go, { m_Name: `n${i}`, m_Component: [{ component: at(transform) }] });
    data.set(transform, {
      m_GameObject: at(go),
      m_Children: i < levels ? [at(transform + 2n)] : [],
    });
    for (const [pathId, type] of [
      [go, 1],
      [transform, 4],
    ] as const) {
      objects.push({
        pathId,
        type,
        fileName: "chain",
        read: () => data.get(pathId),
      } as ObjectReader);
    }
  }
  const resolve = ({ m_PathID }: PPtr) => ({
    status: "found",
    object: objects[Number(m_PathID) - 1]!,
  });
  return { scene: new Scene({ objects, resolve } as unknown as Env), root: objects[0]! };
}

test("a hierarchy may be 1024 levels deep, one more is a CorruptError", () => {
  const deepest = chain(1024);
  assert.equal(buildTOS(deepest.scene, deepest.root).size, 1025);
  const over = chain(1025);
  assert.throws(
    () => buildTOS(over.scene, over.root),
    (e: unknown) => e instanceof CorruptError && /over 1024 levels/.test(e.message),
  );
});

test("a key at a time that is not finite is a CorruptError, in every curve list", () => {
  const key = <T>(time: number, value: T) => ({ time, value, inSlope: value, outSlope: value });
  const v3 = { x: 0, y: 0, z: 0 };
  const curve = <T>(time: number, value: T) => ({
    path: "p",
    curve: { m_Curve: [key(0, value), key(time, value)] },
  });
  const lists = (time: number) => ({
    m_RotationCurves: [curve(time, { ...v3, w: 1 })],
    m_EulerCurves: [curve(time, v3)],
    m_PositionCurves: [curve(time, v3)],
    m_ScaleCurves: [curve(time, v3)],
    m_FloatCurves: [{ ...curve(time, 1), attribute: "a", classID: 95 }],
    m_PPtrCurves: [{ path: "p", attribute: "a", classID: 1, curve: [{ time, value: nullPtr }] }],
  });
  for (const name of Object.keys(lists(0)) as (keyof ReturnType<typeof lists>)[]) {
    for (const time of [Infinity, -Infinity, NaN]) {
      const env = load(loadFixture(SCENE));
      const clip = clipNamed(env, "move");
      patch<AnimationClip>(clip, () => ({ [name]: lists(time)[name] }) as Partial<AnimationClip>);
      const refused = (e: unknown) =>
        e instanceof CorruptError && e.message.includes(`at "p" has time ${time}`);
      assert.throws(() => clipCurves(env, clip), refused, `${name} ${time}`);
      assert.throws(() => sceneToGltf(env, gameObject(env, "scene"), { clips: [clip] }), refused);
    }
  }
});

test("a humanoid clip over 65536 samples is unsupported", () => {
  for (const m_SampleRate of [1e9, Infinity]) {
    const env = load(loadFixture(HUMANOID));
    const animator = env.objects.find((o) => o.type === CLASS.Animator)!;
    const clip = clipNamed(env, "pose");
    patch<AnimationClip>(clip, () => ({ m_SampleRate }));
    assert.throws(
      () => sceneToGltf(env, animator, { clips: [clip] }),
      (e: unknown) => e instanceof UnsupportedError && /"pose": at most 65536/.test(e.message),
    );
  }
});

const binding = (typeID: number, attribute: number, customType = 0, isPPtrCurve = 0, path = 0) =>
  ({ path, attribute, script: nullPtr, typeID, customType, isPPtrCurve }) as GenericBinding;
const [POSITION, ROTATION] = [1, 2];

/** Convert a clip of dense and constant curves only. */
function convert(
  genericBindings: GenericBinding[],
  dense: { frames: number; curves: number; samples: ArrayLike<number>; rate?: number },
  constants: number[] = [],
  written?: (binding: GenericBinding) => boolean,
) {
  const clip = {
    m_Name: "synthetic",
    m_MuscleClip: {
      m_Clip: {
        data: {
          m_StreamedClip: { data: [], curveCount: 0 },
          m_DenseClip: {
            m_FrameCount: dense.frames,
            m_CurveCount: dense.curves,
            m_SampleRate: dense.rate ?? 2,
            m_BeginTime: 0,
            m_SampleArray: dense.samples,
          },
          m_ConstantClip: { data: constants },
        },
      },
    },
    m_ClipBindingConstant: { genericBindings, pptrCurveMapping: [nullPtr] },
  } as unknown as AnimationClip;
  return convertMuscleClip(clip, new Map([[0, ""]]), () => "m_Sprite", written);
}
const none = { frames: 0, curves: 0, samples: [] };
const corrupt = (message: RegExp) => (e: unknown) =>
  e instanceof CorruptError && message.test(e.message) && e.message.includes('"synthetic"');

test("truncated constants under a transform binding are a CorruptError", () => {
  const whole = convert([binding(4, ROTATION)], none, [0.5, 0.5, 0.5, 0.5]);
  assert.deepEqual(whole.rotation[0]!.keyframes[0]!.value, { x: 0.5, y: 0.5, z: 0.5, w: 0.5 });
  assert.throws(() => convert([binding(4, ROTATION)], none, [0.5, 0.5]), corrupt(/ConstantClip/));
  assert.throws(() => convert([binding(4, POSITION)], none, [1, 2]), corrupt(/ConstantClip/));
});

test("truncated dense samples are a CorruptError, under a transform or a float binding", () => {
  const samples = [1, 2, 3, 4, 5, 6];
  const whole = convert([binding(4, POSITION)], { frames: 2, curves: 3, samples });
  assert.deepEqual(
    whole.position[0]!.keyframes.map((k) => k.value),
    [
      { x: 1, y: 2, z: 3 },
      { x: 4, y: 5, z: 6 },
    ],
  );
  for (const bindings of [[binding(4, POSITION)], [1, 2, 3].map((a) => binding(114, a))]) {
    for (const length of [0, 3, 5]) {
      assert.throws(
        () => convert(bindings, { frames: 2, curves: 3, samples: samples.slice(0, length) }),
        corrupt(/samples but expected 6/),
      );
    }
  }
  assert.throws(() => convert([], { frames: -1, curves: 3, samples }), corrupt(/expected -3/));
});

test("a huge m_FrameCount without dense curves is valid and ends quickly", () => {
  const start = performance.now();
  const curves = convert([binding(114, 1)], { frames: 2 ** 31 - 1, curves: 0, samples: [] }, [5]);
  const elapsed = performance.now() - start;
  // The frame count still dates the last constant key: 2^31 frames in a float32, at 2 per second.
  assert.deepEqual(
    curves.float[0]!.keyframes.map((k) => [k.time, k.value]),
    [
      [0, 5],
      [2 ** 30, 5],
    ],
  );
  // A runner's own timeout cannot stop a synchronous loop; one pass per frame takes over 5 s.
  assert.ok(elapsed < 2000, `took ${Math.round(elapsed)} ms`);
});

test("a frame count past 2^24 is a float32 before it is divided by the rate, as upstream's int", () => {
  // AnimationClipConverter.cs:56, `m_FrameCount / m_SampleRate`: C# converts the int to a float
  // first. 16777221 is no float32 (16777220 is), and one division in doubles rounds elsewhere.
  const frames = 16777221;
  const curves = convert([binding(114, 1)], { frames, curves: 0, samples: [], rate: 24 }, [5]);
  const last = curves.float[0]!.keyframes[1]!.time;
  assert.equal(last, Math.fround(16777220 / 24));
  assert.equal(last, 699050.8125);
  assert.notEqual(last, Math.fround(frames / 24));
});

test("a dense key past 2^24 frames is at its float32 frame number over the rate", () => {
  // AnimationClipConverter.cs:158, `frameIndex / m_SampleRate`, for frame 16777221, the last one.
  const frames = 16777222;
  const samples = new Float32Array(frames);
  samples[frames - 1] = 7;
  let seen = 0;
  const lastOnly = () => ++seen === frames;
  const curves = convert([binding(114, 1)], { frames, curves: 1, samples, rate: 24 }, [], lastOnly);
  assert.deepEqual(
    curves.float[0]!.keyframes.map((k) => [k.time, k.value]),
    [[699050.8125, 7]],
  );
});

test("a transform binding wider than the dense frame is a CorruptError, not the next frame's floats", () => {
  assert.throws(
    () => convert([binding(4, ROTATION)], { frames: 2, curves: 3, samples: [1, 2, 3, 4, 5, 6] }),
    corrupt(/a dense frame ends inside a transform binding/),
  );
});

test("bad bindings are a CorruptError", () => {
  assert.throws(() => convert([], none, [1]), corrupt(/no binding for curve 0/));
  assert.throws(() => convert([binding(4, 9)], none, [1, 2, 3]), corrupt(/unknown channel 9/));
  assert.throws(
    () => convert([binding(212, 0, 23, 1)], none, [5]),
    corrupt(/pptrCurveMapping index 4/),
  );
});

test("a custom property or muscle AssetStudio does not know is unsupported", () => {
  const convertAs = (customType: number, attribute: number) => {
    const env = load(loadFixture(SCENE));
    const clip = clipNamed(env, "move");
    patch<AnimationClip>(clip, (data) => ({
      m_ClipBindingConstant: {
        ...data.m_ClipBindingConstant,
        genericBindings: data.m_ClipBindingConstant.genericBindings.map((b) =>
          b.typeID === 4 ? b : { ...b, customType, attribute },
        ),
      },
    }));
    return () => clipCurves(env, clip);
  };
  assert.throws(convertAs(99, 0), UnsupportedError);
  assert.throws(convertAs(23, 1), UnsupportedError); // SpriteRenderer
  assert.throws(convertAs(8, 200), UnsupportedError); // AnimatorMuscle
});
