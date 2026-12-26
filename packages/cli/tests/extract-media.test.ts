// extract --type Font,VideoClip (#401): the font and video files, against AssetStudio's
// ExportFont and ExportVideoClip (fixtures/BUILDING.md section 17, R12).
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadPath } from "unity-asset-reader-node";

import { sha256 } from "../../../fixtures/helpers.js";
import { cli, EDITOR, fixture, tempDir, written } from "./helpers.js";

interface Exported {
  size: number;
  sha256: string;
  extension: string;
}
interface Golden {
  class: string;
  input: { name: string };
  font?: Exported;
  video?: Exported;
}
const goldens = (
  JSON.parse(
    readFileSync(
      new URL("../../../fixtures/assetstudio-export-goldens.json", import.meta.url),
      "utf8",
    ),
  ) as { fixtures: Record<string, Record<string, Record<string, Golden>>> }
).fixtures;

test("extract writes the font and video files AssetStudio exports", () => {
  let count = 0;
  for (const [bundle, objects] of Object.entries(goldens)) {
    const media = Object.values(objects)
      .flatMap((file) => Object.values(file))
      .filter((entry) => entry.class === "Font" || entry.class === "VideoClip");
    if (media.length === 0 || !existsSync(fixture(bundle))) continue;
    const out = tempDir();
    const run = cli("extract", fixture(bundle), "-o", out, "--type", "Font,VideoClip");
    assert.equal(run.status, 0, run.stderr);
    const files = written(out);
    assert.equal(files.size, media.length, bundle);
    for (const entry of media) {
      const { size, sha256: hash, extension } = (entry.font ?? entry.video)!;
      const bytes = files.get(`${entry.class}/${entry.input.name}${extension}`);
      assert.ok(bytes, `${bundle}: ${[...files.keys()].join()}`);
      assert.deepEqual({ size: bytes.length, sha256: sha256(bytes) }, { size, sha256: hash });
      count++;
    }
  }
  // Every one of them; font-video-export-goldens.test.ts of core has the same number.
  assert.equal(count, 24);
});

test("without --type, fonts and videos are still not written", () => {
  const out = tempDir();
  cli("extract", fixture(`${EDITOR}/lz4`), "-o", out);
  const folders = new Set([...written(out).keys()].map((file) => file.split("/")[0]));
  assert.ok(folders.has("TextAsset"));
  for (const type of ["Font", "VideoClip"]) assert.ok(!folders.has(type), type);
});

test("a font with the OTTO magic is .otf, and one without a font file is skipped", () => {
  const env = loadPath(fixture(`${EDITOR}/lz4/font`));
  const font = [...env.assets("Font")][0]!;
  const file = env.files.find(({ path }) => path === font.file)!;
  const fontData = Buffer.from(font.data.fontData);
  const at = Buffer.from(file.data).indexOf(fontData);
  assert.ok(at > 0);
  const extract = (patch: (data: Buffer) => void) => {
    const data = Buffer.from(file.data);
    patch(data);
    const dir = tempDir();
    writeFileSync(join(dir, file.path), data);
    const out = join(dir, "out");
    const run = cli("extract", join(dir, file.path), "-o", out, "--type", "Font");
    return { run, files: [...written(out).keys()] };
  };
  const otf = extract((data) => data.write("OTTO", at, "latin1"));
  assert.deepEqual(otf.files, [`Font/${font.name}.otf`], otf.run.stderr);

  // Without the font data: its length 0, the fields after it moved up, the object that much shorter.
  const empty = extract((data) => {
    const { pathId, byteStart, byteSize } = font.reader;
    const gone = (fontData.length + 3) & ~3;
    data.writeInt32LE(0, at - 4);
    data.copyWithin(at, at + gone, byteStart + byteSize);
    // Its entry in the object table (format 22): path id, 64-bit offset, size.
    const entry = Buffer.alloc(8);
    entry.writeBigInt64LE(pathId);
    const size = data.indexOf(entry) + 16;
    assert.equal(data.readUInt32LE(size), byteSize);
    data.writeUInt32LE(byteSize - gone, size);
  });
  assert.equal(empty.run.status, 0, empty.run.stderr);
  assert.deepEqual(empty.files, []);
  assert.match(empty.run.stderr, /^skipped: Font "glyphs" .*: no font file in it/m);
});
