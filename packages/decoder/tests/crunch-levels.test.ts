import assert from "node:assert";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import * as decoder from "../src/index.js";

// Mip levels of Crunch data (#347).

/**
 * The image data of `28_DXT1Crunched` in the repository's own
 * `fixtures/bundles/editor/6000.3.25f1/block/windows` bundle (fixtures/BUILDING.md section 8):
 * 32 x 16, six levels. The samples in `samples.zip` have one level.
 */
const DXT1_CRUNCHED = Buffer.from(
  "SHgAXvhgAAABZC3sACAAEAYBAAAAAAAAAAAAAAEAAAAAAABeAACKACAAAOgAACgACgAAAAAAAAAAAAAAAAAAAAAA" +
    "KwABEAAAATsAAAFMAAABUwAAAVgAAAFdAAABYQCCMEDDCDDEEx7NkpajjRXwRINgIDYAEACGJt0rDG7aJKQ8n124" +
    "lHjd2GXvfeQJgAgBsw2YBgg0H2MIcONb+st/0Kjyqp4nH4yGQzTKPOD42xqNalPu3MO65+3qu4YIJRGLik/D1Tq3" +
    "wP3ANGJAUDGurdSpuzUiFMrQPQyO7MlxbO8cg8IhIhx+/ABCbADADEBAAE48wqpAB3AGZdg3kAWXajyP49EfRtbW" +
    "1tSlKV2d2YACJikAAAAAwgwmngeRpB2ABA+iBgAAhClZeTi2UzH0ACpgAAAAEIMAMkr4JHKKTywpMFsDxXbcgBz/" +
    "0FiTGhN1wYgojlqM1gD69jr5wNjbzYBEkgA=",
  "base64",
);

/** Bytes of each level: blocks across x blocks down x 8, for 32x16, 16x8, 8x4, 4x2, 2x1, 1x1. */
const LEVEL_BYTES = [8 * 4 * 8, 4 * 2 * 8, 2 * 1 * 8, 8, 8, 8];

const UNPACKERS = [
  ["unpack_unity_crunch", decoder.unpack_unity_crunch],
  ["unpack_crunch", decoder.unpack_crunch],
] as const;

describe("Crunch mip levels (#347)", () => {
  for (const [name, unpack] of UNPACKERS) {
    it(`${name}: every level unpacks to its own blocks, level 0 by default`, async () => {
      const levels = await Promise.all(LEVEL_BYTES.map((_, level) => unpack(DXT1_CRUNCHED, level)));
      assert.deepStrictEqual(
        levels.map((level) => level?.length),
        LEVEL_BYTES,
      );
      assert.deepStrictEqual(await unpack(DXT1_CRUNCHED), levels[0]);
      // Not the start of level 0.
      for (const level of levels.slice(1)) {
        assert.notDeepStrictEqual(level, levels[0]!.subarray(0, level!.length));
      }
    });

    it(`${name}: a level the file does not have is null`, async () => {
      // 16 and up are past the most levels a Crunch file can have; 256 and 2 ** 32 are 0 when cut
      // to 8 or 32 bits.
      for (const level of [6, 7, 15, 16, 32, 255, 256, 2 ** 32, Infinity, -1, 0.5, 1.5, NaN]) {
        assert.strictEqual(await unpack(DXT1_CRUNCHED, level), null, `level ${level}`);
      }
      // Too short to hold the header's level count.
      assert.strictEqual(await unpack(DXT1_CRUNCHED.subarray(0, 16), 1), null);
    });
  }

  it("the last level is the image's mean colour", async () => {
    const blocks = await decoder.unpack_unity_crunch(DXT1_CRUNCHED, 5);
    const pixel = await decoder.decode_bc1(blocks!, 1, 1);
    // BGRA of level 5 in the uncrunched copy in the same bundle, 10_DXT1.
    assert.deepStrictEqual([...pixel!], [126, 127, 126, 255]);
  });

  it("a file with one level has no level 1", async () => {
    const zip = new AdmZip(join(dirname(fileURLToPath(import.meta.url)), "samples.zip"));
    const oneLevel = zip.getEntry("ETC_RGB4Crunched.data")!.getData();
    assert.ok(await decoder.unpack_unity_crunch(oneLevel, 0));
    assert.strictEqual(await decoder.unpack_unity_crunch(oneLevel, 1), null);
  });
});
