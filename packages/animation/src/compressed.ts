// Ported from AssetStudio/AssetStudio/Classes/AnimationClip.cs (MIT, © Perfare / RazTools / Razviar)
// A legacy clip's compressed rotation curves: PackedIntVector.UnpackInts and
// PackedQuatVector.UnpackQuats, and the time sums of ModelConverter.cs:813.
import { CorruptError, type CompressedAnimationCurve, type Quaternion } from "unity-asset-reader";

const f32 = Math.fround;

/** A key of a {@link CompressedRotation}: the packed data's tangents are not read, as upstream. */
export interface RotationKey {
  time: number;
  value: Quaternion;
}

/** An unpacked rotation curve of the Transform at `path`, in Unity's space. */
export interface CompressedRotation {
  path: string;
  keyframes: RotationKey[];
}

/** The largest Int32: upstream sums the times in one. */
const MAX_INT32 = 0x7fffffff;

/** Bytes of one packed quaternion: 3 bits of flags, two components of 10 bits and one of 9. */
const QUAT_BYTES = 4;

/**
 * Unpack a legacy clip's compressed rotation curve as ModelConverter does:
 * each key's time is the sum of `m_Times` up to it, in hundredths of a second,
 * its rotation the quaternion of the same index in `m_Values`. Every float32
 * intermediate is rounded as upstream computes it.
 *
 * @param curve the curve, as read
 * @param clip the clip's name, for the errors
 * @throws {CorruptError} when there are fewer quaternions than times or
 *   `m_Data` ends before its items do (upstream throws
 *   `IndexOutOfRangeException`), the times sum past an Int32 (upstream wraps
 *   around), or three components leave no fourth of a unit quaternion
 *   (upstream's is NaN)
 */
export function unpackRotationCurve(
  curve: CompressedAnimationCurve,
  clip: string,
): CompressedRotation {
  const { m_Path: path, m_Times: times, m_Values: values } = curve;
  const owner =
    `AnimationClip ${JSON.stringify(clip)}: the compressed rotation curve at ` +
    JSON.stringify(path);
  const count = times.m_NumItems;
  if (values.m_NumItems < count) {
    throw new CorruptError(`${owner} has ${values.m_NumItems} quaternions but ${count} times`);
  }
  // Checked before anything is allocated: the quaternions' bytes bound the number of
  // keys, whatever the times' bit size (0 bits take no bytes).
  const checkBytes = (field: string, need: number, data: Uint8Array) => {
    if (need <= data.length) return;
    throw new CorruptError(
      `${owner}: ${field}.m_Data has ${data.length} bytes but its items need ${need}`,
    );
  };
  checkBytes("m_Values", values.m_NumItems * QUAT_BYTES, values.m_Data);
  checkBytes("m_Times", Math.ceil((count * times.m_BitSize) / 8), times.m_Data);

  const nextTime = intReader(times.m_Data, times.m_BitSize);
  const quats = new DataView(
    values.m_Data.buffer,
    values.m_Data.byteOffset,
    values.m_Data.byteLength,
  );
  const keyframes: RotationKey[] = [];
  let t = 0;
  for (let i = 0; i < count; i++) {
    t += nextTime();
    if (t > MAX_INT32) throw new CorruptError(`${owner}: the time of key ${i} is out of range`);
    const value = unpackQuat(quats.getUint32(i * QUAT_BYTES, true));
    if (Number.isNaN(value.x + value.y + value.z + value.w)) {
      throw new CorruptError(`${owner}: key ${i} is not a unit quaternion`);
    }
    keyframes.push({ time: f32(f32(t) * f32(0.01)), value });
  }
  return { path, keyframes };
}

/** Upstream `UnpackInts`, an item per call: `bitSize` bits, the least significant first. */
function intReader(data: Uint8Array, bitSize: number): () => number {
  const mask = (1 << bitSize) - 1;
  let index = 0;
  let bit = 0;
  return () => {
    let x = 0;
    for (let bits = 0; bits < bitSize; ) {
      x |= (data[index]! >> bit) << bits;
      const take = Math.min(bitSize - bits, 8 - bit);
      bit += take;
      bits += take;
      if (bit === 8) {
        index++;
        bit = 0;
      }
    }
    return x & mask;
  };
}

/**
 * One quaternion of upstream `UnpackQuats`, from its 32 bits: the index of the
 * component left out (2 bits) and its sign (1 bit), then the other three in
 * order, the one after it (cyclically) in 9 bits and the others in 10.
 */
function unpackQuat(word: number): Quaternion {
  const left = word & 3;
  const q = [0, 0, 0, 0];
  let shift = 3;
  let sum = 0;
  for (let j = 0; j < 4; j++) {
    if (j === left) continue;
    const bitSize = (left + 1) % 4 === j ? 9 : 10;
    const max = (1 << bitSize) - 1;
    const c = f32(f32(((word >>> shift) & max) / (0.5 * max)) - 1);
    shift += bitSize;
    q[j] = c;
    sum = f32(sum + f32(c * c));
  }
  const last = f32(Math.sqrt(f32(1 - sum)));
  q[left] = (word & 4) !== 0 ? -last : last;
  return { x: q[0]!, y: q[1]!, z: q[2]!, w: q[3]! };
}
