// Ported from UnityPy/classes/legacy_patch/Texture2D.py (MIT, © K0lb3)
// Ported from UnityPy/environment.py (MIT, © K0lb3)
import {
  ClassID,
  classIdName,
  type Env,
  type ObjectReader,
  type SourceContainer,
  type SourceFile,
  sourceFileOf,
  type TextAsset,
  type TypeTreeObject,
  UnsupportedError,
} from "unity-asset-reader";
import { UTF8, writeBundle } from "./BundleFile.js";
import { writeSerializedFile } from "./SerializedFile.js";
import { writeTypeTree } from "./TypeTree.js";

/** The count of `m_Script` is an Int32. */
const INT32_MAX = 0x7fffffff;

/** A file {@link Edits.save} wrote. */
export interface SavedFile {
  /**
   * The name of the input, as it was passed to `load()`, or `"input <index>"`
   * for one without a name. It is not checked for use as a path on disk.
   */
  name: string;
  /** The whole file, never compressed. */
  data: Uint8Array;
}

/** The new image of a `Texture2D`, for {@link Edits.setTexture2D}. */
export interface TextureImage {
  /** Width of the largest mip level, in pixels. */
  width: number;
  /** Height of the largest mip level, in pixels. */
  height: number;
  /** A `TextureFormat` value: how `data` is encoded. */
  format: number;
  /** How many mip levels `data` has, 1 without smaller ones. */
  mipCount: number;
  /**
   * Every mip level in a row, largest first, already encoded in `format`, with
   * the bottom row first, as Unity stores textures.
   */
  data: Uint8Array;
}

/** The edited objects of one SerializedFile. */
interface EditedFile {
  at: SourceFile;
  data: Uint8Array;
  /** The new bytes of each edited object. */
  objects: Map<ObjectReader, Uint8Array>;
}

/**
 * Change objects of a loaded env, and get the files back that hold them.
 *
 * The env is not changed: what it reads stays as it was loaded. To read the
 * changed objects, `load()` the files {@link Edits.save} returns.
 *
 * @example
 * const env = load({ name: "ui.bundle", data });
 * const edits = edit(env);
 * for (const asset of env.assets("TextAsset")) edits.setTextAsset(asset.reader, "new text");
 * const [file] = edits.save(); // { name: "ui.bundle", data }
 *
 * @param env an env `load()`, `open()` or `loadPath()` returned
 */
export function edit(env: Env): Edits {
  return new Edits(env);
}

/**
 * The changes to the objects of one env, as {@link edit} returns it.
 *
 * Each edit is of a whole object: it starts from the object as it was loaded,
 * and replaces an earlier edit of the same object. Every method that edits
 * throws
 *
 * - `UnsupportedError` for an object in a `UnityWeb`, `UnityRaw` or
 *   `UnityWebData` file, or in a bundle inside one: they cannot be written;
 * - `Error` for an object that is not one of the env's.
 */
export class Edits {
  private readonly files = new Map<SourceFile, EditedFile>();

  /** @internal use {@link edit} */
  constructor(private readonly env: Env) {}

  /**
   * Replace the bytes of an object.
   *
   * @param object one of `env.objects`, such as the `reader` of an asset
   * @param bytes all its new bytes, in the layout and byte order of its file.
   *   They are not checked, and not copied until {@link save}
   */
  setBytes(object: ObjectReader, bytes: Uint8Array): void {
    this.fileOf(object).objects.set(object, bytes);
  }

  /**
   * Replace an object by a value of its type tree.
   *
   * @param object one of `env.objects`, such as the `reader` of an asset
   * @param value all its fields, as `object.readTypeTree()` returns them
   * @throws {UnsupportedError} when the file has no type tree for the object. For
   *   one read with a tree from `LoadOptions.typeTrees`, pass that tree to
   *   `writeTypeTree()` and the result to {@link setBytes}
   * @throws what `writeTypeTree()` throws
   */
  setValue(object: ObjectReader, value: TypeTreeObject): void {
    const { objects } = this.fileOf(object);
    const nodes = object.serializedType?.nodes ?? [];
    if (nodes.length === 0) {
      throw new UnsupportedError(
        "object without a type tree",
        describe(object),
        "pass its bytes to setBytes() instead",
      );
    }
    const { endian, refTypes } = object;
    objects.set(object, writeTypeTree(nodes, value, { bigEndian: endian === "big", refTypes }));
  }

  /**
   * Replace the content of a `TextAsset`. It needs no type tree.
   *
   * @param object one of `env.objects`, such as the `reader` of an asset
   * @param content the new text, stored as UTF-8, or the new bytes
   * @throws {TypeError} for an object of another class
   * @throws {RangeError} for text with a lone surrogate, and for content of
   *   2 GiB or more
   * @throws what `object.read()` throws for a `TextAsset`, such as an
   *   `UnsupportedError` for one from before Unity 3.4
   */
  setTextAsset(object: ObjectReader, content: string | Uint8Array): void {
    const { data, objects } = this.fileOf(object);
    checkClass(object, ClassID.TextAsset);
    if (typeof content === "string" && /\p{Surrogate}/u.test(content)) {
      throw new RangeError(
        `${describe(object)}: the text has a lone surrogate, which UTF-8 cannot hold`,
      );
    }
    const script = typeof content === "string" ? UTF8.encode(content) : content;
    if (script.length > INT32_MAX) {
      throw new RangeError(
        `${describe(object)}: ${script.length} bytes, but a TextAsset holds at most ${INT32_MAX}`,
      );
    }

    // `m_Script` is a view into the object: what is before its count (the name)
    // and after its padding (`m_PathName`, before 2017.1) stays.
    const old = bytesOf(object, data);
    const { m_Script } = object.read<TextAsset>();
    const start = m_Script.byteOffset - old.byteOffset;
    const rest = old.subarray(align4(start + m_Script.length));
    const end = align4(start + script.length);
    const out = new Uint8Array(end + rest.length);
    out.set(old.subarray(0, start));
    new DataView(out.buffer).setInt32(start - 4, script.length, object.endian === "little");
    out.set(script, start);
    out.set(rest, end);
    objects.set(object, out);
  }

  /**
   * Replace the image of a `Texture2D`: its size, format, mip count and data.
   *
   * The data goes into the object itself, also when it was in a resource file
   * before; that file stays as it is. Every other field stays, such as the
   * filter and wrap modes, and `m_IsReadable`.
   *
   * @param object one of `env.objects`, such as the `reader` of an asset
   * @param image the new image. That `data` has the size and the encoding the
   *   other fields say is not checked
   * @throws {TypeError} for an object of another class
   * @throws {RangeError} for a `width` or `height` that is not a whole number
   *   from 0, a `mipCount` that is not one from 1, and what a field cannot hold
   * @throws {UnsupportedError} when the file has no type tree for the object
   * @throws what `object.readTypeTree()` throws
   */
  setTexture2D(object: ObjectReader, image: TextureImage): void {
    this.fileOf(object); // refuses an object that cannot be written
    checkClass(object, ClassID.Texture2D);
    const { width, height, format, mipCount, data } = image;
    checkCount(object, "width", width, 0);
    checkCount(object, "height", height, 0);
    checkCount(object, "mipCount", mipCount, 1);

    const value = object.readTypeTree();
    value.m_Width = width;
    value.m_Height = height;
    value.m_CompleteImageSize = data.length;
    value.m_TextureFormat = format;
    // 5.2: the m_MipMap flag became a count.
    if ("m_MipMap" in value) value.m_MipMap = mipCount > 1;
    if ("m_MipCount" in value) value.m_MipCount = mipCount;
    value["image data"] = data;
    // 5.3+. `offset` is a UInt64 from 2020.1, a `bigint` then.
    const stream = value.m_StreamData as TypeTreeObject | undefined;
    if (stream) {
      const offset = typeof stream.offset === "bigint" ? 0n : 0;
      value.m_StreamData = { ...stream, offset, size: 0, path: "" };
    }
    this.setValue(object, value);
  }

  /**
   * Write every input file that changed: a bundle as an uncompressed bundle
   * (`writeBundle()`), a loose SerializedFile as one (`writeSerializedFile()`).
   *
   * A bundle inside a bundle is written back into it. A file `open()` or
   * `loadPath()` unwrapped from gzip or brotli is returned without that layer,
   * under its own name.
   *
   * @returns the changed files in the order of the inputs. Empty when nothing
   *   changed: an object edited to the bytes it had is not a change
   * @throws what `writeSerializedFile()` and `writeBundle()` throw, the message
   *   starting with the names of the files
   */
  save(): SavedFile[] {
    const written = new Map<SourceFile, () => Uint8Array>();
    /** The changed files directly in each container. */
    const inside = new Map<SourceContainer, Set<SourceFile>>();
    const inputs = new Set<SourceFile>();
    for (const { at, data, objects } of this.files.values()) {
      const changes = new Map<bigint, Uint8Array>();
      for (const [object, bytes] of objects) {
        if (!sameBytes(bytes, bytesOf(object, data))) changes.set(object.pathId, bytes);
      }
      if (changes.size === 0) continue;
      written.set(at, () => writeSerializedFile(data, changes));
      let file = at;
      for (let { container } = file; container; container = file.container) {
        const files = inside.get(container);
        if (files) files.add(file);
        else inside.set(container, new Set([file]));
        file = container;
      }
      inputs.add(file);
    }

    const write = (file: SourceFile): Uint8Array => {
      try {
        const leaf = written.get(file);
        if (leaf) return leaf();
        // Not a SerializedFile, so a container, and `fileOf` let only bundles in.
        const { header, files } = file as SourceContainer;
        const nodes = [...files];
        for (const child of inside.get(file as SourceContainer)!) {
          nodes[child.index] = { ...files[child.index]!, data: write(child) };
        }
        return writeBundle(header!, nodes);
      } catch (error) {
        if (error instanceof Error) error.message = `${file.name}: ${error.message}`;
        throw error;
      }
    };
    return [...inputs]
      .sort((a, b) => a.index - b.index)
      .map((file) => ({ name: file.name, data: write(file) }));
  }

  /** The edits of the file `object` is in, refusing one that cannot be written. */
  private fileOf(object: ObjectReader): EditedFile {
    const source = sourceFileOf(this.env, object);
    if (!source) throw new Error(`object ${object.pathId} was not loaded by this env`);
    const { at, data } = source;
    for (let { container } = at; container; container = container.container) {
      const signature = container.header?.signature ?? "UnityWebData";
      if (signature !== "UnityFS") {
        throw new UnsupportedError(
          "container to write",
          signature,
          `${describe(object)} is in "${container.name}"; expected UnityFS`,
        );
      }
    }
    let file = this.files.get(at);
    if (!file) this.files.set(at, (file = { at, data, objects: new Map() }));
    return file;
  }
}

/** An object's bytes as loaded, a view into the `data` of its file. */
function bytesOf({ byteStart, byteSize }: ObjectReader, data: Uint8Array): Uint8Array {
  return data.subarray(byteStart, byteStart + byteSize);
}

function describe({ type, pathId, fileName }: ObjectReader): string {
  return `${classIdName(type) ?? `class ${type}`} ${pathId} of "${fileName}"`;
}

function checkClass(object: ObjectReader, classId: number): void {
  if (object.type === classId) return;
  throw new TypeError(`${describe(object)}: expected a ${classIdName(classId)}`);
}

function checkCount(object: ObjectReader, name: string, value: number, min: number): void {
  if (Number.isInteger(value) && value >= min) return;
  throw new RangeError(`${describe(object)}: ${name} ${value} is not a whole number from ${min}`);
}

const align4 = (value: number): number => Math.ceil(value / 4) * 4;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}
