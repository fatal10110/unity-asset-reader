import { inContext, type Asset } from "./asset.js";
import { readAudioClip } from "./classes/AudioClip.js";
import { readCubemap } from "./classes/Cubemap.js";
import { readMesh } from "./classes/Mesh.js";
import { readTexture2D } from "./classes/Texture2D.js";
import { readTexture2DArray, readTexture3D } from "./classes/Texture2DArray.js";
import { readVideoClip } from "./classes/VideoClip.js";
import { containerOf, isUint8Array, sourceOf, type Env, type ResourceRef } from "./env.js";
import { CorruptError, failureReporter, type FailureWhere, type OnError } from "./errors.js";
import { ClassID } from "./serialized/ClassID.js";
import type { ObjectReader } from "./serialized/ObjectReader.js";
import { readTypeTree, typeTreeOf } from "./serialized/TypeTreeReader.js";

/** One asset that differs between two builds, as {@link diff} lists it. */
export interface DiffEntry {
  /** Only in the new build, only in the old one, or in both with other content. */
  change: "added" | "removed" | "modified";
  /** Class name (`Asset.typeName`): `"Texture2D"`, or `"class <id>"` for a class not named here. */
  type: string;
  /** Container path (`Asset.path`), or `undefined` when no container entry lists the asset. */
  path: string | undefined;
  /** `Asset.name`. */
  name: string;
  /** SerializedFile holding it (`Asset.file`): `"CAB-<hash>"` or a loose file's name. */
  file: string;
  /** Object id within {@link file} (D9). */
  pathId: bigint;
  /**
   * The asset in the old build; `undefined` when added. {@link type},
   * {@link path}, {@link name}, {@link file} and {@link pathId} are the new
   * build's, except for a removed asset.
   */
  before: Asset | undefined;
  /** The asset in the new build; `undefined` when removed. */
  after: Asset | undefined;
  /**
   * Bytes the asset takes in the new build less those it took in the old one:
   * the object's data plus its streamed data (`m_StreamData`, `m_Resource`,
   * `m_ExternalResources`) in a resource file. Negative for a removed asset.
   */
  sizeDelta: number;
  /**
   * For a modified asset whose two sides both have a type tree: the names of
   * the top-level fields whose values differ, in type tree order, a field one
   * side lacks included. A streamed-data field (`m_StreamData`, ...) is listed
   * when its bytes in the resource file differ, not when only its offset or
   * file name does. Empty when the object bytes differ but no top-level value
   * does (padding, NaN payload bits). `undefined` otherwise.
   */
  fields?: string[];
}

/** Options of {@link diff}. */
export interface DiffOptions {
  /**
   * What to do with an asset that cannot be compared: its streamed data is in
   * a resource file that was not loaded (`ResourceNotFoundError`), or the
   * object cannot be read. `"throw"` by default.
   *
   * An asset left out has no {@link DiffEntry}, and neither has one that did
   * not change, so under `"skip"` the two look the same: pass a function to
   * learn which assets were not compared. It is called once per asset, or per
   * pair of matched assets, with `where` that of the side whose failure
   * `error` is.
   *
   * An asset whose name cannot be read is matched by class, path id and
   * bundle alone. Where that finds no match, its counterpart in the other
   * build is listed as added or removed.
   *
   * So are all assets of a file that `load()` left out of one build under its
   * own `onError`: check `Env.errors` of both builds.
   */
  onError?: OnError;
}

/** Classes whose streamed data a file without type trees has its hardcoded reader find. */
// ponytail: without type trees, the streamed data of CubemapArray is neither
// compared nor counted in sizeDelta (a same-size repaint at the same offset
// reads as unchanged). Add its class here when a CubemapArray reader lands (#357).
const STREAM_READERS = new Map<number, [(reader: ObjectReader) => object, string]>([
  [ClassID.Texture2D, [readTexture2D, "m_StreamData"]],
  [ClassID.Cubemap, [readCubemap, "m_StreamData"]],
  [ClassID.Texture2DArray, [readTexture2DArray, "m_StreamData"]],
  [ClassID.Texture3D, [readTexture3D, "m_StreamData"]],
  [ClassID.Mesh, [readMesh, "m_StreamData"]],
  [ClassID.AudioClip, [readAudioClip, "m_Resource"]],
  [ClassID.VideoClip, [readVideoClip, "m_ExternalResources"]],
]);

/** An object's fields read for comparison, and which of them point into a resource file. */
interface Parsed {
  values: Record<string, unknown>;
  streams: string[];
  /** Read from its type tree, so its field names can be reported. */
  typeTree: boolean;
}

/**
 * An asset that could not be read, and why. Thrown within this module, so that
 * {@link diff} knows which of two assets it was; only `error` leaves it.
 */
class AssetFailure {
  constructor(
    readonly asset: Asset,
    readonly error: Error,
  ) {}
}

/**
 * Compare two loaded builds and list the assets added, removed or modified
 * between them. Assets that are the same in both are left out.
 *
 * Matching, for each asset of `oldEnv` in turn:
 *
 * 1. By container path, class and name, for assets a loaded `AssetBundle`
 *    lists in its `m_Container`. This survives a renamed bundle.
 * 2. The rest by class, path id and the bundle they are in: the
 *    `m_AssetBundleName` of the `AssetBundle` object in the same
 *    SerializedFile, so a bundle whose CAB name changed between builds still
 *    matches, or the file name where there is none (a loose file, the
 *    manifest bundle). Path ids are stable across builds: Unity derives them
 *    from the source asset.
 *
 * Several candidates for one key pair up in load order.
 *
 * Content: two matched assets are the same when their object bytes are
 * equal and so are the bytes of their streamed data in a resource file
 * (`.resS`, `.resource`), read with `Env.readResource`. Different object
 * bytes make an asset modified, except for an object with a streamed-data
 * field (`StreamingInfo`, `StreamedResource`): its fields are compared
 * instead, the streamed data by its bytes, so a texture whose data only moved
 * within its `.resS`, or whose CAB name changed, is not modified. Fields come
 * from the type tree, or without one from the hardcoded reader of
 * `Texture2D`, `Cubemap`, `Texture2DArray`, `Texture3D`, `Mesh`, `AudioClip`
 * and `VideoClip`. In a file without type trees the streamed data of
 * `CubemapArray` is neither compared nor counted in `sizeDelta`.
 *
 * Entries are the removed and modified assets in `oldEnv`'s object order, then
 * the added ones in `newEnv`'s. Both envs stay usable; nothing is copied.
 *
 * @example
 * for (const e of diff(load(oldFiles), load(newFiles))) {
 *   console.log(e.change, e.type, e.path ?? `${e.file}/${e.pathId}`, e.sizeDelta, e.fields);
 * }
 *
 * @example
 * // Go on past an asset that cannot be compared, and say which it was.
 * diff(oldEnv, newEnv, {
 *   onError: ({ where, error }) => console.warn(where.file, where.pathId, error.message),
 * });
 *
 * @param oldEnv the earlier build, made by `load()`
 * @param newEnv the later build, made by `load()`
 * @param options `onError`
 * @returns the differences, see {@link DiffEntry}
 * @throws {ResourceNotFoundError} when an object's streamed data is in a
 *   resource file that was not loaded
 * @throws {UnsupportedError} / {CorruptError} as `Env.objects`,
 *   `Env.readResource`, `readTypeTree` and the class readers named above throw
 *   for an object they compare. The message of these errors names the asset's
 *   file, class and path id. Under `onError: "skip"` or a function, they throw
 *   only for what is not one asset's own: a SerializedFile that does not
 *   parse (unless its env was loaded with `onError`), or an `AssetBundle`
 *   object that cannot be read, which leaves the container paths of the whole
 *   build unknown
 * @throws {TypeError} for an `onError` that is not `"throw"`, `"skip"` or a function
 */
export function diff(oldEnv: Env, newEnv: Env, options: DiffOptions = {}): DiffEntry[] {
  const report = failureReporter(options.onError, "diff");
  const olds = [...oldEnv.assets()];
  const news = [...newEnv.assets()];
  const pairs = new Map<Asset, Asset>();
  const matched = new Set<Asset>();
  const pair = (keyOf: (asset: Asset) => string | undefined): void => {
    const candidates = new Map<string, Asset[]>();
    for (const asset of news) {
      const key = matched.has(asset) ? undefined : keyOf(asset);
      if (key === undefined) continue;
      const list = candidates.get(key);
      if (list) list.push(asset);
      else candidates.set(key, [asset]);
    }
    for (const asset of olds) {
      const key = pairs.has(asset) ? undefined : keyOf(asset);
      const found = key === undefined ? undefined : candidates.get(key)?.shift();
      if (!found) continue;
      pairs.set(asset, found);
      matched.add(found);
    }
  };
  /** The assets whose name cannot be read, reported with the pair they end up in. */
  const unnamed = new Map<Asset, AssetFailure>();
  pair((a) => {
    // Outside the `try`: a path that cannot be read is no single asset's failure.
    const path = a.path;
    if (path === undefined) return undefined;
    try {
      return `${path}\0${a.classId}\0${nameOf(a)}`;
    } catch (error) {
      if (!(error instanceof AssetFailure)) throw error;
      if (!report) throw error.error;
      unnamed.set(a, error);
      return undefined;
    }
  });
  const oldBundles = bundleNames(oldEnv, olds);
  const newBundles = bundleNames(newEnv, news);
  pair((a) => {
    const files = a.env === oldEnv ? oldBundles : newBundles;
    const bundle = files.get(fileId(a.env, a));
    return `${bundle === undefined ? `f${a.file}` : `b${bundle}`}\0${a.classId}\0${a.pathId}`;
  });

  const out: DiffEntry[] = [];
  /** List what differs between two matched assets, or an asset only one build has. */
  const add = (before: Asset | undefined, after: Asset | undefined): void => {
    const unread = (before && unnamed.get(before)) ?? (after && unnamed.get(after));
    if (unread) throw unread;
    if (before && after) {
      const change = compare(before, after);
      if (change) out.push(entry("modified", before, after, change.sizeDelta, change.fields));
      return;
    }
    const only = (before ?? after)!;
    const size = reading(only, () => sizeOf(only, streamedOnly(only)));
    out.push(entry(before ? "removed" : "added", before, after, before ? -size : size, undefined));
  };
  const tryAdd = (before: Asset | undefined, after: Asset | undefined): void => {
    let failure: AssetFailure;
    try {
      add(before, after);
      return;
    } catch (error) {
      if (!(error instanceof AssetFailure)) throw error;
      failure = error;
    }
    if (!report) throw failure.error;
    report({ where: whereOf(failure.asset), error: failure.error });
  };
  for (const before of olds) tryAdd(before, pairs.get(before));
  for (const after of news) if (!matched.has(after)) tryAdd(undefined, after);
  return out;
}

/** {@link inContext} for `asset`, throwing an {@link AssetFailure} with the error. */
function reading<T>(asset: Asset, read: () => T): T {
  try {
    return inContext(sourceOf(asset.env, asset.reader) ?? asset.file, asset.reader, read);
  } catch (error) {
    throw new AssetFailure(asset, error as Error);
  }
}

/** `asset.name`, which names the asset in its errors itself, throwing an {@link AssetFailure}. */
function nameOf(asset: Asset): string {
  try {
    return asset.name;
  } catch (error) {
    throw new AssetFailure(asset, error as Error);
  }
}

/** The {@link FailureWhere} of an asset. */
function whereOf(asset: Asset): FailureWhere {
  const where: FailureWhere = { file: asset.file, pathId: asset.pathId };
  const source = sourceOf(asset.env, asset.reader);
  const suffix = `: ${asset.file}`;
  if (source?.endsWith(suffix)) where.container = source.slice(0, -suffix.length);
  return where;
}

function entry(
  change: DiffEntry["change"],
  before: Asset | undefined,
  after: Asset | undefined,
  sizeDelta: number,
  fields: string[] | undefined,
): DiffEntry {
  const a = (after ?? before)!;
  const out: DiffEntry = {
    change,
    type: a.typeName,
    path: a.path,
    name: nameOf(a),
    file: a.file,
    pathId: a.pathId,
    before,
    after,
    sizeDelta,
  };
  if (fields) out.fields = fields;
  return out;
}

/** A SerializedFile of an env: its container and its name. */
function fileId(env: Env, asset: Asset): string {
  return `${containerOf(env, asset.reader)}\0${asset.file}`;
}

/** Each SerializedFile holding a named `AssetBundle` object, to that name. */
function bundleNames(env: Env, assets: readonly Asset[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const asset of assets) {
    if (asset.type !== "AssetBundle") continue;
    const name = asset.data.assetBundleName;
    if (name) out.set(fileId(env, asset), name);
  }
  return out;
}

/** What differs between two matched assets, or `undefined` when nothing does. */
function compare(
  before: Asset,
  after: Asset,
): { sizeDelta: number; fields?: string[] } | undefined {
  const a = before.reader;
  const b = after.reader;
  const sameBytes = bytesEqual(
    reading(before, () => objectBytes(a)),
    reading(after, () => objectBytes(b)),
  );
  const fieldsOf = sameBytes ? streamedOnly : parse;
  const pa = reading(before, () => fieldsOf(before));
  const pb = reading(after, () => fieldsOf(after));
  const sizeA = reading(before, () => sizeOf(before, pa));
  const sizeDelta = reading(after, () => sizeOf(after, pb)) - sizeA;
  // Equal bytes and no streamed data to read on one side: nothing else to compare.
  if (sameBytes && (pa === undefined || pb === undefined)) return undefined;
  if (pa === undefined || pb === undefined) {
    // Bytes differ and at least one side has no fields to compare.
    return { sizeDelta };
  }
  const names = [...Object.keys(pa.values)];
  for (const key of Object.keys(pb.values)) if (!hasOwn(pa.values, key)) names.push(key);
  const fields = names.filter((key) => {
    const streamA = pa.streams.includes(key);
    const streamB = pb.streams.includes(key);
    if (streamA || streamB) {
      if (!streamA || !streamB) return true;
      return !bytesEqual(
        reading(before, () => streamed(before, pa.values[key])),
        reading(after, () => streamed(after, pb.values[key])),
      );
    }
    const both = hasOwn(pa.values, key) && hasOwn(pb.values, key);
    return !(both && same(pa.values[key], pb.values[key]));
  });
  // Only streamed data can make different bytes the same asset: its offset and
  // resource file name change with the build, not with the asset.
  const streams = pa.streams.length > 0 || pb.streams.length > 0;
  if (fields.length === 0 && (sameBytes || streams)) return undefined;
  return pa.typeTree && pb.typeTree ? { sizeDelta, fields } : { sizeDelta };
}

/** `Object.hasOwn` (ES2022): a field may have the name of an `Object.prototype` member. */
function hasOwn(values: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(values, key);
}

/** {@link parse}, for an object that has streamed data; `undefined` for one that cannot. */
function streamedOnly(asset: Asset): Parsed | undefined {
  const nodes = typeTreeOf(asset.reader)?.nodes;
  const streams = nodes
    ? nodes.some((n) => n.level === 1 && isStreamType(n.type))
    : STREAM_READERS.has(asset.classId);
  return streams ? parse(asset) : undefined;
}

/**
 * The object's top-level fields, from its type tree or, for a class in
 * {@link STREAM_READERS}, its hardcoded reader; `undefined` without either.
 */
function parse(asset: Asset): Parsed | undefined {
  const reader = asset.reader;
  const nodes = typeTreeOf(reader)?.nodes;
  if (nodes) {
    const streams = nodes.filter((n) => n.level === 1 && isStreamType(n.type)).map((n) => n.name);
    return { values: readTypeTree(reader), streams, typeTree: true };
  }
  const known = STREAM_READERS.get(asset.classId);
  if (!known) return undefined;
  const [read, field] = known;
  const values = read(reader) as Record<string, unknown>;
  return { values, streams: field in values ? [field] : [], typeTree: false };
}

function isStreamType(type: string): boolean {
  return type === "StreamingInfo" || type === "StreamedResource";
}

/** The object's data plus its streamed data, in bytes. */
function sizeOf(asset: Asset, parsed: Parsed | undefined): number {
  let size = asset.byteSize;
  for (const key of parsed?.streams ?? []) size += toRef(parsed!.values[key])?.size ?? 0;
  return size;
}

/** The bytes a streamed-data field names, or an empty array when the data is inline. */
function streamed(asset: Asset, value: unknown): Uint8Array {
  const ref = toRef(value);
  return ref ? asset.env.readResource(ref, asset.reader) : new Uint8Array(0);
}

/**
 * A `StreamingInfo` (`offset`, `size`, `path`) or `StreamedResource`
 * (`m_Source`, `m_Offset`, `m_Size`) as a {@link ResourceRef}; `undefined`
 * when it names no file or no bytes.
 */
function toRef(value: unknown): ResourceRef | undefined {
  const v = value as Record<string, unknown>;
  const path = v.path ?? v.m_Source;
  const size = toNumber(v.size ?? v.m_Size);
  if (typeof path !== "string" || path === "" || size === 0) return undefined;
  return { path, offset: toNumber(v.offset ?? v.m_Offset), size };
}

function toNumber(value: unknown): number {
  const n = typeof value === "bigint" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) {
    throw new CorruptError(
      `streamed data offset or size ${String(value)} is not a byte count below 2^53`,
    );
  }
  return n;
}

/** The object's data, a view into its file (R7). */
function objectBytes(reader: ObjectReader): Uint8Array {
  const saved = reader.position;
  reader.position = 0;
  const bytes = reader.readBytes(reader.length);
  reader.position = saved;
  return bytes;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Deep equality of two read values; NaN equals NaN, 0 does not equal -0. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  // Bytes by content, not by class: views into a `Buffer` are `Buffer`s.
  if (isUint8Array(a) && isUint8Array(b)) return bytesEqual(a, b);
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b) || a.constructor !== b.constructor) {
      return false;
    }
    const x = a as unknown as ArrayLike<unknown>;
    const y = b as unknown as ArrayLike<unknown>;
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (!Object.is(x[i], y[i])) return false;
    return true;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  return ka.every((key, i) => key === kb[i] && same(ra[key], rb[key]));
}
