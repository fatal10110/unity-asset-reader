// Asset names as file names and table cells, and a standard output that cannot be written (#491).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";

import type { Asset } from "unity-asset-reader";
import { loadPath } from "unity-asset-reader-node";

import { cli, CLI, EDITOR, fixture, noWasm, tempDir, written, type Run } from "./helpers.js";

const SHARED = loadPath(fixture(`${EDITOR}/uncompressed/shared`));
const HELLO = [...SHARED.assets("TextAsset")][0]!;
const HELLO_FILE = SHARED.files.find(({ path }) => path === HELLO.file)!.data;

/** An int32, as Unity stores a string's length. */
function int32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32LE(value);
  return bytes;
}

/** A string as Unity stores it: its length, its bytes, zeros up to a multiple of 4. */
function unityString(text: string): Buffer {
  const bytes = Buffer.from(text);
  return Buffer.concat([int32(bytes.length), bytes, Buffer.alloc(-bytes.length & 3)]);
}

/**
 * A SerializedFile with one object's bytes replaced by others of any length: they go to the end of
 * the file, and its object table points there. `newId` replaces the object's path id.
 */
function withObject(file: Uint8Array, asset: Asset, bytes: Buffer, newId = asset.pathId): Buffer {
  const head = Buffer.from(file);
  // 2020.1+ (format 22): 64-bit offsets, in the header's second part and in the table.
  const wide = head.readUInt32BE(8) >= 22;
  const dataOffset = wide ? Number(head.readBigInt64BE(32)) : head.readUInt32BE(12);
  const entry = (pathId: bigint, start: number, size: number): Buffer => {
    const id = Buffer.alloc(8);
    id.writeBigInt64LE(pathId);
    return Buffer.concat([id, int32(start), Buffer.alloc(wide ? 4 : 0), int32(size)]);
  };
  const { byteStart } = asset.reader;
  const at = head.indexOf(entry(asset.pathId, byteStart - dataOffset, asset.byteSize));
  assert.ok(at > 0 && at < dataOffset);
  const pad = Buffer.alloc(-head.length & 15);
  const start = head.length + pad.length;
  entry(newId, start - dataOffset, bytes.length).copy(head, at);
  if (wide) head.writeBigInt64BE(BigInt(start + bytes.length), 24);
  else head.writeUInt32BE(start + bytes.length, 4);
  return Buffer.concat([head, pad, bytes]);
}

/** {@link withObject} with one string in the object, `from`, replaced by `to`. */
function withString(file: Uint8Array, asset: Asset, from: string, to: string): Buffer {
  const { byteStart } = asset.reader;
  const bytes = Buffer.from(file.subarray(byteStart, byteStart + asset.byteSize));
  const [old, next] = [unityString(from), unityString(to)];
  const at = bytes.indexOf(old);
  assert.ok(at >= 0, `no string "${from}" in ${asset.name}`);
  const rest = bytes.subarray(at + old.length);
  return withObject(file, asset, Buffer.concat([bytes.subarray(0, at), next, rest]));
}

/** A SerializedFile with the TextAsset "hello" under another name and path id. */
function textAsset(name: string, pathId = HELLO.pathId, text = "text"): Buffer {
  const bytes = Buffer.concat([unityString(name), unityString(text)]);
  return withObject(HELLO_FILE, HELLO, bytes, pathId);
}

interface Entry {
  output: string;
  status: string;
  name: string;
}

/** Run `extract --manifest` on a directory holding `files`. */
function extract(files: Record<string, Uint8Array>, ...args: string[]) {
  const dir = tempDir();
  const input = join(dir, "in");
  mkdirSync(input);
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(input, name), bytes);
  const manifest = join(dir, "manifest.json");
  const out = join(dir, "out");
  const run: Run = cli("extract", input, "-o", out, "--manifest", manifest, ...args);
  const entries = JSON.parse(readFileSync(manifest, "utf8")) as Entry[];
  assert.deepEqual(entries.map((e) => e.output).sort(), [...written(out).keys()].sort());
  return { run, entries };
}

/** The file name each asset name got, checked to be at most 255 bytes and whole characters. */
function outputs(files: Record<string, Uint8Array>): Map<string, string> {
  const { run, entries } = extract(files, "--type", "TextAsset");
  assert.equal(run.status, 0, run.stderr);
  for (const { output } of entries) {
    assert.ok(Buffer.byteLength(basename(output)) <= 255, output);
    assert.doesNotMatch(output, /\ufffd/);
  }
  return new Map(entries.map((e) => [e.name, basename(e.output)]));
}

test("names with the same first 300 characters are written to different files", () => {
  for (const letter of ["a", "\u0436", "\u7530", "\u{1f600}"]) {
    const [one, two, three] = ["one", "two", "three"].map((end) => letter.repeat(300) + end);
    const files = {
      a: textAsset(one!),
      // Only the file tells this one apart, and only the path id the next.
      b: textAsset(two!),
      c: textAsset(three!, 7n),
    };
    const names = outputs(files);
    assert.deepEqual([...names.keys()].sort(), [one, two, three].sort());
    assert.equal(new Set(names.values()).size, 3);
    const start = `(${letter}){40,}`;
    assert.match(names.get(one!)!, new RegExp(`^${start}_${HELLO.pathId}_a\\.txt$`, "u"));
    assert.match(names.get(two!)!, new RegExp(`^${start}_${HELLO.pathId}_b\\.txt$`, "u"));
    assert.match(names.get(three!)!, new RegExp(`^${start}_7_c\\.txt$`, "u"));
    // As long as fits: less than one more character is left over.
    for (const name of names.values()) {
      assert.ok(Buffer.byteLength(name) > 255 - Buffer.byteLength(letter), name);
    }
  }
});

test("a name of 255 bytes with its extension stays, one byte more is shortened", () => {
  const start = "\u0436".repeat(125);
  const names = outputs({ a: textAsset(`${start}x`), b: textAsset(`${start}y`) });
  assert.deepEqual([...names.values()].sort(), [`${start}x.txt`, `${start}y.txt`]);
  const longer = outputs({ a: textAsset(`${start}xx`), b: textAsset(`${start}y`) });
  assert.match(longer.get(`${start}xx`)!, /^\u0436+_-?\d+_a\.txt$/);
  assert.equal(longer.get(`${start}y`), `${start}y.txt`);
});

test("a shortened name never takes the name of another asset", () => {
  const long = "a".repeat(300);
  const short = outputs({ a: textAsset(long) }).get(long)!;
  const taken = short.slice(0, -".txt".length);
  const names = outputs({ a: textAsset(long), b: textAsset(taken) });
  assert.equal(names.get(taken), short);
  assert.match(names.get(long)!, /^a+_-?\d+_a_2\.txt$/);
});

test("long Spine folder and file names are shortened, extensions whole", { skip: noWasm }, () => {
  const env = loadPath(fixture("editor/2019.4.41f2/spine/lz4/skeletons"));
  const find = (type: string, name: string): Asset =>
    [...env.assets(type)].find((asset) => asset.name === name)!;
  const long = "\u7530".repeat(100);
  const atlas = find("TextAsset", "hero.atlas") as Asset<"TextAsset">;
  const text = Buffer.from(atlas.data.bytes).toString();
  const { path, data } = env.files.find((file) => file.path === atlas.file)!;
  let file = withString(
    data,
    find("MonoBehaviour", "hero_SkeletonData"),
    "hero_SkeletonData",
    long,
  );
  file = withString(file, find("TextAsset", "hero"), "hero", long);
  file = withString(file, find("Texture2D", "hero"), "hero", long);
  const renamed = Buffer.concat([
    unityString(`${long}.atlas`),
    unityString(text.replace("hero.png", `${long}.png`)),
  ]);
  file = withObject(file, atlas, renamed);
  const files = Object.fromEntries(env.files.map((f) => [f.path, f.data]));

  const { run, entries } = extract({ ...files, [path]: file }, "--spine");
  assert.equal(run.status, 0, run.stderr);
  const id = `_-?\\d+_${path}`;
  for (const [name, ext] of [
    [`${long}.json`, "\\.json"],
    [`${long}.atlas.txt`, "\\.atlas\\.txt"],
    [`${long}.png`, "\\.png"],
  ] as const) {
    const [entry, ...others] = entries.filter((e) => e.name === name);
    assert.equal(others.length, 0);
    assert.match(entry!.output, new RegExp(`^Spine/\u7530+${id}/\u7530+${id}${ext}$`));
    for (const part of entry!.output.split("/")) assert.ok(Buffer.byteLength(part) <= 255, part);
  }
  const folders = new Set(entries.map((e) => e.output.split("/")[1]));
  assert.equal(folders.size, 2, "one folder for each skeleton");
});

/** A TextAsset whose name breaks the row, clears the screen and has a C1 control character. */
const CONTROL = "a\nb\u001b[2J\u009bc";
const ESCAPED = "a\\u000ab\\u001b[2J\\u009bc";

test("ls and diff write control characters as escapes, in one row", () => {
  const dir = tempDir();
  const [old, changed] = [join(dir, "old"), join(dir, "new")];
  for (const path of [old, changed]) mkdirSync(path);
  const bundle = [...SHARED.assets("AssetBundle")][0]!;
  const build = (text: string): Buffer =>
    withString(textAsset(CONTROL, HELLO.pathId, text), bundle, HELLO.path!, CONTROL);
  writeFileSync(join(old, "file"), build("text"));
  writeFileSync(join(changed, "file"), build("other"));

  const listed = cli("ls", old, "--type", "TextAsset");
  assert.equal(listed.status, 0, listed.stderr);
  const rows = listed.stdout.split("\n");
  assert.equal(rows.length, 3);
  assert.ok(rows[1]!.startsWith(`TextAsset  ${ESCAPED}  `), rows[1]);
  // The columns line up with the escaped text.
  assert.equal(rows[0]!.indexOf("Path"), `TextAsset  ${ESCAPED}  `.length);
  const json = JSON.parse(cli("ls", old, "--type", "TextAsset", "--json").stdout) as Entry[];
  assert.equal(json[0]!.name, CONTROL);

  const differs = cli("diff", old, changed);
  assert.equal(differs.status, 1, differs.stderr);
  assert.equal(differs.stdout.split("\n").length, 2);
  assert.ok(differs.stdout.startsWith(`modified  TextAsset  ${ESCAPED}  `), differs.stdout);
  const entries = JSON.parse(cli("diff", old, changed, "--json").stdout) as { path: string }[];
  assert.deepEqual(
    entries.map((e) => e.path),
    [CONTROL],
  );
});

/** Run the bin with its standard output in the file `fd`, through `sh -c` with `limit` first. */
function runTo(fd: number, args: string[], limit = ""): { status: number | null; stderr: string } {
  const result = spawnSync("sh", ["-c", `${limit} exec "$@"`, "sh", process.execPath, ...args], {
    stdio: ["ignore", fd, "pipe"],
    encoding: "utf8",
  });
  closeSync(fd);
  return { status: result.status, stderr: result.stderr };
}

const DIFF = ["v1", "v2"].map((build) => fixture(`editor/2019.4.41f2/diff/${build}`));
const noFull = existsSync("/dev/full") ? false : "no /dev/full on this system";

test("a full standard output is one error line and exit status 1, 2 for diff", {
  skip: noFull,
}, () => {
  const input = fixture(`${EDITOR}/lz4`);
  const run = (...args: string[]) =>
    runTo(openSync("/dev/full", "w"), ["--no-warnings", CLI, ...args]);
  const error = /^error: standard output: ENOSPC.*\n$/;
  for (const args of [
    ["ls", input],
    ["ls", input, "--json"],
    ["info", input],
  ]) {
    const { status, stderr } = run(...args);
    assert.equal(status, 1, args.join(" "));
    assert.match(stderr, error);
  }
  const { status, stderr } = run("diff", ...DIFF);
  assert.equal(status, 2);
  assert.match(stderr, error);
});

test("a standard output that takes only a part is an error too", {
  skip: process.platform === "win32" ? "no ulimit" : false,
}, () => {
  // A file size limit stands in for a disk that fills up: both cut the write that reaches it.
  const file = join(tempDir(), "ls.json");
  const args = ["--no-warnings", CLI, "ls", fixture(`${EDITOR}/lz4`), "--json"];
  const { status, stderr } = runTo(openSync(file, "w"), args, "ulimit -f 1;");
  assert.equal(status, 1);
  assert.match(stderr, /^error: standard output: EFBIG.*\n$/);
  assert.ok(readFileSync(file).length > 0);
});
