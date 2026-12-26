// Inputs of the tests: every SerializedFile and UnityFS bundle of the fixtures, and
// built SerializedFiles for the formats no fixture has.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { detectContainer, detectFileType, load } from "unity-asset-reader";
import { loadFixture } from "../../../fixtures/helpers.js";

const BUNDLES = join(import.meta.dirname, "../../../fixtures/bundles");

/** A fixture, or a SerializedFile of one, named `<fixture>: <file>`. */
export interface TestFile {
  name: string;
  data: Uint8Array;
}

/** Unity 6000.7's formats are read, not written: see unity-6000-7.test.ts. */
const NOT_WRITTEN = /^editor.6000\.7\./;

/** Every file under `fixtures/bundles` of a format this package writes, without its gzip layer. */
function fixtures(): TestFile[] {
  const out: TestFile[] = [];
  for (const entry of readdirSync(BUNDLES, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const name = join(entry.parentPath, entry.name).slice(BUNDLES.length + 1);
    if (NOT_WRITTEN.test(name)) continue;
    const bytes = loadFixture(name);
    out.push({ name, data: name.endsWith(".gz") ? gunzipSync(bytes) : bytes });
  }
  return out;
}

/** Every SerializedFile in those fixtures. */
export function fixtureFiles(): TestFile[] {
  return fixtures().flatMap(({ name, data }) =>
    load(data)
      .files.filter((file) => detectFileType(file.data) === "serialized")
      .map((file) => ({ name: `${name}: ${file.path}`, data: file.data })),
  );
}

/** Every UnityFS bundle of those fixtures. */
export function fixtureBundles(): TestFile[] {
  return fixtures().filter(({ data }) => detectContainer(data) === "UnityFS");
}

/** An entry of the object table to build: `start` is relative to the object data. */
export interface BuiltObject {
  pathId: bigint;
  start: number;
  size: number;
}

/**
 * Build a SerializedFile without type trees: its object table as given, one
 * script type (format 11+) and one external after it, then `objectData` on the
 * next 16 bytes.
 */
export function build(
  format: number,
  objects: BuiltObject[],
  objectData: Uint8Array,
  { bigEndian = false, bigIds = false } = {},
): Uint8Array {
  const bytes: number[] = new Array(format >= 22 ? 48 : 20).fill(0);
  const headerSize = bytes.length;
  const put = (size: number, set: (view: DataView) => void): void => {
    const view = new DataView(new ArrayBuffer(size));
    set(view);
    bytes.push(...new Uint8Array(view.buffer));
  };
  const u8 = (v: number): unknown => bytes.push(v);
  const u16 = (v: number): void => put(2, (d) => d.setUint16(0, v, !bigEndian));
  const i32 = (v: number): void => put(4, (d) => d.setInt32(0, v, !bigEndian));
  const i64 = (v: bigint): void => put(8, (d) => d.setBigInt64(0, v, !bigEndian));
  const text = (v: string): unknown => bytes.push(...Buffer.from(v), 0);
  const align = (): void => {
    while (bytes.length % 4) bytes.push(0);
  };

  text("5.0.0f4");
  i32(5); // StandaloneWindows
  if (format >= 13) u8(0); // no type trees
  // One type, TextAsset. Before format 13 a type cannot leave its tree out, and
  // before 16 an object needs no type.
  i32(format >= 13 ? 1 : 0);
  if (format >= 13) {
    i32(49);
    if (format >= 16) u8(0);
    if (format >= 17) u16(0xffff);
    bytes.push(...new Array(16).fill(0xee)); // the type's hash
  }
  if (format < 14) i32(bigIds ? 1 : 0);
  i32(objects.length);
  for (const { pathId, start, size } of objects) {
    if (format >= 14) align();
    if (format >= 14 || bigIds) i64(pathId);
    else i32(Number(pathId));
    if (format >= 22) i64(BigInt(start));
    else i32(start);
    i32(size);
    i32(format >= 16 ? 0 : 49); // the type's index, or the class id
    if (format < 16) u16(49);
    if (format < 17) u16(0); // isDestroyed, or the script type index
    if (format === 15 || format === 16) u8(1); // stripped
  }
  if (format >= 11) {
    i32(1);
    i32(1);
    if (format < 14) i32(11500);
    else {
      align();
      i64(11500n);
    }
  }
  i32(1);
  text("");
  bytes.push(...new Array(16).fill(0xab));
  i32(2);
  text("library/other.assets");
  if (format >= 20) i32(0); // ref types
  text("user info");

  const metadataSize = bytes.length - headerSize;
  while (bytes.length % 16) bytes.push(0);
  const dataOffset = bytes.length;
  const out = Uint8Array.from([...bytes, ...objectData]);
  const view = new DataView(out.buffer);
  view.setUint32(8, format);
  view.setUint8(16, bigEndian ? 1 : 0);
  if (format >= 22) {
    view.setUint32(20, metadataSize);
    view.setBigInt64(24, BigInt(out.length));
    view.setBigInt64(32, BigInt(dataOffset));
    view.setBigInt64(40, 7n); // unknown, to be kept
  } else {
    view.setUint32(0, metadataSize);
    view.setUint32(4, out.length);
    view.setUint32(12, dataOffset);
  }
  return out;
}
