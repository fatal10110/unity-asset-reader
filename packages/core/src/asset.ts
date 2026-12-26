import { readGameObjectName } from "./classes/GameObject.js";
import { readMonoBehaviour } from "./classes/MonoBehaviour.js";
import { readNamedObject } from "./classes/NamedObject.js";
import { readShader } from "./classes/Shader.js";
import { CorruptError, UnsupportedError } from "./errors.js";
import type { PPtr, PPtrResolution } from "./classes/PPtr.js";
import type { Env } from "./env.js";
import { classReaderName, readAssetData, type AssetDataMap } from "./classes/registry.js";
import { ClassID, classIdName } from "./serialized/ClassID.js";
import type { ObjectReader } from "./serialized/ObjectReader.js";
import { readTypeTreeName, type TypeTreeObject } from "./serialized/TypeTreeReader.js";

export type { AssetDataMap } from "./classes/registry.js";

/**
 * The class name of an asset whose class has a hardcoded reader: a key of
 * {@link AssetDataMap}.
 */
export type KnownAssetType = keyof AssetDataMap;

/**
 * An asset's {@link Asset.type}: the class name for a class with a hardcoded
 * reader, and `"Other"` for every other class, whose name is in
 * {@link Asset.typeName}.
 *
 * `"Other"` rather than the class name typed as `string`: a union member whose
 * discriminant is `string` matches every `case`, so `switch (asset.type)` would
 * no longer narrow `data`.
 */
export type AssetType = KnownAssetType | "Other";

/** The fields every {@link Asset} has, for one `type` and its `data`. */
interface AssetOf<T extends AssetType, D> {
  /** Discriminant: narrows {@link data} (see {@link AssetType}). */
  readonly type: T;
  /**
   * The class name (`classIdName(classId)`), for every class, or
   * `"class <id>"` for a class id this library does not name.
   */
  readonly typeName: string;
  /** Unity class id (`ClassID`), the number the file holds. */
  readonly classId: number;
  /**
   * `m_Name`, or `""` when the class has none or it cannot be read without
   * its type tree (see {@link Env.assets}). For a `Shader`, its parsed
   * form's name (`m_ParsedForm.m_Name`, `"UAR/ShaderFixture"`), by
   * AssetStudio's `Shader.Name` formula: Unity leaves its `m_Name` empty.
   * That reads the whole object; a Shader its reader refuses or cannot fit
   * (before Unity 2019.1, a stripped file outside format 21, an editor file,
   * a layout past 6000.6) keeps its `m_Name`, usually `""`. Without a type
   * tree a `GameObject` is named from its header, and `""` where its reader
   * refuses it (the same versions and editor files). Read on first access
   * and kept; {@link reader} stays at the position it was at.
   */
  readonly name: string;
  /**
   * The asset's path in the editor project, as an `AssetBundle` object's
   * `m_Container` lists it (`"assets/ui/icon.png"`, lower-cased by Unity), or
   * `undefined` when no container entry points at it. Read on first access of
   * any asset's `path` or of `Env.get`, from every `AssetBundle` loaded.
   */
  readonly path: string | undefined;
  /** Object id within its file (D9). */
  readonly pathId: bigint;
  /** Name of the SerializedFile holding it: a bundle node (`"CAB-<hash>"`) or a loose file. */
  readonly file: string;
  /** Size of the object's data in bytes. */
  readonly byteSize: number;
  /**
   * The object's data, typed by {@link type}: for a class with a hardcoded
   * reader, what `reader.read()` returns under camelCase names without the
   * `m_` prefix ({@link AssetDataMap}; each field's JSDoc names its Unity
   * field), and for `"Other"` the `readTypeTree()` result, under Unity's
   * names. Read on first access and kept until {@link release}; a failed read
   * is not kept, and throws again on the next access.
   *
   * Treat it as read-only: every access returns this one object, so a change
   * to it shows in all of them. {@link release} gives a fresh one. Its byte
   * arrays are views into the loaded file, so writing into one changes the
   * file's bytes, which `release` does not undo: copy it first.
   */
  readonly data: D;
  /** The low-level reader, for `readTypeTree()`, `Env.resolve` and `Env.readResource`. */
  readonly reader: ObjectReader;
  /**
   * The env that loaded it, whose `resolve` and `readResource` take its
   * {@link reader}: what a free function over assets needs to follow the
   * asset's pointers (a Sprite's texture, #185).
   */
  readonly env: Env;
  /**
   * Drop the kept {@link data}, so that its memory can be freed while the env
   * is in use; the next access of `data` reads the object again, into a new
   * object. What `data` returned before stays valid. `name` and `path` stay
   * kept. Without kept `data` it does nothing.
   */
  release(): void;
}

/**
 * One object of an {@link Env}, as `env.assets()` yields it: plain data with a
 * discriminant, {@link AssetOf.type}. A `switch (asset.type)` narrows
 * `data` to that class's shape ({@link AssetDataMap}), and to
 * `TypeTreeObject` for `"Other"`.
 *
 * Its one method, {@link AssetOf.release}, frees memory: what an asset can be
 * turned into is a free function taking it.
 *
 * @typeParam T the types to narrow to, all of them by default
 */
export type Asset<T extends AssetType = AssetType> = T extends KnownAssetType
  ? AssetOf<T, AssetDataMap[T]>
  : AssetOf<"Other", TypeTreeObject>;

/**
 * Classes whose data starts with the `NamedObject` header, so `m_Name` can be
 * read without a type tree: those AssetStudio derives from `NamedObject`
 * (its `Classes/`), and `AssetBundleManifest`, whose type tree starts with
 * `m_Name` too. `readName` says how the other classes are named without a
 * type tree.
 */
const NAMED_CLASSES: ReadonlySet<number> = new Set([
  ClassID.AnimationClip,
  ClassID.AnimatorController,
  ClassID.AnimatorOverrideController,
  ClassID.AssetBundle,
  ClassID.AssetBundleManifest,
  ClassID.AudioClip,
  ClassID.Avatar,
  ClassID.Cubemap,
  ClassID.CubemapArray,
  ClassID.Font,
  ClassID.Material,
  ClassID.Mesh,
  ClassID.MonoScript,
  ClassID.MovieTexture,
  ClassID.Shader,
  ClassID.Sprite,
  ClassID.SpriteAtlas,
  ClassID.TextAsset,
  ClassID.Texture2D,
  ClassID.Texture2DArray,
  ClassID.Texture3D,
  ClassID.VideoClip,
]);

/** Where each asset's container path comes from, built by {@link indexContainers}. */
export interface ContainerIndex {
  /** Asset to its first container path. */
  pathOf: Map<ObjectReader, string>;
  /** Lower-cased container path to the first asset listed under it. */
  byPath: Map<string, ObjectReader>;
}

/** The {@link Asset.type} of an object, without building its {@link Asset}. Internal. */
export function assetType(reader: ObjectReader): AssetType {
  return classReaderName(reader.type) ?? "Other";
}

/**
 * Build the {@link Asset} of one object. Internal: the env builds an object's
 * once, when it is first asked for.
 *
 * @param reader the object
 * @param source the containers the object's file was found under, outermost
 *   first, then the file, for error messages
 * @param containers the env's container index, built on first call
 * @param env the env building it
 */
export function makeAsset(
  reader: ObjectReader,
  source: string,
  containers: () => ContainerIndex,
  env: Env,
): Asset {
  const typeName = classIdName(reader.type) ?? `class ${reader.type}`;
  let name: string | undefined;
  let data: unknown;
  let read = false;
  const asset = {
    type: assetType(reader),
    typeName,
    classId: reader.type,
    get name(): string {
      if (name === undefined) {
        // The caller may be reading through `reader` too: leave it where it was.
        const at = reader.position;
        try {
          name = inContext(source, reader, () => readName(reader));
        } finally {
          reader.position = at;
        }
      }
      return name;
    },
    get path(): string | undefined {
      return containers().pathOf.get(reader);
    },
    pathId: reader.pathId,
    file: reader.fileName,
    byteSize: reader.byteSize,
    get data(): unknown {
      if (!read) {
        data = inContext(source, reader, () => readAssetData(reader));
        read = true;
      }
      return data;
    },
    reader,
    env,
    release(): void {
      data = undefined;
      read = false;
    },
  };
  // `type` and `data` are paired by `classReaderName` and `readAssetData`,
  // which dispatch on the same list (`CLASS_READERS`).
  return asset as Asset;
}

/**
 * `m_Name` as cheaply as the object allows: through the type tree as far as
 * `m_Name`; without one, the `NamedObject` header, a `MonoBehaviour`'s or a
 * `GameObject`'s header (`""` for a GameObject its reader refuses); otherwise
 * `""`. A `Shader` is named by its parsed form.
 */
function readName(reader: ObjectReader): string {
  if (reader.type === ClassID.Shader) {
    // Upstream's `Shader.Name` (`m_ParsedForm?.m_Name ?? m_Name`): Unity 5.5+
    // writes an empty `m_Name` and the name into the parsed form (#244). A
    // shader `readShader` cannot read falls back to `m_Name` below, so `name`
    // throws only where reading `m_Name` does; `data` still reports it.
    try {
      return readShader(reader).m_ParsedForm.m_Name;
    } catch (error) {
      if (!(error instanceof UnsupportedError || error instanceof CorruptError)) throw error;
    }
  }
  const nodes = reader.serializedType?.nodes;
  if (nodes && nodes.length > 0) return readTypeTreeName(reader) ?? "";
  if (NAMED_CLASSES.has(reader.type)) return readNamedObject(reader).m_Name;
  if (reader.type === ClassID.MonoBehaviour) return readMonoBehaviour(reader).m_Name;
  if (reader.type === ClassID.GameObject) {
    // A GameObject the reader refuses (before Unity 2019.1, an unknown version
    // outside formats 18-21 or whose header does not fit 2019's, an editor
    // file) is named "", as before #308; a corrupt one still throws.
    try {
      return readGameObjectName(reader);
    } catch (error) {
      if (!(error instanceof UnsupportedError)) throw error;
    }
  }
  return "";
}

/**
 * Map every `m_Container` (`container`) entry of every `AssetBundle` object to the asset it
 * points at (upstream's `AssetBundle` container handling, UnityPy's
 * `env.container`). An asset listed under several paths gets the first; a
 * path listing several assets (a texture and its sprite) gives the first;
 * both in `env.objects` order, then `m_Container` order. An entry whose
 * pointer does not resolve (a bundle that is not loaded) is skipped.
 *
 * @param bundles the env's `AssetBundle` assets, in `env.objects` order
 * @param resolve the env's `resolve`
 * @param skip called with each `AssetBundle` object that cannot be read and
 *   the error, its entries then being left out; without it the first one throws
 * @throws what reading an `AssetBundle` throws, with its file and path id,
 *   unless `skip` is given; what `skip` throws
 */
export function indexContainers(
  bundles: Iterable<Asset<"AssetBundle">>,
  resolve: (pptr: PPtr, from: ObjectReader) => PPtrResolution,
  skip?: (bundle: ObjectReader, error: unknown) => void,
): ContainerIndex {
  const pathOf = new Map<ObjectReader, string>();
  const byPath = new Map<string, ObjectReader>();
  for (const bundle of bundles) {
    let container;
    try {
      container = bundle.data.container;
    } catch (error) {
      if (!skip) throw error;
      skip(bundle.reader, error);
      continue;
    }
    for (const [path, info] of container) {
      const target = resolve(info.asset, bundle.reader);
      if (target.status !== "found") continue;
      if (!pathOf.has(target.object)) pathOf.set(target.object, path);
      const key = path.toLowerCase();
      if (!byPath.has(key)) byPath.set(key, target.object);
    }
  }
  return { pathOf, byPath };
}

/**
 * Run `read`, prefixing any error's message with where the object is: its
 * file (after the containers it came out of), class and path id. The error
 * is edited in place and rethrown, so its class and fields survive, as
 * `load()` does with its own errors. Internal: not exported from the package.
 * Not for {@link Asset.name} and {@link Asset.data}, which do it themselves.
 *
 * @param source as {@link makeAsset} takes it
 * @param reader the object `read` reads
 */
export function inContext<T>(source: string, reader: ObjectReader, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof Error) {
      const typeName = classIdName(reader.type) ?? `class ${reader.type}`;
      error.message = `${source}: ${typeName} ${reader.pathId}: ${error.message}`;
    }
    throw error;
  }
}
