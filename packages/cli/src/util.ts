import type { Env, ObjectReader } from "unity-asset-reader";

/** A command line the CLI refuses: printed with the usage text, exit status 2. */
export class UsageError extends Error {
  override name = "UsageError";
}

/** An error's message, for a report line. */
export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * `JSON.stringify` replacer for type tree values (the core README's
 * `unityJsonReplacer`): a `bigint` becomes its decimal string, a byte array
 * (`Uint8Array`) its bytes in hex.
 *
 * @param _key the property name, unused
 * @param value the value to write
 * @returns the value to write instead
 */
export function jsonReplacer(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) {
    return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return value;
}

/** "file, path id N", for reports. */
export function where(reader: ObjectReader): string {
  return `${reader.fileName}, path id ${reader.pathId}`;
}

/**
 * A function giving an object's file index: the place in `env.files`, from 0, of the file it was
 * read from. Unlike `fileName` it is unique: two bundles can hold a file of the same name.
 */
export function fileIndexer(env: Env): (obj: ObjectReader) => number {
  // An object's bytes are a view into its file's (R7), `byteStart` from the
  // file's start, so the start of that view tells the files apart.
  const byStart = new Map<ArrayBufferLike, Map<number, number>>();
  env.files.forEach(({ data }, index) => {
    if (data.length === 0) return;
    const starts = byStart.get(data.buffer) ?? new Map<number, number>();
    starts.set(data.byteOffset, index);
    byStart.set(data.buffer, starts);
  });
  return (obj) => {
    const { position } = obj;
    obj.position = 0;
    const bytes = obj.readBytes(0);
    obj.position = position;
    const index = byStart.get(bytes.buffer)?.get(bytes.byteOffset - obj.byteStart);
    if (index === undefined) throw new Error(`${where(obj)}: not in any loaded file`);
    return index;
  };
}
