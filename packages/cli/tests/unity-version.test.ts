// `--unity-version`, for files that do not record the version of the editor that built them (#528).

import assert from "node:assert/strict";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";

import { loadPath } from "unity-asset-reader-node";

import { cli, CLI, EDITOR, fixture, tempDir, written } from "./helpers.js";

const VERSION = "2019.4.41f2";
const STRIPPED = fixture(`editor/${VERSION}/stripped/font`);
const TEXTURE = fixture(`editor/${VERSION}/uncompressed/texture`);
const NO_TYPE_TREES = fixture(`editor/${VERSION}/lz4-notypetree/texture`);

/**
 * `uncompressed/texture`, a 4 x 4 RGBA32 picture, as `AssetBundleStripUnityVersion` leaves a
 * bundle: "0.0.0" for the version in the bundle header and in the SerializedFile. The committed
 * stripped bundles have no texture with pixels, only a font's empty one.
 *
 * Every size and offset in the file stays true but the bundle's own size, which is corrected.
 */
function strippedTexture(): Buffer {
  const bundle = readFileSync(TEXTURE);
  const recorded = Buffer.from(`${VERSION}\0`);
  const stripped = Buffer.from("0.0.0\0");
  const revision = bundle.indexOf(recorded);
  const inFile = bundle.indexOf(recorded, revision + 1);
  assert.ok(revision > 0 && inFile > 0 && bundle.indexOf(recorded, inFile + 1) === -1);

  // The SerializedFile's metadata moves up by 6 bytes to its object table, whose entries are
  // aligned to 4. What that leaves free is before the objects, which stay where they are.
  const file = inFile - 20; // the header of format 21 has 20 bytes
  const dataOffset = bundle.readUInt32BE(file + 12);
  const textureId = Buffer.alloc(8);
  textureId.writeBigInt64LE(2229888321255208862n);
  // The second of two entries, of 20 bytes each; their count is in front, maybe padded.
  const table = bundle.indexOf(textureId, inFile) - 20;
  assert.ok(table > inFile);
  let count = table - 4;
  while (bundle.readInt32LE(count) !== 2) count--;
  const beforeTable = Buffer.concat([
    bundle.subarray(file, inFile),
    stripped,
    bundle.subarray(inFile + recorded.length, count + 4),
  ]);
  const metadata = Buffer.concat([
    beforeTable,
    Buffer.alloc(-beforeTable.length & 3),
    bundle.subarray(table, file + dataOffset),
  ]);
  const removed = dataOffset - metadata.length;
  assert.ok(removed === 4 || removed === 8);
  metadata.writeUInt32BE(metadata.readUInt32BE(0) - removed, 0);

  // The bundle header: its strings, then 20 bytes, aligned to 16.
  const sizes = revision + recorded.length;
  const header = Buffer.concat([
    bundle.subarray(0, revision),
    stripped,
    bundle.subarray(sizes, sizes + 20),
  ]);
  const result = Buffer.concat([
    header,
    Buffer.alloc(-header.length & 15),
    bundle.subarray((sizes + 20 + 15) & ~15, file),
    metadata,
    Buffer.alloc(removed),
    bundle.subarray(file + dataOffset),
  ]);
  result.writeBigInt64BE(BigInt(result.length), revision + stripped.length);
  return result;
}

test("extract --unity-version writes the texture of a file that records no version", () => {
  const input = join(tempDir(), "texture");
  writeFileSync(input, strippedTexture());
  assert.match(
    cli("info", input).stdout,
    /UnityFS, format 7, Unity 0\.0\.0,[^]*\nUnity version: 0/,
  );

  const refused = tempDir();
  const without = cli("extract", input, "-o", refused, "--type", "Texture2D");
  assert.match(without.stderr, /^unsupported: Texture2D "checker" .*unsupported Unity version: 0/);
  assert.equal(written(refused).size, 0);

  const [out, expected] = [tempDir(), tempDir()];
  const args = ["--type", "Texture2D", "--unity-version", VERSION];
  const run = cli("extract", input, "-o", out, ...args);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /^extract: 1 written, 0 skipped, 0 unsupported, 0 failed/);
  // The picture of the bundle as Unity built it, which extract.test.ts covers.
  cli("extract", TEXTURE, "-o", expected, "--type", "Texture2D");
  assert.deepEqual([...written(expected).keys()], ["Texture2D/checker.png"]);
  assert.deepEqual(written(out), written(expected));
});

for (const version of [VERSION, "2020.3.30f1", "6000.3.25f1"]) {
  test(`the Texture2D of the ${version} stripped bundle is refused only without the option`, () => {
    const args = [
      "extract",
      fixture(`editor/${version}/stripped/font`),
      "-o",
      tempDir(),
      "--type",
      "Texture2D",
    ];
    const without = cli(...args);
    assert.match(without.stderr, /^unsupported: .*; if you know it, pass --unity-version\n/);
    const run = cli(...args, "--unity-version", version);
    assert.equal(run.status, 0);
    // A font's texture, which Unity fills when the game runs.
    assert.match(run.stderr, /^skipped: Texture2D "Font Texture" .*: 0 x 0 image, no pixels\n/);
    assert.match(run.stderr, / 0 unsupported, 0 failed/);
  });
}

test("every command takes --unity-version", () => {
  const option = ["--unity-version", VERSION];
  const info = cli("info", STRIPPED, ...option);
  assert.equal(info.status, 0, info.stderr);
  assert.match(info.stdout, /\nUnity version: 2019\.4\.41f2\n/);
  const ls = cli("ls", STRIPPED, "--json", ...option);
  assert.equal(ls.status, 0, ls.stderr);
  assert.equal(ls.stdout, cli("ls", STRIPPED, "--json").stdout);
  const dump = cli("dump", STRIPPED, "--path-id", "1", ...option);
  assert.equal(dump.status, 0, dump.stderr);
  assert.equal(dump.stdout, cli("dump", STRIPPED, "--path-id", "1").stdout);
  // For `diff`, see the next test.
  assert.match(cli("--help").stdout, /--unity-version <version>/);
});

/**
 * A folder with the two files of `lz4-notypetree/texture`, unpacked, "0.0.0" for the version in
 * the SerializedFile. Without type trees, `diff` needs the version to read the texture's fields.
 */
function strippedWithoutTypeTrees(): string {
  const dir = tempDir();
  // After the version Unity writes a newline and a number, here 2.
  const recorded = Buffer.from(`${VERSION}\n2\0`);
  const stripped = Buffer.from("0.0.0\0");
  const removed = recorded.length - stripped.length;
  assert.equal(removed, 8); // so the metadata stays aligned to 4 when it moves up
  let changed = 0;
  for (const { path, data } of loadPath(NO_TYPE_TREES).files) {
    let file = Buffer.from(data);
    // The header of format 21 has 20 bytes; the version is next.
    if (file.indexOf(recorded) === 20) {
      const dataOffset = file.readUInt32BE(12);
      file = Buffer.concat([
        file.subarray(0, 20),
        stripped,
        file.subarray(20 + recorded.length, dataOffset),
        Buffer.alloc(removed), // the objects stay where they are
        file.subarray(dataOffset),
      ]);
      file.writeUInt32BE(file.readUInt32BE(0) - removed, 0);
      changed++;
    }
    writeFileSync(join(dir, path), file);
  }
  assert.equal(changed, 1);
  return dir;
}

test("diff needs it for a build that records none, as the old build and as the new", () => {
  const stripped = strippedWithoutTypeTrees();
  for (const builds of [
    [stripped, NO_TYPE_TREES],
    [NO_TYPE_TREES, stripped],
  ]) {
    const without = cli("diff", ...builds);
    assert.equal(without.status, 2);
    assert.equal(without.stdout, "");
    assert.match(
      without.stderr,
      /^error: .*Texture2D .*unsupported Unity version: 0\.0\.0 .*; if you know it, pass --unity-version\n$/,
    );
    const run = cli("diff", ...builds, "--unity-version", VERSION);
    assert.deepEqual(run, { status: 0, stdout: "", stderr: "" });
  }
});

test("a value that is not a Unity version is an error, exit status 1, 2 for diff", () => {
  const missing = join(tempDir(), "missing"); // checked before the input is read
  for (const value of ["latest", "2019", "0.0.0", ""]) {
    const stderr = `error: --unity-version takes a Unity version such as 2022.3.10f1, got "${value}"\n`;
    const option = ["--unity-version", value];
    assert.deepEqual(cli("extract", missing, "-o", tempDir(), ...option), {
      status: 1,
      stdout: "",
      stderr,
    });
    assert.deepEqual(cli("diff", missing, missing, ...option), { status: 2, stdout: "", stderr });
  }
  for (const command of ["ls", "info", "dump"]) {
    const run = cli(command, missing, "--unity-version", "latest");
    assert.equal(run.status, 1, command);
    assert.match(run.stderr, /^error: --unity-version takes/);
  }
});

test("--unity-version changes nothing on files that record their version", () => {
  const input = fixture(`${EDITOR}/lz4/texture`);
  const option = ["--unity-version", "2017.4.40f1"]; // nothing below can be read as this version
  const same = (...args: string[]) => assert.deepEqual(cli(...args, ...option), cli(...args));
  same("info", input);
  same("ls", input, "--json");
  same("dump", input, "--path-id", "1");
  same("diff", fixture(`editor/${VERSION}/diff/v1`), fixture(`editor/${VERSION}/diff/v2`));
  const [out, expected] = [tempDir(), tempDir()];
  cli("extract", input, "-o", out, ...option);
  cli("extract", input, "-o", expected);
  assert.equal(written(expected).size, 1);
  assert.deepEqual(written(out), written(expected));
});

test("a refusal for a version the file records does not name the option", () => {
  // A bundle with a mesh, saying it is from before 2019.1, the oldest mesh this tool reads.
  const input = join(tempDir(), "main");
  const bytes = readFileSync(fixture(`editor/${VERSION}/uncompressed/main`))
    .toString("latin1")
    .replaceAll(VERSION, "2018.4.36f1");
  writeFileSync(input, bytes, "latin1");
  const run = cli("extract", input, "-o", tempDir(), "--type", "Mesh");
  assert.match(run.stderr, /^unsupported: .*unsupported Unity version: 2018\.4\.36f1/);
  assert.doesNotMatch(run.stderr, /--unity-version/);
});

test("diff still exits 2 on a full standard output with the option in front", {
  skip: existsSync("/dev/full") ? false : "no /dev/full on this system",
}, () => {
  const [v1, v2] = ["v1", "v2"].map((name) => fixture(`editor/${VERSION}/diff/${name}`));
  const full = openSync("/dev/full", "w");
  const args = [CLI, "--unity-version", VERSION, "diff", v1!, v2!];
  const run = spawnSync(process.execPath, args, { stdio: ["ignore", full, "ignore"] });
  closeSync(full);
  assert.equal(run.status, 2);
});
