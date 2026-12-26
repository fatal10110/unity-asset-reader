// Ported from AssetStudio/AssetsManager.cs (MIT, © Perfare / RazTools / Razviar)
// Ported from AssetStudio/ResourceReader.cs (MIT, © Perfare / RazTools / Razviar)

import {
  assetType,
  indexContainers,
  makeAsset,
  type Asset,
  type AssetType,
  type ContainerIndex,
} from "./asset.js";
import { readBundleWithin, type BundleHeader, type StreamFile } from "./bundle/BundleFile.js";
import {
  detectContainer,
  detectFileType,
  isResourceFileName,
  type FileType,
} from "./bundle/detect.js";
import { readWebFile } from "./bundle/WebFile.js";
import { resolvePPtr, type PPtr, type PPtrResolution } from "./classes/PPtr.js";
import { readLimitOption, spend, type Budget } from "./codec/budget.js";
import { unshared } from "./codec/inflate.js";
import {
  CorruptError,
  ResourceNotFoundError,
  UnsupportedError,
  failureReporter,
  type Failure,
  type FailureWhere,
  type OnError,
} from "./errors.js";
import { SerializedFileFormatVersion as V } from "./serialized/FormatVersion.js";
import { ObjectReader, setResourceReader } from "./serialized/ObjectReader.js";
import {
  STRIPPED_VERSION,
  baseName,
  readSerializedFileWithin,
  setUnityVersion,
  type SerializedFile,
} from "./serialized/SerializedFile.js";
import type { CopiedNodes } from "./serialized/TypeTree.js";
import {
  readTypeTreesOption,
  supplyTypeTrees,
  type TypeTreeNodeData,
} from "./serialized/supplied.js";

/**
 * How deep containers may nest before the input is refused.
 *
 * Every level costs real bytes, so a well-formed bundle terminates long before
 * this; the cap only stops a crafted file from recursing until the stack goes.
 * Upstream has no equivalent because it never recurses into a bundle node.
 */
export const MAX_DEPTH = 16;

/**
 * The types a file inside a container, or an input named like a resource file,
 * may be opened as: the ones Unity writes a signature for. Everything else
 * detection decides by a magic number.
 */
const SIGNED_CONTAINERS: readonly FileType[] = [
  "UnityFS",
  "UnityWeb",
  "UnityRaw",
  "UnityWebData",
  "UnityArchive",
];

/** One file handed to {@link load}, with its name. */
export interface LoadInput {
  /**
   * File name, used as the path of anything that is not a container, and in
   * error messages.
   *
   * A loose file (not a bundle) needs its real name: a `.resS` / `.resource`
   * sidecar is found by it, and so is a SerializedFile that another file's
   * pointers name (`sharedassets0.assets`). A bundle's own name only shows up
   * in messages; the files inside it carry their own.
   */
  name: string;
  /** Whole file bytes. */
  data: Uint8Array | ArrayBuffer;
  /**
   * How many bytes the caller already unpacked to get {@link data}, 0 by
   * default: the size of every gzip layer it inflated, `data` itself included.
   * They count against {@link LoadOptions.maxDecompressedBytes} (#428).
   */
  unpackedBytes?: number;
}

/**
 * One input of {@link load}: the file's bytes, or the bytes with a name
 * ({@link LoadInput}), which may be left out. A file without a name is called
 * `"input <index>"` after its place in the inputs; see {@link LoadInput.name}
 * for when the real name matters.
 */
export type LoadSource =
  | Uint8Array
  | ArrayBuffer
  | LoadInput
  | { name?: string; data: Uint8Array | ArrayBuffer; unpackedBytes?: number };

/** Options of {@link load}, also accepted by `open()`. */
export interface LoadOptions {
  /**
   * Editor version to use when a file records none or has a stripped version
   * (`"0.0.0"`), and its enclosing bundle supplies no usable revision.
   * Recorded versions and usable bundle revisions always take precedence.
   * Use a version such as `"2019.4.41f2"`; `"0.0.0"` is not an editor version.
   */
  unityVersion?: string;
  /**
   * Type trees for the `MonoBehaviour`s of files built without them
   * (`DisableWriteTypeTree`, as most player builds are), so `asset.data`,
   * `obj.read()` and `obj.readTypeTree()` read the script's own fields too
   * (#339). Produce them elsewhere, from the game's assemblies (UnityPy's
   * `TypeTreeGenerator`, for one); this library does not read assemblies.
   *
   * Keyed by script, in one of two forms:
   * - `"<m_AssemblyName>:<m_Namespace>.<m_ClassName>"` of the `MonoScript` the
   *   object's `m_Script` points at, e.g.
   *   `"Assembly-CSharp.dll:Game.ItemDatabase"`; `"<m_AssemblyName>:<m_ClassName>"`
   *   in the global namespace. The assembly name is the MonoScript's own
   *   (`"Assembly-CSharp"` without `.dll` from Unity 6).
   * - the script id of the object's type entry (`SerializedType.scriptId`) as
   *   32 hex digits, its bytes in file order, for when that MonoScript is not
   *   loaded or cannot be read.
   *
   * An object is read with its file's own type tree when it has one, else the
   * tree of its script's key, else the tree of its script id, else its header
   * only. A supplied tree must consume exactly the object's bytes, or reading
   * throws `CorruptError` naming the script, and it cannot reach
   * `[SerializeReference]` data (`UnsupportedError`): those types' trees are
   * stripped too.
   */
  typeTrees?: Readonly<Record<string, readonly TypeTreeNodeData[]>>;
  /**
   * The most bytes one input may unpack to, 2147483647 by default (#374).
   * Pass a lower one for files you do not trust: a bundle of a hundred bytes
   * can declare gigabytes, and unpacking them blocks the thread.
   *
   * Counted per input, over everything unpacked from it: every gzip layer
   * `open()` inflates, and every bundle, nested ones included, compressed or
   * stored. What the caller unpacked itself counts when it says so
   * ({@link LoadInput.unpackedBytes}). There is no limit on several inputs
   * together. A size a file declares is checked before it is allocated.
   *
   * Bytes that are not unpacked do not count: the input itself, and what
   * parsing makes of the files. Three things throw a `CorruptError` whatever
   * the limit is (#486, #496): files of one bundle or `UnityWebData` container
   * that overlap, type tree strings that together take more than 8 times their
   * string buffer, and objects that share bytes and together take more than 8
   * times their file. `asset.data` throws one for an object that would bring
   * the values its file's objects hold beyond 4 per byte of their own to more
   * than 4 per byte of the file (#510), or all they hold to more than 8 per
   * byte of the file (#519).
   *
   * A higher limit lets nested containers add up to more; one bundle still
   * unpacks to at most 2147483647 bytes.
   */
  maxDecompressedBytes?: number;
  /**
   * What to do with a file that cannot be read (#383), an input or a file in
   * one, and with an `AssetBundle` object that cannot be (#433). `"throw"` by
   * default. `"skip"` and a function leave it out, keep it in
   * {@link Env.errors} and go on with the others, `where` holding its `file`
   * and `container`, and the `pathId` of an object.
   *
   * - An input or a nested container that cannot be fetched, inflated or
   *   unpacked, or that unpacks to more than {@link maxDecompressedBytes}, is
   *   not in {@link Env.files}. It is reported before the call returns, once
   *   every input was tried, in input order.
   * - A SerializedFile that does not parse stays in {@link Env.files}, its
   *   objects missing from {@link Env.objects}. It is reported at the first
   *   access that parses the SerializedFiles (`objects`, `errors`, `assets()`,
   *   ...), so the function must not make one itself. What it throws comes out
   *   of that access, and the next one parses and reports them all again.
   * - An `AssetBundle` object that cannot be read stays in
   *   {@link Env.objects}, but {@link Env.get} and `asset.path` do without the
   *   container paths it lists: `path` is `undefined` for an asset no other
   *   `AssetBundle` lists. It is reported once, at the first `get()`, `path`
   *   or {@link Env.errors}, which read these objects, so the function must
   *   not call those either. What it throws comes out of that access, and the
   *   next one reads and reports these objects again.
   *
   * A bad argument throws in every mode. So does reading one object
   * (`asset.data`, `obj.read()`), an `AssetBundle` left out here included; what
   * that throws is not added to {@link Env.errors}.
   */
  onError?: OnError;
}

/** One unpacked file, as {@link Env.files} yields it. */
export interface LoadedFile {
  /**
   * Node path inside its container (`"CAB-1234"`, `"CAB-1234.resS"`), or the
   * input's own `name` when it was not packed in anything.
   *
   * The name a container records is returned as it is, unchecked: in a crafted
   * file it can hold `../`, a drive letter or be absolute. Check or replace it
   * before you use it as a path on disk; the README has an example.
   */
  path: string;
  /**
   * File bytes. For anything unpacked from a bundle this is a view into the
   * decompressed blocks (R7), so writing through it writes through to its
   * siblings and it keeps the whole block buffer alive; copy it if you need
   * either avoided.
   */
  data: Uint8Array;
}

/**
 * Where an object's bulk data lives outside the object: a byte range of a
 * resource file. This is the shape of Unity's `StreamingInfo` (Texture2D's
 * `m_StreamData`); other classes name the same three fields differently
 * (AudioClip's `m_Resource` has `m_Source`, `m_Offset`, `m_Size`).
 *
 * The `StreamingInfo` the Texture2D reader returns (#29) is structurally the
 * same type and can be passed as it is.
 */
export interface ResourceRef {
  /**
   * The resource file, as Unity writes it: `archive:/CAB-<hash>/CAB-<hash>.resS`
   * in a bundle, `sharedassets0.assets.resS` or `sharedassets0.resource` in a
   * player build. Only the last path component is matched.
   */
  path: string;
  /**
   * Byte offset into that file. A `number` (D9): a caller holding the 64-bit
   * field as a `bigint` converts it, refusing 2^53 and above.
   */
  offset: number;
  /** Byte count. */
  size: number;
}

/** Everything {@link load} was given, unpacked. */
export interface Env {
  /**
   * Every unpacked file, in the order its input was passed and, within an
   * input, in container order.
   *
   * Paths are not unique - two bundles can hold a node of the same name, and
   * nothing here drops or renames either. {@link readResource} says which one a
   * `.resS` reference means.
   *
   * They come from the file, so do not write to them on disk unchecked: a
   * crafted one can lead outside your folder. See {@link LoadedFile.path}.
   */
  files: LoadedFile[];
  /**
   * Everything left out under {@link LoadOptions.onError}: the files that
   * could not be read or unpacked in input order, then the SerializedFiles
   * that do not parse, in file order, then the `AssetBundle` objects that
   * cannot be read, in {@link objects} order. Empty under `"throw"`.
   *
   * The list is complete whenever it is read: the first read parses the
   * SerializedFiles as {@link objects} does and, unless `onError` is
   * `"throw"`, reads every `AssetBundle` object as {@link get} does.
   *
   * @throws {UnsupportedError} / {CorruptError} as {@link objects} does
   */
  readonly errors: Failure[];
  /**
   * Every object of every SerializedFile in {@link files}, in file order and,
   * within a file, in object table order.
   *
   * A SerializedFile below format 7 does not record the editor that wrote it;
   * when it is a node of a bundle, its objects' `version` is the bundle's
   * `unityRevision`, as upstream does, then the caller's
   * {@link LoadOptions.unityVersion}, and `[0, 0, 0, 0]` without either. A
   * SerializedFile whose version was stripped at build time (`"0.0.0"`) takes
   * the `unityRevision` of the bundle it is a node of, too, and keeps
   * the caller's {@link LoadOptions.unityVersion} when there is none, or
   * `[0, 0, 0, 0]` without either - editors write `"0.0.0"` in the header
   * of a stripped bundle as well. Its objects stay readable; a class reader
   * that branches on `version` has to refuse `[0, 0, 0, 0]` with
   * `UnsupportedError` rather than guess.
   *
   * The SerializedFiles are parsed on the first access of this, of
   * {@link resolve} or of {@link readResource}, not by {@link load}, so a file
   * this library cannot parse never costs a caller who only unpacks. The
   * result is kept; a failed parse is not, and throws again on the next access.
   *
   * With {@link LoadOptions.onError} `"skip"` or a function, a SerializedFile
   * that does not parse is in {@link errors} instead of throwing, here and in
   * everything below that parses them.
   *
   * The same array on every access, and the caller's: reordering or emptying it
   * does not change what {@link assets}, {@link get} and {@link resolve} give.
   * Functions of other packages that go through `env.objects` do see the change.
   *
   * @throws {UnsupportedError} for a SerializedFile format version this library
   *   does not read, its message naming the containers the file was found
   *   under, outermost first, then the file
   * @throws {CorruptError} when a SerializedFile's metadata does not hold
   *   together - an object table listing a path id twice included - named the
   *   same way
   */
  readonly objects: ObjectReader[];
  /**
   * Find the object a pointer points at.
   *
   * `m_FileID` 0 means `from`'s own file; anything above picks one of that
   * file's externals, matched to a loaded SerializedFile by file name, ignoring
   * case, like upstream. When several loaded files have that name, the one in
   * the same container as `from`'s file wins and otherwise the first one loaded,
   * the rule {@link readResource} uses for resource files. So with two builds
   * loaded together, a pointer stays in its own build wherever both files sit
   * in one container: one bundle or `UnityWebData` file, or the caller's loose
   * inputs. A pointer into another bundle leaves its container either way, and
   * there the first one loaded wins, as with upstream's `FindIndex`. A bundle
   * inside a `UnityWebData` file (`data.unity3d` in a `.data`) is a container
   * of its own too, apart from the `.data`'s loose files. An ordinary (not
   * scene) AssetBundle holds one SerializedFile, so every external pointer of
   * its objects leaves its container. To keep two builds apart when their
   * pointers cross containers, load each build with its own `load()`.
   *
   * @param pptr the pointer, as a typetree holds it
   * @param from the object whose data the pointer was read from
   * @returns the object, or why there is none; a null or dangling pointer is a
   *   result, never an exception
   * @throws {Error} when `from` is not one of this env's {@link objects}
   * @throws {UnsupportedError} / {CorruptError} as {@link objects} does, since
   *   resolving parses the SerializedFiles too
   */
  resolve(pptr: PPtr, from: ObjectReader): PPtrResolution;
  /**
   * Read an object's bulk data out of the resource file it references (a
   * `.resS` or `.resource` sidecar), as upstream's `ResourceReader` does.
   *
   * The file is found among {@link files} by the last component of
   * `ref.path`, ignoring case, like upstream. When several loaded files have
   * that name, the one in the same container as `from`'s SerializedFile wins -
   * the bundle it is a node of, or the caller's own inputs when it was passed
   * loose - and otherwise the first one loaded, as with upstream's `TryAdd`.
   * So a sidecar passed next to a bundle serves the bundle's objects, and two
   * bundles holding the same `CAB-<hash>.resS` each read their own.
   *
   * An empty `ref.path` means the data is inline in the object; there is no
   * file to read, so it throws {@link ResourceNotFoundError} like any other
   * name that is not loaded.
   *
   * @param ref which bytes, as the object's `StreamingInfo` holds them
   * @param from the object whose data the reference was read from
   * @returns exactly `ref.size` bytes, a view into the resource file (R7), with
   *   the same aliasing as {@link LoadedFile.data}
   * @throws {Error} when `from` is not one of this env's {@link objects}
   * @throws {ResourceNotFoundError} when no loaded file has that name
   * @throws {RangeError} when `ref.offset` or `ref.size` is not a whole number
   *   in 0..2^53, or is a `bigint` (D9)
   * @throws {CorruptError} when the range runs past the end of the file,
   *   naming the file, the range and the file's size
   * @throws {UnsupportedError} / {CorruptError} as {@link objects} does, since
   *   finding `from`'s file parses the SerializedFiles too
   */
  readResource(ref: ResourceRef, from: ObjectReader): Uint8Array;
  /**
   * Every object of {@link objects}, in the same order, as an {@link Asset}:
   * plain data whose `type` narrows its `data`. With `types`, only the assets
   * of those types, and the result type narrowed to them.
   *
   * Iterating reads nothing. An asset's `name`, `path` and `data` are read on
   * first access and kept (`data` until {@link Asset.release}), and each call
   * yields the same asset objects:
   *
   * - `name` reads the type tree only as far as `m_Name`. Without a type tree
   *   it reads the `NamedObject` header of the asset classes (every class with
   *   a hardcoded reader, `Mesh`, `AnimationClip`, `AssetBundleManifest`, ...)
   *   or a `MonoBehaviour`'s or a `GameObject`'s header, and is `""` for any
   *   other class (a `Transform`) and for a `GameObject` its reader refuses
   *   (before Unity 2019.1, an unknown version it cannot fit, an editor
   *   file). A `Shader`'s name is its parsed form's, so
   *   it reads the whole object with `readShader`: about 0.2 ms for the
   *   largest fixture shader's 28 KB parsed form, growing with its size, so
   *   milliseconds for a large game shader, and `data` reads it again. A
   *   Shader that reader refuses or cannot fit falls back to `m_Name` as above.
   * - `path` reads every `AssetBundle` object once, for its `m_Container`.
   *   An asset listed under several paths takes the first one. With
   *   {@link LoadOptions.onError}, one that cannot be read is in
   *   {@link errors} instead of throwing, and the paths it lists are missing.
   * - `data` is `asset.reader.read()`.
   *
   * A failed read throws at the access, with the file (after the containers
   * it came out of), the class and the path id in the message. It is not
   * kept, and throws again on the next access.
   *
   * @param types the types to keep (`"Texture2D"`, `"Other"`, ...); none
   *   keeps every asset
   * @throws {UnsupportedError} / {CorruptError} as {@link objects} does, once
   *   iteration starts
   */
  assets<T extends AssetType = AssetType>(...types: T[]): Generator<Asset<T>, void, undefined>;
  /**
   * The asset a container path names (`"assets/ui/icon.png"`), from the
   * `m_Container` of every loaded `AssetBundle`. Unity stores these paths
   * lower-cased and the lookup ignores case, so the path as the project
   * spells it (`"Assets/UI/Icon.png"`) matches too.
   *
   * A path can list several assets: a texture and the sprite cut from it, or
   * the sub-assets of a model. This returns the first one listed, in
   * {@link objects} order and then `m_Container` order; filter `assets()` by
   * `path` for the rest.
   *
   * @param path the asset's path in the editor project
   * @returns the asset, or `undefined` when no loaded bundle lists the path,
   *   or its entries point into files that are not loaded
   * @throws {UnsupportedError} / {CorruptError} as {@link objects} does, and
   *   what reading an `AssetBundle` throws, with its file and path id. With
   *   {@link LoadOptions.onError}, that object is in {@link errors} instead
   */
  get(path: string): Asset | undefined;
}

/**
 * Where {@link load} found a file: an input, or a file in a container.
 *
 * @internal for the feature packages of this repo, not a contract for applications
 */
export interface SourceFile {
  /** The input's name, or the file's path inside its container. */
  name: string;
  /** Its place among the inputs, or among its container's `files`. */
  index: number;
  /** The container it came out of; `undefined` for an input. */
  container: SourceContainer | undefined;
}

/**
 * A bundle or `UnityWebData` file {@link load} unpacked, with what it takes to
 * write it back.
 *
 * @internal for the feature packages of this repo, not a contract for applications
 */
export interface SourceContainer extends SourceFile {
  /** The number {@link containerOf} gives for the files in it. */
  id: number;
  /** The bundle's header; `undefined` for a `UnityWebData` file. */
  header: BundleHeader | undefined;
  /** Every file in it, those {@link LoadOptions.onError} left out included. */
  files: readonly StreamFile[];
}

/**
 * One parsed SerializedFile of an {@link Env}, as pointer resolution needs it.
 * Internal: not exported from the package.
 */
export interface SerializedFileEntry {
  /** Last component of {@link path}, which is what an external names. */
  name: string;
  /** The file's own path, as {@link LoadedFile.path} has it. */
  path: string;
  file: SerializedFile;
  /** Objects by path id, which are unique within a file. */
  objects: Map<bigint, ObjectReader>;
  /** The container it came out of, for {@link Env.resolve} and {@link Env.readResource}. */
  container: ContainerId;
  /** The containers it was found under, outermost first, then its own path. */
  source: string;
  /** The same as objects, for {@link sourceFileOf}. */
  at: SourceFile;
  /** The file's bytes. */
  data: Uint8Array;
}

/**
 * Which container a file came out of: 0 for the caller's own inputs, then one
 * id per bundle or `UnityWebData` file opened.
 */
type ContainerId = number;

/** A file of {@link Env.files} and where it came from. */
interface KeptFile {
  file: LoadedFile;
  container: ContainerId;
}

/** A file detection called a SerializedFile, kept by {@link load} unparsed. */
interface SerializedCandidate {
  /** The containers it was found under, as {@link ingest} takes them. */
  trail: string;
  at: SourceFile;
  data: Uint8Array;
  /** The input it is or came from. */
  from: OpenedInput;
}

/** What {@link load} collects on its way down. */
interface Collected {
  files: LoadedFile[];
  serialized: SerializedCandidate[];
  /** Every file by lower-cased last path component, in load order. */
  byName: Map<string, KeptFile[]>;
  /** The last {@link ContainerId} handed out. */
  lastContainer: ContainerId;
  /** The files left out so far; `undefined` when a failure throws. */
  failures: Failure[] | undefined;
  /** Whether {@link OpenedInput.onBlock} threw, which ends the call. */
  interrupted: boolean;
}

/** What `open()` knows about one input before {@link loadWithin} gets it. */
export interface OpenedInput {
  /** Holds what the input's gzip layers took. */
  budget: Budget;
  /** Why there are no bytes; the input itself is then ignored. */
  failure?: Failure;
  /**
   * Called after each storage block of a bundle is unpacked: the input itself,
   * or one nested in it. What it throws comes out of the call as it is.
   *
   * @param where the bundle's `file` and `container`
   */
  onBlock?(where: { file: string; container?: string }, done: number, total: number): void;
}

/** The parsed SerializedFiles of an env, indexed for {@link Env.resolve}. */
interface EnvIndex {
  objects: ObjectReader[];
  /** The files in {@link Env.errors}. */
  errors: Failure[];
  sourceOf: Map<ObjectReader, SerializedFileEntry>;
  /** Every entry by lower-cased name, in load order. */
  byName: Map<string, SerializedFileEntry[]>;
}

/** Each env {@link load} made, to its index, for {@link containerOf} and {@link sourceOf}. */
const envIndexes = new WeakMap<Env, () => EnvIndex>();

/**
 * Which container `object` came out of in `env` ({@link ContainerId}): 0 for
 * a SerializedFile the caller passed in itself, else one id per bundle or
 * `UnityWebData` file. Internal: not exported from the package.
 *
 * @param env an env made by {@link load}
 * @param object one of `env.objects`
 * @returns its container id, or `undefined` when `env` was not made by
 *   {@link load} or did not load `object`
 */
export function containerOf(env: Env, object: ObjectReader): number | undefined {
  return envIndexes.get(env)?.().sourceOf.get(object)?.container;
}

/**
 * Where `object`'s file was found in `env`, as error messages have it: the
 * containers it came out of, outermost first, then the file, joined by `": "`.
 * Internal: not exported from the package.
 *
 * @param env an env made by {@link load}
 * @param object one of `env.objects`
 * @returns `undefined` when `env` was not made by {@link load} or did not
 *   load `object`
 */
export function sourceOf(env: Env, object: ObjectReader): string | undefined {
  return envIndexes.get(env)?.().sourceOf.get(object)?.source;
}

/**
 * The SerializedFile `object` is in, and where `env` found that file.
 *
 * @internal for the feature packages of this repo, not a contract for applications
 * @param env an env made by {@link load}
 * @param object one of `env.objects`
 * @returns the file's place, the same object for every object of the file, and
 *   its bytes; `undefined` when `env` was not made by {@link load} or did not
 *   load `object`
 */
export function sourceFileOf(
  env: Env,
  object: ObjectReader,
): { at: SourceFile; data: Uint8Array } | undefined {
  return envIndexes.get(env)?.().sourceOf.get(object);
}

/**
 * Unpack Unity files into their contents, and give access to the objects of
 * every SerializedFile among them.
 *
 * Each input is sniffed, and containers are opened recursively: a bundle or
 * `UnityWebData` file is unpacked and every node sniffed in turn. Anything
 * that is not a container - a SerializedFile, a `.resS` sidecar - is kept as
 * it is, under its own name.
 * A node only counts as a container when Unity's own signature says so; a
 * wrapper detected by a magic number is opened for an input, never for a node.
 *
 * Files detected as SerializedFiles are only parsed when {@link Env.objects},
 * {@link Env.resolve} or {@link Env.readResource} is first used, so unpacking
 * never fails over one; see there for what that parse throws.
 *
 * One file that cannot be read fails the call, or that parse, unless
 * {@link LoadOptions.onError} says to leave it out.
 *
 * An input named like a resource file (`.resS`, `.resource`) is opened only
 * when Unity's own signature says it is a container, like a node.
 *
 * Nothing is decompressed lazily and nothing is copied, except input in shared
 * memory: the returned bytes are views into the decompressed blocks.
 *
 * To fetch the files or read them out of a `Blob` first, use `open()`, which
 * then calls this. A gzip-wrapped file is refused: inflating it is async (the
 * platform's `DecompressionStream`), and this is sync (D4). `open()` unwraps
 * one before calling this, or `await gunzip(bytes)` first.
 *
 * @example
 * const env = load(bundleBytes);
 * const env2 = load([bundleBytes, { name: "sharedassets0.assets.resS", data: resS }]);
 *
 * @param inputs one file or several, each as bytes or `{ name?, data }` ({@link LoadSource});
 *   an `ArrayBuffer`, or a `Uint8Array` from another realm, is wrapped, never
 *   copied. A `Uint8Array` over a `SharedArrayBuffer` is copied once, because
 *   browsers do not decode text in shared memory. Files without a name are
 *   called `"input <index>"`, which is fine for a bundle but not for a loose
 *   file whose name is looked up (see {@link LoadInput.name}).
 * @param options a fallback editor version for files that record none, type
 *   trees for the MonoBehaviours of files built without them, a limit on what
 *   one input may unpack to, and what to do with a file that cannot be read
 * @returns an {@link Env} whose `files` hold every unpacked file
 * @throws {TypeError} for an input that is neither bytes nor `{ name, data }`,
 *   a `unityVersion` that is not a string, `typeTrees` that are not an
 *   object of node arrays with string and integer fields, a
 *   `maxDecompressedBytes` or an input's `unpackedBytes` that is not a number,
 *   or an `onError` that is not `"throw"`, `"skip"` or a function
 * @throws {RangeError} for a `unityVersion` that is not `major.minor.patch`
 *   with an optional build suffix and custom postfix, or whose major version
 *   is 0; for a `typeTrees` key that is neither `"<assembly>:<class>"` nor a
 *   32-digit hex script id, an empty node list, or node levels that do not
 *   form one tree under a level-0 root; for a `maxDecompressedBytes` or an
 *   input's `unpackedBytes` that is not a whole number of bytes
 * @throws {UnsupportedError} for a container, compression type or nesting depth
 *   this library does not implement, its message naming the containers it was
 *   found under, outermost first; for an input that unpacks to more than
 *   `maxDecompressedBytes` (`kind` `"decompressed size"`); and for a
 *   gzip-wrapped input (`found` `"gzip"`), its message naming `open()` and
 *   `gunzip()`
 * @throws {CorruptError} when a file claims to be a container but does not hold
 *   together, named the same way
 */
export function load(inputs: LoadSource | readonly LoadSource[], options: LoadOptions = {}): Env {
  return loadWithin(inputs, options);
}

/**
 * {@link load} for `open()`, which has already unpacked part of the inputs.
 *
 * @param opened one per input; without them every input starts unpacking at 0
 */
export function loadWithin(
  inputs: LoadSource | readonly LoadSource[],
  options: LoadOptions,
  opened?: readonly OpenedInput[],
): Env {
  const { unityVersion, typeTrees } = options;
  if (unityVersion !== undefined) {
    if (typeof unityVersion !== "string") throw new TypeError("unityVersion must be a string");
    if (!/^[1-9]\d*\.\d+\.\d+(?:[A-Za-z]+\d+.*)?$/s.test(unityVersion)) {
      throw new RangeError(`unityVersion ${JSON.stringify(unityVersion)} does not name an editor`);
    }
  }
  const supplied = typeTrees === undefined ? undefined : readTypeTreesOption(typeTrees);
  const limit = readLimitOption(options.maxDecompressedBytes);
  const report = failureReporter(options.onError, "load");
  const out: Collected = {
    files: [],
    serialized: [],
    byName: new Map(),
    lastContainer: 0,
    failures: report && [],
    interrupted: false,
  };
  const list: readonly LoadSource[] = isList(inputs) ? inputs : [inputs];
  list.forEach((input, index) => {
    const { name, data, unpackedBytes } = toInput(input, index);
    const from = opened?.[index] ?? { budget: { limit, used: unpackedBytes } };
    if (from.failure) out.failures?.push(from.failure);
    else ingest({ name, index, container: undefined }, data, 0, "", from, out);
  });
  // Not from inside `ingest`, where a container would take what the caller's
  // function throws for its own failure.
  if (report) out.failures?.forEach((failure) => report(failure));

  let objects: ObjectReader[] | undefined;
  let index: EnvIndex | undefined;
  const indexed = (): EnvIndex => {
    if (index) return index;
    index = indexSerializedFiles(out, unityVersion, report);
    // `obj.read()` reads a texture's `.resS` data through this env (#103).
    const readResource = env.readResource.bind(env);
    for (const object of index.objects) setResourceReader(object, readResource);
    if (supplied) supplyTypeTrees(index.objects, supplied, env.resolve.bind(env));
    return index;
  };

  // Built when first asked for: a shell takes more memory than many a small
  // object's data (#395).
  const assetOf = new Map<ObjectReader, Asset>();
  const toAsset = (object: ObjectReader): Asset => {
    let asset = assetOf.get(object);
    if (!asset) {
      const { source } = indexed().sourceOf.get(object)!;
      asset = makeAsset(object, source, containersIndexed, env);
      assetOf.set(object, asset);
    }
    return asset;
  };
  let containers: (ContainerIndex & { errors: Failure[] }) | undefined;
  const containersIndexed = () => {
    if (containers) return containers;
    const { errors: files, sourceOf } = indexed();
    // A copy, kept only once every AssetBundle was tried, so that a callback
    // that throws leaves nothing behind for the next access to repeat.
    const errors = [...files];
    const skip =
      report &&
      ((bundle: ObjectReader, error: unknown): void => {
        const { source, path } = sourceOf.get(bundle)!;
        const trail = source.slice(0, source.length - path.length);
        const failure = fileFailure(trail, path, error, bundle.pathId);
        errors.push(failure);
        report(failure);
      });
    const index = indexContainers(env.assets("AssetBundle"), env.resolve.bind(env), skip);
    containers = { ...index, errors };
    return containers;
  };

  const env: Env = {
    files: out.files,
    get errors() {
      // Under "throw" nothing is left out, so no AssetBundle is read for it.
      return report ? containersIndexed().errors : indexed().errors;
    },
    get objects() {
      // A copy: the env itself keeps going through the index's own array.
      return (objects ??= [...indexed().objects]);
    },
    *assets<T extends AssetType>(...types: T[]) {
      const keep = types.length > 0 ? new Set<AssetType>(types) : undefined;
      for (const object of indexed().objects) {
        // `keep` holds `T`s only, so a kept asset is an `Asset<T>`.
        if (!keep || keep.has(assetType(object))) yield toAsset(object) as Asset<T>;
      }
    },
    get(path) {
      const object = containersIndexed().byPath.get(path.toLowerCase());
      return object && toAsset(object);
    },
    resolve(pptr, from) {
      const { sourceOf, byName } = indexed();
      const source = sourceOf.get(from);
      if (!source) {
        throw new Error(`object ${from.pathId} was not loaded by this env`);
      }
      return resolvePPtr(pptr, source, (fileName) => {
        const candidates = byName.get(fileName.toLowerCase());
        return candidates && pickByContainer(candidates, source.container);
      });
    },
    readResource(ref, from) {
      const source = indexed().sourceOf.get(from);
      if (!source) {
        throw new Error(`object ${from.pathId} was not loaded by this env`);
      }
      return readRange(findResource(ref.path, source.container, out.byName), ref);
    },
  };
  envIndexes.set(env, indexed);
  return env;
}

/** `Array.isArray`, which does not narrow a union with a `readonly` array by itself. */
function isList(inputs: LoadSource | readonly LoadSource[]): inputs is readonly LoadSource[] {
  return Array.isArray(inputs);
}

/**
 * Whether `value` is a `Uint8Array`, from this realm or another one (a Node
 * `vm` context, an iframe).
 *
 * %TypedArray%'s own `@@toStringTag` getter reads the type an array was made
 * with, in any realm, and gives `undefined` for everything else. Unlike
 * `Object.prototype.toString`, it ignores a `Symbol.toStringTag` property that
 * the value carries.
 */
export function isUint8Array(value: unknown): value is Uint8Array {
  const typedArray = Object.getPrototypeOf(Uint8Array.prototype) as object;
  const tag = Object.getOwnPropertyDescriptor(typedArray, Symbol.toStringTag)!.get!;
  return tag.call(value) === "Uint8Array";
}

/**
 * One input as a name, a `Uint8Array` and the bytes unpacked to get it, the
 * name defaulting to `"input <index>"`.
 *
 * @throws {TypeError} when it is neither bytes nor `{ name, data }`, or its
 *   `unpackedBytes` is not a number
 * @throws {RangeError} when its `unpackedBytes` is not a whole number of bytes
 *   from 0 to 2^53 - 1
 */
export function toInput(
  input: LoadSource,
  index: number,
): { name: string; data: Uint8Array; unpackedBytes: number } {
  // A `Uint8Array` or `ArrayBuffer` has no `data`; `{ name, data }` does.
  const named = typeof input === "object" && input !== null && "data" in input;
  const name = (named ? input.name : undefined) ?? `input ${index}`;
  const data: unknown = named ? input.data : input;
  const unpackedBytes = (named ? input.unpackedBytes : undefined) ?? 0;
  if (typeof unpackedBytes !== "number") {
    throw new TypeError(`${name}: unpackedBytes must be a number`);
  }
  if (!Number.isSafeInteger(unpackedBytes) || unpackedBytes < 0) {
    throw new RangeError(`${name}: unpackedBytes ${unpackedBytes} is not a byte count`);
  }
  if (isUint8Array(data)) {
    // One from another realm is viewed through this realm's class, over the
    // same bytes (R7), so that every later `instanceof` holds.
    const { buffer, byteOffset, byteLength } = data;
    const own = data instanceof Uint8Array ? data : new Uint8Array(buffer, byteOffset, byteLength);
    return { name, data: unshared(own), unpackedBytes };
  }
  // The tag, not `instanceof`: an ArrayBuffer from another realm (a Node `vm`
  // context, an iframe) is one too.
  if (Object.prototype.toString.call(data) === "[object ArrayBuffer]") {
    return { name, data: new Uint8Array(data as ArrayBuffer), unpackedBytes };
  }
  throw new TypeError(`${name}: expected a Uint8Array, an ArrayBuffer or { name, data }`);
}

/**
 * Upstream `ResourceReader.GetReader`, over the loaded files only: the file
 * system search it falls back to is the node adapter's (M5).
 *
 * Upstream keys its resource cache by file name alone and keeps the first file
 * added, whichever container it came from; UnityPy's keeps the last. Both
 * agree while names are unique, which `CAB-<hash>` names are within one build.
 * They stop being unique when two builds are loaded together, and there the
 * requester's own container is the only choice that cannot hand one bundle's
 * object another bundle's bytes. Failing that, the first one loaded wins, as
 * upstream's does.
 *
 * @throws {ResourceNotFoundError} when no loaded file has that name
 */
function findResource(
  path: string,
  container: ContainerId,
  byName: ReadonlyMap<string, readonly KeptFile[]>,
): LoadedFile {
  const fileName = baseName(path);
  const candidates = fileName ? byName.get(fileName.toLowerCase()) : undefined;
  if (!candidates) throw new ResourceNotFoundError(path, fileName);
  return pickByContainer(candidates, container).file;
}

/**
 * Which of several loaded files of one name a requester in `container` means:
 * the first one in that container, otherwise the first one loaded. Shared by
 * {@link Env.resolve} and {@link Env.readResource} so an object's pointers and
 * its resource files are picked by one rule; see {@link findResource} for why
 * it is this one.
 *
 * @param candidates the files of that name, in load order; never empty
 */
function pickByContainer<T extends { container: ContainerId }>(
  candidates: readonly T[],
  container: ContainerId,
): T {
  return candidates.find((c) => c.container === container) ?? candidates[0]!;
}

/**
 * The bytes a {@link ResourceRef} names inside its file (upstream
 * `ResourceReader.GetData`, which seeks and reads without a check and so hands
 * back short data past the end).
 *
 * @throws {RangeError} when the offset or size is a bigint, or not a whole
 *   number in 0..2^53
 * @throws {CorruptError} when the range runs past the end of the file
 */
function readRange({ path, data }: LoadedFile, { offset, size }: ResourceRef): Uint8Array {
  for (const [what, value] of [
    ["offset", offset],
    ["size", size],
  ] as const) {
    // A 2020.1+ typetree reads `offset` as UInt64, so a caller passing
    // `readTypeTree()` output straight through hands over a bigint (D9).
    if (typeof value === "bigint") {
      throw new RangeError(
        `${path}: resource ${what} ${value}n is a bigint; ` +
          "convert it to a number, refusing 2^53 and above (D9)",
      );
    }
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(
        `${path}: resource ${what} ${value} is not a whole number in 0..2^53 (D9)`,
      );
    }
  }
  if (offset + size > data.length) {
    throw new CorruptError(
      `${path}: resource range ${offset}+${size} runs past the end of ${data.length} bytes`,
    );
  }
  return data.subarray(offset, offset + size);
}

/**
 * Parse every SerializedFile {@link load} kept (upstream `LoadAssetsFile` /
 * `LoadAssetsFromMemory`) and index their objects.
 *
 * A file detection calls a SerializedFile but that does not parse as one
 * throws here (R9), where upstream logs the error and keeps it as a resource;
 * with `report` it is reported and left out of the index.
 * Detection only says "serialized" when the header's file size is exactly the
 * bytes at hand, so such a file is broken or of a format this library does not
 * read, not a resource that happened to look like one - and dropping its
 * objects without a word would hand back an `objects` with holes in it. Its
 * bytes stay in `files` either way.
 */
function indexSerializedFiles(
  { serialized, failures = [] }: Collected,
  unityVersion: string | undefined,
  report: ((failure: Failure) => void) | undefined,
): EnvIndex {
  const errors = [...failures];
  const objects: ObjectReader[] = [];
  const sourceOf = new Map<ObjectReader, SerializedFileEntry>();
  // Upstream matches externals with `OrdinalIgnoreCase`; lower-casing agrees
  // with it on every name Unity writes (`CAB-<hex>`, `sharedassets0.assets`).
  // Every entry is kept, since which one a pointer means depends on who asks.
  // Upstream keeps one file per name when loading (the first, or a bundle's
  // over a loose one) and drops the rest with their objects.
  const byName = new Map<string, SerializedFileEntry[]>();
  // Counted here and not in the input's budget: when a file throws, the next call starts over.
  const copiedOf = new Map<OpenedInput, CopiedNodes>();
  for (const { trail, at, data, from } of serialized) {
    const copied = copiedOf.get(from) ?? { count: 0 };
    copiedOf.set(from, copied);
    const path = at.name;
    const source = `${trail}${path}`;
    let entry: SerializedFileEntry;
    try {
      entry = readEntry(at, data, source, unityVersion, copied);
    } catch (error) {
      const named = withSource(source, error);
      if (!report) throw named;
      const failure = fileFailure(trail, path, named);
      errors.push(failure);
      report(failure);
      continue;
    }
    for (const object of entry.objects.values()) {
      objects.push(object);
      sourceOf.set(object, entry);
    }
    const key = entry.name.toLowerCase();
    const same = byName.get(key);
    if (same) same.push(entry);
    else byName.set(key, [entry]);
  }
  return { objects, errors, sourceOf, byName };
}

/**
 * Parse one SerializedFile and give each of its objects a reader.
 *
 * A file below format 7 does not record the editor that wrote it, so one found
 * in a bundle takes the bundle's `unityRevision` first, before any reader
 * copies the version (upstream `LoadAssetsFromMemory`).
 *
 * A version-stripped file (upstream `CheckStrippedVersion`) takes the revision
 * of the bundle it is a node of too. Upstream takes the first bundle revision
 * its whole load saw instead; the enclosing bundle is UnityPy's fallback, which
 * names the build that wrote this file rather than whichever input came first.
 *
 * When that revision is missing, empty or stripped too, use the caller's
 * fallback (upstream `DefaultVersion`), or keep `[0, 0, 0, 0]` without one.
 *
 * @param at the file's name, and the container it came out of
 * @param source the containers it was found under, then its own path
 * @param unityVersion the caller's fallback editor version
 * @param copied the type tree nodes copied for the other files of its input so far
 * @throws {CorruptError} when the object table lists a path id twice. Unity
 *   never writes that, and either choice of object would leave a pointer to
 *   it meaning one of two things; upstream's `ObjectsDic.Add` throws too.
 */
function readEntry(
  at: SourceFile,
  data: Uint8Array,
  source: string,
  unityVersion: string | undefined,
  copied: CopiedNodes,
): SerializedFileEntry {
  const path = at.name;
  const file = readSerializedFileWithin(data, copied);
  const revision = at.container?.header?.unityRevision;
  // An empty revision names nothing; upstream checks `IsNullOrEmpty`.
  // `setUnityVersion` skips a revision that is itself stripped.
  const stripped = file.unityVersion === STRIPPED_VERSION;
  if (revision && (file.header.version < V.Unknown_7 || stripped)) {
    setUnityVersion(file, revision);
  }
  if (
    unityVersion &&
    (file.header.version < V.Unknown_7 || stripped) &&
    file.version.every((part) => part === 0)
  ) {
    setUnityVersion(file, unityVersion);
  }
  const name = baseName(path);
  const objects = new Map<bigint, ObjectReader>();
  for (const info of file.objects) {
    if (objects.has(info.pathId)) {
      throw new CorruptError(`object table lists path id ${info.pathId} twice`);
    }
    objects.set(info.pathId, new ObjectReader(data, file, info, name));
  }
  return { name, path, file, objects, container: at.container?.id ?? 0, source, at, data };
}

/**
 * Sniff one file and either keep it or open it, appending whatever comes out,
 * with every failure inside it named after this file. A failure is thrown, or
 * kept in `out.failures` when there is such a list; a container fails before
 * any file in it is kept, so only the file that failed is left out.
 *
 * @param at the file's name, and the container it came out of
 * @param trail the containers this file was found in, outermost first, each
 *   followed by `": "`; empty for an input
 * @param from the input this file is or came from, whose budget it unpacks on
 */
function ingest(
  at: SourceFile,
  data: Uint8Array,
  depth: number,
  trail: string,
  from: OpenedInput,
  out: Collected,
): void {
  const { name } = at;
  try {
    openFile(at, data, depth, trail, from, out);
  } catch (error) {
    // The caller's function threw, and no file failed.
    if (out.interrupted) throw error;
    if (!out.failures) throw withSource(name, error);
    // The files around this one go on, so nothing outside adds their names.
    out.failures.push(fileFailure(trail, name, withSource(`${trail}${name}`, error)));
  }
}

/**
 * The {@link Failure} of a whole file, or of one object in it.
 *
 * @param trail the containers the file was found in, as for {@link ingest}
 * @param pathId the object's; none for a whole file
 */
export function fileFailure(trail: string, file: string, error: unknown, pathId?: bigint): Failure {
  const where: FailureWhere = { file };
  if (trail) where.container = containerName(trail);
  if (pathId !== undefined) where.pathId = pathId;
  return { where, error: error as Error };
}

/** The containers of a non-empty `trail` as {@link FailureWhere.container} has them. */
function containerName(trail: string): string {
  return trail.slice(0, -": ".length);
}

/**
 * Upstream's `AssetsManager.LoadFile` switch, minus the game-specific
 * containers (`BlkFile`, `MhyFile`, ...), which are not ported at all.
 *
 * @param at as for {@link ingest}; whether the file came out of a container
 *   rather than from the caller decides how far a sniff may be trusted
 * @param from as for {@link ingest}
 */
function openFile(
  at: SourceFile,
  data: Uint8Array,
  depth: number,
  trail: string,
  from: OpenedInput,
  out: Collected,
): void {
  const { name } = at;
  if (depth > MAX_DEPTH) {
    throw new UnsupportedError("container nesting", depth, `above the ${MAX_DEPTH} level limit`);
  }
  // Only what the caller unpacked can be over already; a file nothing unpacks
  // further would otherwise pass.
  spend(from.budget, 0);

  const type = detectFileType(data);

  // `resource` is detection's "matched nothing" fallback, so `detectContainer`
  // refuses it - but as an input it is exactly the `.resS` sidecar a caller
  // passes next to its bundle, and as a node it is the sidecar packed inside
  // one.
  //
  // Inside a container the same goes for every type detection decides by a
  // magic number rather than by a Unity signature: `gzip` is two bytes, so
  // roughly one resource node in 65536 starts with them, and opening it would
  // fail the whole load over bytes that are simply asset data. Upstream cannot
  // hit this - `LoadBundleFile` caches every node that is not a SerializedFile
  // as an opaque resource stream and never dispatches on the sniff - and stock
  // Unity gzips whole files for web delivery, never a node inside a bundle, so
  // nothing real is left unopened. An input whose name says it is a resource
  // file is as opaque (#383).
  const opaque = at.container !== undefined || isResourceFileName(name);
  if (type === "resource" || (opaque && !SIGNED_CONTAINERS.includes(type))) {
    keep(at, data, type, trail, from, out);
    return;
  }

  // Everything that is left goes through `detectContainer`, which owns the
  // reason each refused type is refused (R9).
  const inner = `${trail}${name}: `;
  const openContainer = (container: SourceContainer): void => {
    container.files.forEach((file, index) => {
      ingest({ name: file.path, index, container }, file.data, depth + 1, inner, from, out);
    });
  };
  switch (detectContainer(data)) {
    case "serialized":
      keep(at, data, type, trail, from, out);
      return;
    // Inflating is async (`DecompressionStream`) and this is sync (D4), so
    // `open()` unwraps gzip before it gets here; only a node is ever kept.
    case "gzip":
      throw new UnsupportedError(
        "container",
        "gzip",
        "load() is sync and cannot inflate it; pass the file to open(), which unwraps it, " +
          "or unwrap it with await gunzip(bytes) first",
      );
    case "UnityWebData": {
      const { files } = readWebFile(data);
      // Only a bundle's own nodes get its revision, from its header: upstream's
      // `LoadWebFile` passes none.
      openContainer({ ...at, id: ++out.lastContainer, header: undefined, files });
      return;
    }
    default: {
      const where = trail ? { file: name, container: containerName(trail) } : { file: name };
      const onBlock =
        from.onBlock &&
        ((done: number, total: number): void => {
          try {
            from.onBlock?.(where, done, total);
          } catch (error) {
            out.interrupted = true;
            throw error;
          }
        });
      const { header, files } = readBundleWithin(data, from.budget, onBlock);
      openContainer({ ...at, id: ++out.lastContainer, header, files });
    }
  }
}

/**
 * Keep a file that is not a container, index it by name for
 * {@link Env.readResource}, and remember it for parsing later when detection
 * calls it a SerializedFile.
 */
function keep(
  at: SourceFile,
  data: Uint8Array,
  type: FileType,
  trail: string,
  from: OpenedInput,
  out: Collected,
): void {
  if (type === "serialized") out.serialized.push({ trail, at, data, from });
  const { name } = at;
  const container = at.container?.id ?? 0;
  const file = { path: name, data };
  out.files.push(file);
  // Upstream matches resource names with `OrdinalIgnoreCase`, like externals.
  const key = baseName(name).toLowerCase();
  const same = out.byName.get(key);
  if (same) same.push({ file, container });
  else out.byName.set(key, [{ file, container }]);
}

/**
 * Prefix an error's message with the file it came from, in place.
 *
 * The class, its fields and the stack all have to survive - a caller branching
 * on `UnsupportedError` must still see one, and `kind`/`found` are what R9
 * asks it to read instead of the message. Rewrapping would lose all three, so
 * the message is edited and the original rethrown. Each level on the way out
 * adds its own name, so the message reads as the path down to the bad bytes.
 */
function withSource(name: string, error: unknown): unknown {
  if (error instanceof Error) error.message = `${name}: ${error.message}`;
  return error;
}
