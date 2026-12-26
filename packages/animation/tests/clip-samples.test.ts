// What sceneToGltf() writes between a Mecanim clip's keys (#379), against what the
// Unity editor plays there (scripts/make-clip-sample-goldens.py, R12): Transform curves,
// blend shape weights and humanoid muscles as glTF channels, and the curves glTF has no
// channel for as the keys the export samples.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { load, type AnimationClip, type ObjectReader } from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";
import { convertMuscleClip, type CurveKey } from "../src/converter.js";
import { evaluator } from "../src/cubic.js";
import { clipCurves, sceneToGltf } from "../src/index.js";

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
        const want = convert(values[id]!);
        const got = at(time);
        const off = channel === "rotation" ? turn(got, want) : distance(got, want);
        assert.ok(off <= TOLERANCE, `${name} ${id} at ${time}: ${got} vs Unity's ${want}`);
        compared++;
      }
    }
    assert.ok(compared >= clip.samples.length, `${compared} values compared`);
  });
}

/** glTF's LINEAR rotation: the slerp from `a` to `b`, the short way. */
function slerp(a: number[], b: number[], s: number): number[] {
  const dot = a.reduce((sum, c, i) => sum + c * b[i]!, 0);
  const angle = Math.acos(Math.min(Math.abs(dot), 1));
  if (angle < 1e-6) return a;
  const [u, v] = [Math.sin((1 - s) * angle), Math.sin(s * angle) * Math.sign(dot)];
  return a.map((c, i) => (u * c + v * b[i]!) / Math.sin(angle));
}

/** The angle between two rotations, in degrees. */
const degrees = (a: number[], b: number[]) =>
  (Math.acos(Math.min(Math.abs(a.reduce((sum, c, i) => sum + c * b[i]!, 0)), 1)) * 360) / Math.PI;

/**
 * How many degrees a bone may be off Unity's between two of the export's samples. They are
 * 0.1 s apart, and glTF turns the bone straight from one to the next while the muscle's curve
 * bends (measured: 1.33, LeftUpperArm).
 */
const BETWEEN_DEGREES = 1.4;

test("muscles: the bones are Unity's at the export's samples, and near them in between", () => {
  // One LINEAR sample per frame (0.1 s), and one per key: 0, 0.25, 0.5 and 1 s.
  const glb = sceneToGltf(env, named(1, "humanoid"), { clips: [named(74, "muscles")] });
  let atSamples = 0;
  let between = 0;
  for (const id of Object.keys(clips.muscles!.samples[0]!.values)) {
    const node = id.split(":")[0]!.split("/").pop()!;
    const { interpolation, times, output } = samplerOf(glb, node, "rotation");
    assert.equal(interpolation, "LINEAR");
    const sample = (k: number) => output.slice(k * 4, k * 4 + 4);
    for (const { time, values } of clips.muscles!.samples) {
      const exact = times.findIndex((t) => Math.abs(t - time) < 1e-6);
      const k = Math.max(
        times.findLastIndex((t) => t <= time),
        0,
      );
      const got =
        exact >= 0
          ? sample(exact)
          : slerp(sample(k), sample(k + 1), (time - times[k]!) / (times[k + 1]! - times[k]!));
      const want = converted.rotation!(values[id]!);
      const near =
        exact >= 0 ? turn(got, want) <= POSE_TOLERANCE : degrees(got, want) <= BETWEEN_DEGREES;
      assert.ok(near, `${id} at ${time}: ${got} vs Unity's ${want}`);
      if (exact >= 0) atSamples++;
      else between++;
    }
  }
  assert.ok(atSamples >= 20 && between >= 90, `${atSamples} at samples, ${between} between`);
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
