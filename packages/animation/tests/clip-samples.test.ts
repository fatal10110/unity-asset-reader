// What sceneToGltf() writes between a Mecanim clip's keys (#379), against what the
// Unity editor plays there (scripts/make-clip-sample-goldens.py, R12): Transform curves,
// blend shape weights and humanoid muscles as glTF channels, and the curves glTF has no
// channel for as the keys the export samples.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as gltfValidator from "gltf-validator";
import { load, type AnimationClip, type ObjectReader } from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { convertMuscleClip, type CurveKey } from "../src/converter.js";
import { evaluator } from "../src/cubic.js";
import { clipCurves, sceneToGltf } from "../src/index.js";

const validator = gltfValidator as unknown as {
  validateBytes(
    data: Uint8Array,
    options: object,
  ): Promise<{ issues: { numErrors: number; messages: unknown[] } }>;
};

interface Clip {
  samples: { time: number; values: Record<string, number[]> }[];
}

const { clips } = (
  JSON.parse(
    readFileSync(
      new URL("../../../fixtures/clip-sample-unity-goldens.json", import.meta.url),
      "utf8",
    ),
  ) as { editors: Record<string, { clips: Record<string, Clip> }> }
).editors["6000.3.26f1"]!;

/** Unity's values are float32 and up to 3 here (weights: up to 100, compared over 100). */
const TOLERANCE = 2e-6;
/** The muscle to bone conversion is Unity's float math, matched approximately (#319). */
const POSE_TOLERANCE = 1e-5;

const env = load(
  ["animation", "legacy-animation", "clip-samples", "scene"].map((kind) => {
    const name = `editor/6000.3.26f1/${kind}/lz4/${kind}`;
    return { name, data: loadFixture(name) };
  }),
);
const named = (type: number, name: string): ObjectReader => {
  const found = env.objects.find(
    (o) => o.type === type && o.read<{ m_Name: string }>().m_Name === name,
  );
  assert.ok(found, `no object ${name} of class ${type}`);
  return found;
};

/** The sampler of a channel of the .glb's one animation. */
function samplerOf(glb: Uint8Array, node: string, path: string) {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const length = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)));
  const floats = (index: number): number[] => {
    const { bufferView, count, type } = json.accessors[index];
    const size = ({ SCALAR: 1, VEC3: 3, VEC4: 4 } as Record<string, number>)[type]!;
    const start = 28 + length + json.bufferViews[bufferView].byteOffset;
    return Array.from({ length: count * size }, (_, i) => view.getFloat32(start + i * 4, true));
  };
  const [animation] = json.animations;
  const channel = animation.channels.find(
    (c: { target: { node: number; path: string } }) =>
      json.nodes[c.target.node].name === node && c.target.path === path,
  );
  assert.ok(channel, `no channel ${node}.${path}`);
  const sampler = animation.samplers[channel.sampler];
  return {
    interpolation: sampler.interpolation as string,
    times: floats(sampler.input),
    output: floats(sampler.output),
  };
}

/** The glTF 2.0 value (Appendix C) of a cubic spline channel at a time. */
function channelAt(glb: Uint8Array, node: string, path: string, width: number) {
  const { interpolation, times, output } = samplerOf(glb, node, path);
  assert.equal(interpolation, "CUBICSPLINE");
  /** Part 0 is the in tangent, 1 the value, 2 the out tangent. */
  const part = (k: number, p: number, d: number) => output[(k * 3 + p) * width + d]!;
  return (t: number): number[] => {
    let k = 0;
    while (k + 2 < times.length && times[k + 1]! <= t) k++;
    const td = times[k + 1]! - times[k]!;
    const s = Math.min(Math.max((t - times[k]!) / td, 0), 1);
    const value = Array.from(
      { length: width },
      (_, d) =>
        (2 * s ** 3 - 3 * s ** 2 + 1) * part(k, 1, d) +
        td * (s ** 3 - 2 * s ** 2 + s) * part(k, 2, d) +
        (-2 * s ** 3 + 3 * s ** 2) * part(k + 1, 1, d) +
        td * (s ** 3 - s ** 2) * part(k + 1, 0, d),
    );
    // A renderer normalizes an interpolated rotation, as the specification asks.
    const len = path === "rotation" ? Math.hypot(...value) : 1;
    return value.map((c) => c / len);
  };
}

/** Unity's values in glTF's space, as sceneToGltf() converts them. */
const converted: Record<string, (v: number[]) => number[]> = {
  translation: ([x, y, z]) => [-x!, y!, z!],
  rotation: ([x, y, z, w]) => [x!, -y!, -z!, w!],
  scale: (v) => v,
  weights: (v) => v.map((w) => w / 100),
};

const distance = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));
/** The same for quaternions: q and -q are one rotation. */
const turn = (a: number[], b: number[]) =>
  Math.min(
    distance(a, b),
    distance(
      a.map((c) => -c),
      b,
    ),
  );

// The section 23 clips have no hierarchy of their own; the GameObject `legacy` has the
// paths they move: Body and Body/Arm.
for (const [name, root] of [
  ["dense", "legacy"],
  ["dense60", "legacy"],
  ["mixed", "legacy"],
  ["walk", "legacy"],
  ["smooth", "rig"],
  ["frames", "rig"],
  // Their dense samples start at 0.5 s and at -0.5 s (#412).
  ["late", "rig"],
  ["early", "rig"],
] as const) {
  test(`${name}: the exported channels have Unity's values at and between the keys`, () => {
    const clip = clips[name]!;
    const glb = sceneToGltf(env, named(1, root), { clips: [named(74, name)] });
    let compared = 0;
    for (const id of Object.keys(clip.samples[0]!.values)) {
      const [path, channel] = id.split(":") as [string, string];
      const convert = converted[channel];
      if (!convert) continue; // a script's field: no glTF channel
      const width = clip.samples[0]!.values[id]!.length;
      const at = channelAt(glb, path.split("/").pop()!, channel, width);
      for (const { time, values } of clip.samples) {
        if (time < 0) continue; // before the clip's start: glTF has no such time
        const want = convert(values[id]!);
        const got = at(time);
        if (name === "late" && channel === "translation" && time > 0.39 && time < 0.499) {
          // In the frame before the first dense sample, at 0.5 s, Unity extrapolates the first
          // segment backwards; the export holds the sample (fixtures/BUILDING.md section 35).
          assert.ok(distance(got, at(0.5)) === 0 && distance(want, got) > 0.05, `${time}`);
          continue;
        }
        const off = channel === "rotation" ? turn(got, want) : distance(got, want);
        assert.ok(off <= TOLERANCE, `${name} ${id} at ${time}: ${got} vs Unity's ${want}`);
        compared++;
      }
    }
    assert.ok(compared >= 24, `${compared} values compared`);
  });
}

/** `clip.read()` with `change` applied to its muscle clip. */
function patched(clip: ObjectReader, change: Partial<AnimationClip["m_MuscleClip"]>): ObjectReader {
  const data = clip.read<AnimationClip>();
  const copy = Object.create(clip) as ObjectReader;
  Object.defineProperty(copy, "read", {
    value: () => ({ ...data, m_MuscleClip: { ...data.m_MuscleClip, ...change } }),
  });
  return copy;
}

test("early: from a start time below 0, the clip is played from there on (#412)", () => {
  // AnimationClipSettings.startTime is not set in the fixture; an Animator plays the clip
  // from it on (fixtures/BUILDING.md section 35).
  const clip = patched(named(74, "early"), { m_StartTime: -0.5 });
  const at = channelAt(
    sceneToGltf(env, named(1, "rig"), { clips: [clip] }),
    "Body",
    "translation",
    3,
  );
  for (const { time, values } of clips.early!.samples) {
    const want = converted.translation!(values["Body:translation"]!);
    const got = at(time + 0.5);
    assert.ok(distance(got, want) <= TOLERANCE, `${time}: ${got} vs Unity's ${want}`);
  }
});

test("a clip with keys before 0 exports to a valid glTF, streamed or dense (#412)", async () => {
  const smooth = named(74, "smooth");
  const { m_Clip } = smooth.read<AnimationClip>().m_MuscleClip;
  // Each streamed frame half a second earlier: a word of time, a count, 5 words per key.
  const words = Uint32Array.from(m_Clip.data.m_StreamedClip.data);
  const times = new Float32Array(words.buffer);
  for (let i = 0; i < words.length; i += 2 + 5 * words[i + 1]!) times[i]! -= 0.5;
  const streamed = { ...m_Clip.data.m_StreamedClip, data: [...words] };
  const earlier = patched(smooth, {
    m_Clip: { data: { ...m_Clip.data, m_StreamedClip: streamed } },
  });
  for (const clip of [earlier, named(74, "early")]) {
    const glb = sceneToGltf(env, named(1, "rig"), { clips: [clip] });
    const { issues } = await validator.validateBytes(glb, { format: "glb", maxIssues: 0 });
    assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages));
  }
  // At 0 the weights have the value Unity gives the clip as it is at 0.5 s.
  const { times: input, output } = samplerOf(
    sceneToGltf(env, named(1, "rig"), { clips: [earlier] }),
    "Skin",
    "weights",
  );
  const { values } = clips.smooth!.samples.find((s) => s.time === 0.5)!;
  assert.equal(input[0], 0);
  // In tangents, then values, of the two weights.
  assert.ok(distance(output.slice(2, 4), converted.weights!(values["Skin:weights"]!)) <= TOLERANCE);
});

test("muscles: the bones are posed by the muscles' values between their keys", () => {
  // One LINEAR sample per frame (0.1 s); the muscles' keys are at 0, 0.25, 0.5 and 1 s.
  const glb = sceneToGltf(env, named(1, "humanoid"), { clips: [named(74, "muscles")] });
  let compared = 0;
  for (const id of Object.keys(clips.muscles!.samples[0]!.values)) {
    const node = id.split(":")[0]!.split("/").pop()!;
    const { interpolation, times, output } = samplerOf(glb, node, "rotation");
    assert.equal(interpolation, "LINEAR");
    for (const { time, values } of clips.muscles!.samples) {
      const k = times.findIndex((t) => Math.abs(t - time) < 1e-6);
      if (k < 0) continue; // between two of the export's samples
      const want = converted.rotation!(values[id]!);
      const got = output.slice(k * 4, k * 4 + 4);
      assert.ok(turn(got, want) <= POSE_TOLERANCE, `${id} at ${time}: ${got} vs Unity's ${want}`);
      compared++;
    }
  }
  assert.ok(compared >= 20, `${compared} rotations compared`);
});

/** A clip's float curves with the slopes the scene export uses. */
function floatCurves(name: string) {
  const data = named(74, name).read<AnimationClip>();
  return convertMuscleClip(data, new Map(), (_, attribute) => `${attribute}`, undefined, "unity")
    .float;
}

test("float curves take Unity's values between the keys: streamed, dense and constant", () => {
  // The script field `amount` (class 114) and a SpriteRenderer's alpha (class 212).
  for (const [name, id, classId] of [
    ["mecanim", "Body:amount", 114],
    ["mecanim", "Body/Arm/Tip:alpha", 212],
    ["dense60", "Body:amount", 114],
    ["mixed", "Body:amount", 114],
  ] as const) {
    const curves = floatCurves(name).filter((c) => c.classId === classId);
    assert.equal(curves.length, 1, `${name} ${id}`);
    const at = evaluator(curves[0]!.keyframes);
    for (const { time, values } of clips[name]!.samples) {
      const [want] = values[id]!;
      const got = at(time);
      assert.ok(Math.abs(got - want!) <= TOLERANCE, `${name} ${id} at ${time}: ${got} vs ${want}`);
    }
  }
});

test("clipCurves() keeps the slopes of AssetStudio's .anim: 0 for floats and dense samples", () => {
  const flat = (keys: CurveKey<number>[]) => keys.every((k) => k.inSlope === 0 && k.outSlope === 0);
  assert.ok(clipCurves(env, named(74, "smooth")).float.every((c) => flat(c.keyframes)));
  const { position, float } = clipCurves(env, named(74, "mixed"));
  assert.ok(float.every((c) => flat(c.keyframes)));
  assert.ok(position.length > 0);
  const { scale } = clipCurves(env, named(74, "dense60"));
  const zero = { x: 0, y: 0, z: 0 };
  for (const k of scale[0]!.keyframes) {
    assert.deepEqual([k.inSlope, k.outSlope], [zero, zero]);
  }
});
