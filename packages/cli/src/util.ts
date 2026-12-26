import { UnsupportedError, type Env, type ObjectReader } from "unity-asset-reader";

/** A command line the CLI refuses: printed with the usage text, exit status 2. */
export class UsageError extends Error {
  override name = "UsageError";
}

/**
 * An error's message, for a report line. For an object refused because its file records no Unity
 * version, it names the option that supplies one.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // "0.0.0" is what a stripped file records. A real version that is refused is not one
  // `--unity-version` could replace.
  const unrecorded =
    error instanceof UnsupportedError && error.kind === "Unity version" && error.found === "0.0.0";
  return unrecorded ? `${error.message}; if you know it, pass --unity-version` : error.message;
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

/**
 * `text` with each control character, which could end the line or command the terminal, written as
 * its JSON escape, `\u001b`. For names from a file, and messages that quote them.
 */
export function escapeControls(text: string): string {
  return text.replace(
    /[\u0000-\u001f\u007f-\u009f]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** The `error:` line for `message`: one line, whatever the names it quotes hold. */
export function errorLine(message: string): string {
  return `${escapeControls(`error: ${message}`)}\n`;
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
