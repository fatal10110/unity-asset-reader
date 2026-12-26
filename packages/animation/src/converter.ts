// Ported from AssetStudio.Utility/YAML/AnimationClipConverter.cs (MIT, © Perfare / RazTools / Razviar)
import {
  CorruptError,
  type AnimationClip,
  type AnimationClipBindingConstant,
  type GenericBinding,
  type PPtr,
  type Quaternion,
  type Vector3,
} from "unity-asset-reader";
import { crc32 } from "./crc.js";
import { BindingCustomType, type AttributeNamer } from "./custom.js";
import { muscleName } from "./muscle.js";
import { nextInSlope, readStreamedFrames, type StreamedFrame } from "./streamed.js";

const f32 = Math.fround;

/** One key of a curve: its time, value and tangents. */
export interface CurveKey<T> {
  time: number;
  value: T;
  inSlope: T;
  outSlope: T;
}

/** A transform curve: the keys of the Transform at `path`. */
export interface TransformCurve<T> {
  /** The Transform's path below the animated GameObject, `""` for the GameObject itself. */
  path: string;
  keyframes: CurveKey<T>[];
}

/** A curve of one float property. */
export interface FloatCurve {
  path: string;
  /** The property, as `m_IsActive`, `blendShape.Smile` or a humanoid muscle (`RootT.y`). */
  attribute: string;
  /** The class id of the component holding the property. */
  classId: number;
  keyframes: CurveKey<number>[];
}

/** A key of a {@link PPtrCurve}. */
export interface PPtrKey {
  time: number;
  /** The object switched to, relative to the clip's file. */
  value: PPtr;
}

/** A curve of object references, as a sprite swap. */
export interface PPtrCurve {
  path: string;
  attribute: string;
  classId: number;
  keyframes: PPtrKey[];
}

/** The curves of a clip, by kind, as AssetStudio's `.anim` lists them. */
export interface Curves {
  rotation: TransformCurve<Quaternion>[];
  euler: TransformCurve<Vector3>[];
  position: TransformCurve<Vector3>[];
  scale: TransformCurve<Vector3>[];
  float: FloatCurve[];
  pptr: PPtrCurve[];
}

const CLASS_GAME_OBJECT = 1;
const CLASS_TRANSFORM = 4;
const CLASS_MONO_BEHAVIOUR = 114;
const CLASS_ANIMATOR = 95;

/** Upstream `GetDimension`: 4 floats for a rotation, 3 for the other transform channels. */
const dimension = (binding: GenericBinding) => (binding.attribute === 2 ? 4 : 3);

/**
 * Finds the binding of a curve by its index (upstream `FindBinding`): a
 * transform binding spans its channel's floats, any other one float. As
 * upstream, a negative index finds the first binding.
 *
 * @returns the lookup; it throws a `CorruptError` when the bindings end first,
 *   where upstream returns null and then throws `NullReferenceException`
 */
function bindingFinder(
  bindings: AnimationClipBindingConstant,
  owner: string,
): (index: number) => GenericBinding {
  const byCurve: GenericBinding[] = [];
  for (const b of bindings.genericBindings) {
    let floats = 1;
    if (b.typeID === CLASS_TRANSFORM) {
      floats =
        b.attribute === 1 || b.attribute === 3 || b.attribute === 4 ? 3 : b.attribute === 2 ? 4 : 1;
    }
    for (let i = 0; i < floats; i++) byCurve.push(b);
  }
  return (index) => {
    const binding = byCurve[Math.max(index, 0)];
    if (binding) return binding;
    throw new CorruptError(
      `${owner}: no binding for curve ${index}: the bindings hold ${byCurve.length} curves`,
    );
  };
}

/** `list[i]`, or an error where upstream's list index throws. */
function at<T>(list: T[], i: number, what: string): T {
  const item = list[i];
  if (item === undefined) throw new CorruptError(`${what} ${i} is out of range (${list.length})`);
  return item;
}

/**
 * Decode a Mecanim clip's `m_MuscleClip` into curves, as upstream's
 * `AnimationClipConverter` does: the streamed keys (their in slopes computed
 * from the key before, out slopes stored), the dense samples and the
 * constants (at time 0 and at the clip's last frame), each without slopes (but see `slopes`).
 * Every float32 intermediate is rounded as upstream computes it.
 *
 * Deviation: upstream reads `StreamedClip.curveCount` as one `UInt32`
 * (`AnimationClip.cs:965`) and takes it as the number of streamed curves the
 * dense and constant curves follow. Since 2022.3.19, 2023.2.8 and 2023.3 the
 * field is two `UInt16`s, `curveCount` and `discreteCurveCount`, and the
 * discrete curves (object references, integers) are streamed after the
 * others, so upstream's count is `curveCount + (discreteCurveCount << 16)`.
 * The dense and constant curves follow `curveCount + discreteCurveCount`
 * here; the two agree on a clip without discrete curves. Upstream's ACL
 * clips are not Unity's and are not read.
 *
 * Deviation: dense frame `i` is at `m_DenseClip.m_BeginTime + i / m_SampleRate`,
 * as Unity plays it (checked against the editor, #412) and as upstream's FBX path
 * computes it (`ModelConverter.cs:939`). Its `.anim` path, ported here, leaves
 * `m_BeginTime` out (`AnimationClipConverter.cs:155`), so the two differ on a
 * clip whose first key is not at 0. The clip's last frame counts from it too,
 * and a clip that ends before 0 gets one key per constant, at its last frame,
 * where upstream writes two.
 *
 * @param clip the clip's fields
 * @param tos each path hash's path ({@link findTOS})
 * @param attributeName names a custom binding's attribute
 * @param written which bindings' curves to decode; the others are stepped over
 *   and not named. All by default.
 * @param slopes `"upstream"` (the default) leaves float keys and dense samples
 *   at slope 0, as upstream's `.anim` does. `"unity"` gives them the slopes that
 *   Unity plays: a streamed float key its stored ones, as a transform key, and a
 *   dense sample the straight line to its neighbours, since Unity blends the
 *   dense samples linearly, component by component (checked against the editor,
 *   `fixtures/clip-sample-unity-goldens.json`, #379).
 * @throws {CorruptError} when the streamed words do not hold whole frames, the
 *   dense samples or the constants end before their curves do, or, where
 *   upstream throws too: a curve without a binding, a streamed curve without an
 *   earlier key, a transform binding of an unknown channel, or an object
 *   reference curve's index outside `pptrCurveMapping`
 * @throws {UnsupportedError} for a custom attribute or muscle the namers do not
 *   know, where upstream throws `ArgumentException`
 */
export function convertMuscleClip(
  clip: AnimationClip,
  tos: Map<number, string>,
  attributeName: AttributeNamer,
  written: (binding: GenericBinding) => boolean = () => true,
  slopes: "upstream" | "unity" = "upstream",
): Curves {
  const translations = new Map<string, CurveKey<Vector3>[]>();
  const rotations = new Map<string, CurveKey<Quaternion>[]>();
  const scales = new Map<string, CurveKey<Vector3>[]>();
  const eulers = new Map<string, CurveKey<Vector3>[]>();
  // Keyed by (attribute, path, classID), upstream FloatCurve's equality.
  const floats = new Map<string, FloatCurve>();
  // Upstream PPtrCurve's Equals is reference equality, so every key starts a curve of its own.
  const pptrs: PPtrCurve[] = [];

  const {
    m_StreamedClip: streamed,
    m_DenseClip: dense,
    m_ConstantClip: constant,
  } = clip.m_MuscleClip.m_Clip.data;
  const bindings = clip.m_ClipBindingConstant;
  const owner = `AnimationClip ${JSON.stringify(clip.m_Name)}`;

  const findBinding = bindingFinder(bindings, owner);
  const curvePath = (hash: number) => tos.get(hash) ?? `path_${hash}`;

  const vector = (v: number[], o: number): Vector3 => ({ x: v[o]!, y: v[o + 1]!, z: v[o + 2]! });
  const addTransformCurve = (
    time: number,
    transType: number,
    values: number[],
    inSlopes: number[],
    outSlopes: number[],
    offset: number,
    path: string,
  ) => {
    const add = <T>(map: Map<string, CurveKey<T>[]>, key: CurveKey<T>) => {
      const list = map.get(path);
      if (list) list.push(key);
      else map.set(path, [key]);
    };
    if (transType === 2) {
      const q = (v: number[], o: number): Quaternion => ({ ...vector(v, o), w: v[o + 3]! });
      add(rotations, {
        time,
        value: q(values, offset),
        inSlope: q(inSlopes, 0),
        outSlope: q(outSlopes, 0),
      });
      return;
    }
    const map =
      transType === 1
        ? translations
        : transType === 3
          ? scales
          : transType === 4
            ? eulers
            : undefined;
    if (!map) throw new CorruptError(`${owner}: transform binding of unknown channel ${transType}`);
    add(map, {
      time,
      value: vector(values, offset),
      inSlope: vector(inSlopes, 0),
      outSlope: vector(outSlopes, 0),
    });
  };

  const addFloatKeyframe = (
    path: string,
    attribute: string,
    classId: number,
    { time, value, inSlope, outSlope }: CurveKey<number>,
  ) => {
    const id = JSON.stringify([attribute, path, classId]);
    let curve = floats.get(id);
    if (!curve) floats.set(id, (curve = { path, attribute, classId, keyframes: [] }));
    curve.keyframes.push({ time, value, inSlope, outSlope });
  };

  const addDefaultCurve = (binding: GenericBinding, path: string, key: CurveKey<number>) => {
    if (binding.typeID === CLASS_GAME_OBJECT) {
      const attribute =
        binding.attribute === crc32("m_IsActive") ? "m_IsActive" : `missed_${binding.attribute}`;
      addFloatKeyframe(path, attribute, CLASS_GAME_OBJECT, key);
    } else if (binding.typeID === CLASS_MONO_BEHAVIOUR) {
      addFloatKeyframe(path, `script_${binding.attribute}`, CLASS_MONO_BEHAVIOUR, key);
    } else {
      addFloatKeyframe(path, `typetree_${binding.attribute}`, binding.typeID, key);
    }
  };

  const addCustomCurve = (binding: GenericBinding, path: string, key: CurveKey<number>) => {
    if (binding.customType === BindingCustomType.AnimatorMuscle) {
      addFloatKeyframe("", muscleName(binding.attribute), CLASS_ANIMATOR, key);
      return;
    }
    const attribute = attributeName(binding.customType, binding.attribute, path);
    if (binding.isPPtrCurve === 1) {
      // Upstream's (int) cast of the float; its first key is the reference
      // before, at time 0.
      const index = Math.trunc(key.value);
      const mapping = bindings.pptrCurveMapping;
      pptrs.push({
        path,
        attribute,
        classId: binding.typeID,
        keyframes: [
          { time: 0, value: at(mapping, index - 1, `${owner}: pptrCurveMapping index`) },
          { time: key.time, value: at(mapping, index, `${owner}: pptrCurveMapping index`) },
        ],
      });
    } else {
      addFloatKeyframe(path, attribute, binding.typeID, key);
    }
  };

  /** One key of a curve of one float, by its binding's kind. */
  const addCurve = (binding: GenericBinding, path: string, key: CurveKey<number>) => {
    if (binding.customType === BindingCustomType.None) addDefaultCurve(binding, path, key);
    else addCustomCurve(binding, path, key);
  };

  const frames = readStreamedFrames(streamed.data, owner);
  // Upstream divides an `int` by a `float`: the count is a float32 first, which rounds it
  // from 2^24 frames on.
  const denseTime = (frame: number) =>
    f32(dense.m_BeginTime + f32(f32(frame) / dense.m_SampleRate));
  const lastDenseFrame = denseTime(dense.m_FrameCount);
  // Without streamed frames the dense ones end the clip, which can be before 0.
  const lastSampleFrame = frames.length > 1 ? frames[frames.length - 2]!.time : -Infinity;
  const lastFrame = Math.max(lastDenseFrame, lastSampleFrame);

  processStreams(frames, (frame, latest) => {
    const keys = frame.keyList;
    const values = [0, 0, 0, 0];
    const inSlopes = [0, 0, 0, 0];
    const outSlopes = [0, 0, 0, 0];
    for (let curveIndex = 0; curveIndex < keys.length; ) {
      const curve = keys[curveIndex]!;
      const binding = findBinding(curve.index);
      if (!written(binding)) {
        curveIndex = nextCurve(frame, curveIndex);
        continue;
      }
      const path = curvePath(binding.path);
      if (binding.typeID === CLASS_TRANSFORM) {
        const previous = latest.get(curve.index);
        if (!previous) {
          throw new CorruptError(
            `${owner}: There is no curve with index ${curve.index} in any of previous frames`,
          );
        }
        const { frame: prevFrame, key: prevCurveIndex } = previous;
        for (let key = 0; key < dimension(binding); key++) {
          const keyCurve = at(keys, curveIndex, `${owner}: streamed key`);
          const prevKeyCurve = at(
            prevFrame.keyList,
            prevCurveIndex + key,
            `${owner}: streamed key`,
          );
          const deltaTime = f32(frame.time - prevFrame.time);
          values[key] = keyCurve.value;
          inSlopes[key] = nextInSlope(prevKeyCurve, deltaTime, keyCurve);
          outSlopes[key] = keyCurve.outSlope;
          curveIndex = nextCurve(frame, curveIndex);
        }
        addTransformCurve(frame.time, binding.attribute, values, inSlopes, outSlopes, 0, path);
      } else {
        let inSlope = 0;
        let outSlope = 0;
        if (slopes === "unity") {
          const previous = latest.get(curve.index);
          if (previous) {
            const deltaTime = f32(frame.time - previous.frame.time);
            inSlope = nextInSlope(previous.frame.keyList[previous.key]!, deltaTime, curve);
          }
          outSlope = curve.outSlope;
        }
        addCurve(binding, path, { time: frame.time, value: curve.value, inSlope, outSlope });
        curveIndex = nextCurve(frame, curveIndex);
      }
    }
  });

  // See the deviation above: the discrete curves are streamed too.
  const streamCount = streamed.curveCount + (streamed.discreteCurveCount ?? 0);
  const noSlopes = [0, 0, 0, 0];
  /** A transform binding's floats all lie before `end`, or its curve would miss components. */
  const checkSpan = (binding: GenericBinding, curveIndex: number, end: number, what: string) => {
    if (curveIndex + dimension(binding) > end) {
      throw new CorruptError(
        `${owner}: ${what} ends inside a transform binding: curve ${curveIndex} takes ` +
          `${dimension(binding)} floats of ${end}`,
      );
    }
  };
  const samples = dense.m_FrameCount * dense.m_CurveCount;
  if (samples < 0 || samples > dense.m_SampleArray.length) {
    throw new CorruptError(
      `${owner}: m_DenseClip has ${dense.m_SampleArray.length} samples but expected ${samples} ` +
        `(${dense.m_FrameCount} frames of ${dense.m_CurveCount} curves)`,
    );
  }
  // A frame count without dense curves is valid and common: nothing to walk.
  const denseFrames = dense.m_CurveCount > 0 ? dense.m_FrameCount : 0;
  /** The slope of the line from dense frame `from` to the next, for `floats` curves. */
  const lineSlopes = (from: number, curveIndex: number, floats: number): number[] => {
    if (slopes === "upstream" || from < 0 || from + 1 >= denseFrames) return noSlopes;
    const seconds = denseTime(from + 1) - denseTime(from);
    const a = from * dense.m_CurveCount + curveIndex;
    const b = a + dense.m_CurveCount;
    return Array.from(
      { length: floats },
      (_, i) => (dense.m_SampleArray[b + i]! - dense.m_SampleArray[a + i]!) / seconds,
    );
  };
  for (let frameIndex = 0; frameIndex < denseFrames; frameIndex++) {
    const time = denseTime(frameIndex);
    const frameOffset = frameIndex * dense.m_CurveCount;
    for (let curveIndex = 0; curveIndex < dense.m_CurveCount; ) {
      const binding = findBinding(streamCount + curveIndex);
      if (!written(binding)) {
        curveIndex++;
        continue;
      }
      const path = curvePath(binding.path);
      const framePosition = frameOffset + curveIndex;
      if (binding.typeID === CLASS_TRANSFORM) {
        checkSpan(binding, curveIndex, dense.m_CurveCount, "a dense frame");
        addTransformCurve(
          time,
          binding.attribute,
          dense.m_SampleArray,
          lineSlopes(frameIndex - 1, curveIndex, dimension(binding)),
          lineSlopes(frameIndex, curveIndex, dimension(binding)),
          framePosition,
          path,
        );
        curveIndex += dimension(binding);
      } else {
        addCurve(binding, path, {
          time,
          value: dense.m_SampleArray[framePosition]!,
          inSlope: lineSlopes(frameIndex - 1, curveIndex, 1)[0]!,
          outSlope: lineSlopes(frameIndex, curveIndex, 1)[0]!,
        });
        curveIndex++;
      }
    }
  }

  // Only at 0 and the last frame. A clip that ends before 0 has one key, at its end: one at 0
  // would make it longer.
  for (const time of lastFrame < 0 ? [lastFrame] : [0, lastFrame]) {
    for (let curveIndex = 0; curveIndex < constant.data.length; ) {
      const binding = findBinding(streamCount + dense.m_CurveCount + curveIndex);
      if (!written(binding)) {
        curveIndex++;
        continue;
      }
      const path = curvePath(binding.path);
      if (binding.typeID === CLASS_TRANSFORM) {
        checkSpan(binding, curveIndex, constant.data.length, "m_ConstantClip.data");
        addTransformCurve(
          time,
          binding.attribute,
          constant.data,
          noSlopes,
          noSlopes,
          curveIndex,
          path,
        );
        curveIndex += dimension(binding);
      } else {
        addCurve(binding, path, {
          time,
          value: constant.data[curveIndex]!,
          inSlope: 0,
          outSlope: 0,
        });
        curveIndex++;
      }
    }
  }

  const transform = <T>(map: Map<string, CurveKey<T>[]>): TransformCurve<T>[] =>
    [...map].map(([path, keyframes]) => ({ path, keyframes }));
  return {
    rotation: transform(rotations),
    euler: transform(eulers),
    position: transform(translations),
    scale: transform(scales),
    float: [...floats.values()],
    pptr: pptrs,
  };
}

/** Where a curve's latest key is: its frame, and its index in that frame's `keyList`. */
interface LatestKey {
  frame: StreamedFrame;
  key: number;
}

/**
 * Every real frame of the stream, in order: upstream skips the first, which
 * only gives slopes, and the last, at +infinity. Each comes with the latest key
 * before it of each curve index, the first one where a frame repeats the index
 * (upstream `GetPreviousFrame`, which searches the frames backwards).
 */
function processStreams(
  frames: StreamedFrame[],
  each: (frame: StreamedFrame, latest: ReadonlyMap<number, LatestKey>) => void,
) {
  const latest = new Map<number, LatestKey>();
  for (let frameIndex = 0; frameIndex < frames.length - 1; frameIndex++) {
    const frame = frames[frameIndex]!;
    if (frameIndex > 0) each(frame, latest);
    frame.keyList.forEach(({ index }, key) => {
      if (latest.get(index)?.frame !== frame) latest.set(index, { frame, key });
    });
  }
}

/** The index of the frame's next key of another curve (upstream `GetNextCurve`). */
function nextCurve(frame: StreamedFrame, currentCurve: number): number {
  const index = frame.keyList[currentCurve]!.index;
  let i = currentCurve + 1;
  while (i < frame.keyList.length && frame.keyList[i]!.index === index) i++;
  return i;
}
