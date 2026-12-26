// Names with control characters in the reports of `ls`, `extract` and `--skip-errors`, in `info`
// (#505) and in the `error:` lines (#517). The tables of `ls` and `diff` are in names-output.test.ts.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { load } from "unity-asset-reader";

import { cli, EDITOR, fixture, tempDir, written } from "./helpers.js";

/** An asset name as long as "hello": a line break, ESC, a C1 control character and a letter. */
const NAME = "\n\u001b\u009bc";
const ESCAPED = "\\u000a\\u001b\\u009bc";

/** The start of the path of the file in the bundle, and what replaces it, as long. */
const PATH = "CAB-71fca0";
const CONTROL_PATH = "a\nb\u001b[2J\u009bc";
const ESCAPED_PATH = "a\\u000ab\\u001b[2J\\u009bc";

const BUNDLE = readFileSync(fixture(`${EDITOR}/uncompressed/shared`));
const HELLO = [...load(new Uint8Array(BUNDLE)).assets("TextAsset")][0]!;
const ID = HELLO.pathId;
const TEXT = ["--type", "TextAsset"];

/** Where the TextAsset "hello" starts in the uncompressed bundle. */
const HELLO_AT = BUNDLE.indexOf(Buffer.from("\u0005\0\0\0hello"));

/** A file on disk holding the bundle after `change`, which keeps its length. */
function bundle(change: (bytes: Buffer) => void): string {
  const bytes = Buffer.from(BUNDLE);
  change(bytes);
  const path = join(tempDir(), "in.bundle");
  writeFileSync(path, bytes);
  return path;
}

/** Give the file in the bundle a path with control characters. */
function renameFile(bytes: Buffer): void {
  const path = Buffer.from(CONTROL_PATH);
  assert.equal(path.length, PATH.length);
  path.copy(bytes, bytes.indexOf(PATH));
}

/** Make the name of "hello" run past the end of the object. */
function damageName(bytes: Buffer): void {
  bytes.writeInt32LE(0x7fffffff, HELLO_AT);
}

/** Make the file in the bundle unreadable past its header; the bundle around it still unpacks. */
function damageFile(bytes: Buffer): void {
  const { data } = load(new Uint8Array(BUNDLE)).files[0]!;
  const start = BUNDLE.indexOf(data);
  bytes.fill(0xff, start + 48, start + data.length);
}

/** The lines of `text`, checked to hold no control character. */
function linesOf(text: string): string[] {
  assert.ok(text.endsWith("\n"), text);
  const lines = text.slice(0, -1).split("\n");
  for (const line of lines) assert.doesNotMatch(line, /[\u0000-\u001f\u007f-\u009f]/);
  return lines;
}

test("an asset extract cannot write is one report line, its name escaped", () => {
  const input = bundle((bytes) => {
    assert.ok(HELLO_AT > 0);
    Buffer.from(NAME).copy(bytes, HELLO_AT + 4);
  });
  const dir = tempDir();
  // The written file's name is not escaped.
  const file = "__\u009bc.txt";
  const good = cli("extract", input, "-o", join(dir, "good"), ...TEXT);
  assert.deepEqual([good.status, good.stdout], [0, `TextAsset/${file}\n`]);
  assert.deepEqual([...written(join(dir, "good")).keys()], [`TextAsset/${file}`]);

  // A directory in the file's place; the error quotes its path.
  const out = join(dir, "out");
  mkdirSync(join(out, "TextAsset", file), { recursive: true });
  const manifest = join(dir, "manifest.json");
  const run = cli("extract", input, "-o", out, ...TEXT, "--manifest", manifest);
  assert.equal(run.status, 1);
  const lines = linesOf(run.stderr);
  assert.equal(lines.length, 2, run.stderr);
  assert.ok(lines[0]!.startsWith(`failed: TextAsset "${ESCAPED}" (`), lines[0]);
  assert.ok(lines[0]!.includes("__\\u009bc.txt"), lines[0]);
  assert.match(lines[1]!, /^extract: 0 written, 0 skipped, 0 unsupported, 1 failed /);
  const [entry] = JSON.parse(readFileSync(manifest, "utf8")) as { name: string }[];
  assert.equal(entry!.name, NAME);
});

test("ls and extract escape the name of the file an object is in", () => {
  const input = bundle((bytes) => {
    renameFile(bytes);
    damageName(bytes);
  });
  const at = `(${ESCAPED_PATH}${HELLO.file.slice(PATH.length)}, path id ${ID}): `;
  const list = cli("ls", input, ...TEXT, "--json");
  assert.equal(list.status, 1);
  const [failed, ...more] = linesOf(list.stderr);
  assert.deepEqual(more, []);
  assert.ok(failed!.startsWith(`failed: TextAsset name ${at}`), failed);
  const [row] = JSON.parse(list.stdout) as { file: string }[];
  assert.equal(row!.file, CONTROL_PATH + HELLO.file.slice(PATH.length));

  const run = cli("extract", input, "-o", join(tempDir(), "out"), ...TEXT);
  assert.equal(run.status, 1);
  const lines = linesOf(run.stderr);
  assert.equal(lines.length, 2, run.stderr);
  assert.ok(lines[0]!.startsWith(`failed: TextAsset ${at}`), lines[0]);
});

test("a file --skip-errors leaves out is one line, named once", () => {
  const input = bundle((bytes) => {
    renameFile(bytes);
    damageFile(bytes);
  });
  for (const command of ["ls", "info"]) {
    const run = cli(command, input, "--skip-errors");
    assert.equal(run.status, 1);
    const [line, ...more] = linesOf(run.stderr);
    assert.deepEqual(more, []);
    assert.ok(line!.startsWith("left out: "), line);
    assert.equal(line!.split(ESCAPED_PATH).length, 2, line);
  }
});

test("info escapes the names of the files in a bundle", () => {
  const run = cli("info", bundle(renameFile));
  assert.equal(run.status, 0, run.stderr);
  const lines = linesOf(run.stdout);
  const unchanged = bundle(() => {});
  const clean = linesOf(cli("info", unchanged).stdout);
  assert.deepEqual(
    lines,
    clean.map((line) => line.replace(PATH, ESCAPED_PATH)),
  );
  assert.ok(lines.some((line) => line.startsWith(`  ${ESCAPED_PATH}`)));
});

test("a file in a bundle that does not parse is one error line", () => {
  const input = bundle((bytes) => {
    renameFile(bytes);
    damageFile(bytes);
  });
  for (const [status, ...args] of [
    [1, "ls", input],
    [2, "diff", input, input],
  ] as const) {
    const run = cli(...args);
    assert.deepEqual([run.status, run.stdout], [status, ""]);
    const [line, ...more] = linesOf(run.stderr);
    assert.deepEqual(more, []);
    assert.ok(line!.startsWith("error: "), line);
    assert.ok(line!.includes(ESCAPED_PATH), line);
  }
});

test("an input that cannot be read is one error line, its path escaped", () => {
  const missing = join(tempDir(), CONTROL_PATH);
  for (const [status, ...args] of [
    [1, "ls", missing],
    [2, "diff", missing, missing],
  ] as const) {
    const run = cli(...args);
    assert.equal(run.status, status);
    const [line, ...more] = linesOf(run.stderr);
    assert.deepEqual(more, []);
    assert.ok(line!.startsWith("error: "), line);
    assert.ok(line!.includes(ESCAPED_PATH), line);
  }
});

const HINT = "Run unity-asset-reader-cli --help for usage.";

test("dump escapes the files a path id is in, and the --file it is not in", () => {
  const dir = tempDir();
  const bytes = Buffer.from(BUNDLE);
  renameFile(bytes);
  for (const name of ["a.bundle", "b.bundle"]) writeFileSync(join(dir, name), bytes);
  const several = cli("dump", dir, "--path-id", `${ID}`);
  assert.equal(several.status, 2);
  const [line, ...more] = linesOf(several.stderr);
  assert.deepEqual(more, [HINT]);
  assert.ok(line!.startsWith(`error: path id ${ID} is in several files (${ESCAPED_PATH}`), line);

  const none = cli("dump", dir, "--path-id", `${ID}`, "--file", CONTROL_PATH);
  assert.equal(none.status, 1);
  assert.deepEqual(linesOf(none.stderr), [
    `error: no object with path id ${ID} in ${ESCAPED_PATH}`,
  ]);
});

test("a wrong command line is one error line, then the usage hint", () => {
  const unknown = cli(CONTROL_PATH);
  assert.equal(unknown.status, 2);
  assert.deepEqual(linesOf(unknown.stderr), [`error: unknown command "${ESCAPED_PATH}"`, HINT]);

  // Node's message for this has several lines.
  const ambiguous = cli("ls", "in.bundle", "--type", "-x");
  assert.equal(ambiguous.status, 2);
  const [line, ...more] = linesOf(ambiguous.stderr);
  assert.deepEqual(more, [HINT]);
  assert.match(line!, /^error: Option '--type' argument is ambiguous\. \S/);
  assert.ok(!line!.includes("\\u"), line);
});
