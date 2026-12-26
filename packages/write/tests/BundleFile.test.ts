import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type BundleHeader,
  readBundle,
  type StreamFile,
  UnsupportedError,
} from "unity-asset-reader";
import { writeBundle } from "../src/index.js";
import { fixtureBundles } from "./files.js";

const BUNDLES = fixtureBundles();

const HEADER = {
  signature: "UnityFS",
  version: 8,
  unityVersion: "5.x.x",
  unityRevision: "6000.3.25f1",
  flags: 0x243,
};

const file = (path: string, size: number, flags = 0): StreamFile => ({
  path,
  data: Uint8Array.from({ length: size }, (_, i) => (i * 7 + size) & 0xff),
  flags,
});

/** Write, check what must hold for every output, and read it back. */
function roundTrip(
  name: string,
  header: Pick<BundleHeader, keyof typeof HEADER>,
  files: StreamFile[],
): { out: Uint8Array; header: BundleHeader; dataStart: number } {
  const out = writeBundle(header, files);
  const back = readBundle(out);
  assert.equal(back.header.signature, "UnityFS", name);
  assert.equal(back.header.version, header.version, name);
  assert.equal(back.header.unityVersion, header.unityVersion, name);
  assert.equal(back.header.unityRevision, header.unityRevision, name);
  assert.equal(back.header.size, out.length, name);
  assert.equal(back.header.flags & ~0x240, 0, `${name}: codec, layout or encryption flags`);

  assert.deepEqual(
    back.files.map(({ path, flags }) => ({ path, flags })),
    files.map(({ path, flags }) => ({ path, flags })),
    name,
  );
  back.files.forEach(({ path, data }, i) => {
    assert.ok(Buffer.compare(data, files[i]!.data) === 0, `${name}: bytes of ${path}`);
  });

  assert.equal(back.blocks.length, 1, name);
  const [block] = back.blocks;
  assert.equal(block!.flags, 0x40, name);
  assert.equal(block!.compressedSize, block!.uncompressedSize, name);
  return { out, header: back.header, dataStart: out.length - block!.compressedSize };
}

test("every UnityFS fixture: the written bundle has the same paths, flags and bytes", () => {
  assert.ok(BUNDLES.length >= 50, `${BUNDLES.length} bundles`);
  const formats = new Set<number>();
  for (const { name, data } of BUNDLES) {
    const { header, files } = readBundle(data);
    formats.add(header.version);
    roundTrip(name, header, files);
  }
  assert.deepEqual([...formats].sort(), [6, 7, 8]);
});

test("the data of an uncompressed editor bundle is written as the editor wrote it", () => {
  let checked = 0;
  for (const { name, data } of BUNDLES) {
    const { header, blocks, files } = readBundle(data);
    if (!name.startsWith("editor") || blocks.some(({ flags }) => (flags & 0x3f) !== 0)) continue;
    const out = writeBundle(header, files);
    // Same block, so the same padding between and after the files; same flags on it.
    assert.deepEqual(readBundle(out).blocks, blocks, name);
    const size = blocks[0]!.compressedSize;
    assert.ok(Buffer.compare(out.subarray(-size), data.subarray(-size)) === 0, name);
    checked++;
  }
  assert.ok(checked >= 20, `${checked} bundles`);
});

test("several blocks, an empty file and a non-ASCII name round-trip", () => {
  const { header, blocks, files } = readBundle(
    BUNDLES.find(({ name }) => /6000\.6\.4f1.sprite.sprites$/.test(name))!.data,
  );
  assert.ok(blocks.length > 1);
  roundTrip("sprites", header, [
    file("empty at the start", 0),
    ...files,
    file("CAB-текстура-絵-🎨.resS", 200_000),
    file("empty", 0, 4),
    file("odd", 3, 0xffffffff),
  ]);
});

test("a bundle with no files, or only empty ones, round-trips", () => {
  roundTrip("no files", HEADER, []);
  roundTrip("empty files", HEADER, [file("a", 0), file("b", 0)]);
});

// [format version, revision, flags of the original, flags written, header padded]
const LAYOUTS: [number, string, number, number, boolean][] = [
  [6, "5.6.7f1", 0x42, 0x40, false],
  [6, "2019.4.14f1", 0xc3, 0x40, false],
  [6, "2019.4.15f1", 0x43, 0x40, true],
  [6, "2022.3.0f1", 0x42, 0x40, false],
  [6, "2022.3.0f1", 0x242, 0x240, false],
  [7, "2019.4.41f2", 0x243, 0x40, true],
  [7, "2020.3.33f1", 0x243, 0x40, true],
  [7, "2020.3.34f1", 0x243, 0x240, true],
  [7, "2021.2.19f1", 0x243, 0x40, true],
  [7, "2021.3.1f1", 0x243, 0x40, true],
  [7, "2021.3.2f1", 0x243, 0x240, true],
  [7, "2022.1.0f1", 0x243, 0x40, true],
  [7, "2022.1.1f1", 0x243, 0x240, true],
  [8, "2023.1.0f1", 0x243, 0x240, true],
  [8, "6000.3.25f1", 0x243, 0x240, true],
  [8, "6000.3.25f1", 0x43, 0x40, true],
  // Stripped revisions: read as a new editor.
  [7, "0.0.0", 0x43, 0x40, true],
  [8, "0.0.0", 0x243, 0x240, true],
  [8, "", 0x243, 0x240, true],
  // Encryption bits, old and new, are never written.
  [7, "2020.3.33f1", 0x1743, 0x40, true],
  [8, "6000.3.25f1", 0x1743, 0x240, true],
];

for (const [version, unityRevision, flags, expected, padded] of LAYOUTS) {
  const name = `format ${version}, revision "${unityRevision}", flags 0x${flags.toString(16)}`;
  test(`${name}: writes flags 0x${expected.toString(16)}`, () => {
    // Paths of 16 lengths, so that padding cannot come out right by chance.
    for (let length = 1; length <= 16; length++) {
      const files = [file("p".repeat(length), 21, 4), file("b", 5)];
      const written = { ...HEADER, version, unityRevision, flags };
      const { header, dataStart } = roundTrip(name, written, files);
      assert.equal(header.flags, expected);

      const headerEnd = 8 + 4 + 6 + unityRevision.length + 1 + 20;
      const infoStart = padded ? Math.ceil(headerEnd / 16) * 16 : headerEnd;
      const infoEnd = infoStart + header.compressedBlocksInfoSize;
      assert.equal(dataStart, expected & 0x200 ? Math.ceil(infoEnd / 16) * 16 : infoEnd);
    }
  });
}

test("the output does not share memory with the input", () => {
  const input = file("a", 32);
  const out = writeBundle(HEADER, [input]);
  const copy = out.slice();
  input.data.fill(0);
  assert.deepEqual(out, copy);
});

test("refuses bundles it does not write", () => {
  for (const signature of ["UnityRaw", "UnityWeb", "UnityArchive", ""]) {
    assert.throws(
      () => writeBundle({ ...HEADER, signature }, []),
      (error) => error instanceof UnsupportedError && /container to write/.test(error.message),
    );
  }
  for (const version of [3, 5, 9, 6.5]) {
    assert.throws(
      () => writeBundle({ ...HEADER, version }, []),
      (error) => error instanceof UnsupportedError && error.message.includes(String(version)),
    );
  }
});

test("refuses what would not read back", () => {
  for (const text of ["a\0b", "\ud800"]) {
    assert.throws(() => writeBundle(HEADER, [file(text, 1)]), /RangeError: a file path/);
    assert.throws(() => writeBundle({ ...HEADER, unityVersion: text }, []), /unityVersion/);
    assert.throws(() => writeBundle({ ...HEADER, unityRevision: text }, []), /unityRevision/);
  }
  for (const flags of [-1, 0.5, 2 ** 32]) {
    assert.throws(() => writeBundle(HEADER, [file("a", 1, flags)]), /RangeError: file "a"/);
  }
  // The same 1 GiB twice; never touched, so it takes no memory.
  const half = { path: "half", data: new Uint8Array(2 ** 30), flags: 0 };
  assert.throws(() => writeBundle(HEADER, [half, half]), /RangeError: the files take 2147483648/);
});
