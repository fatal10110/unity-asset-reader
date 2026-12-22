// Time and peak memory of core's loading path (#395). Not part of `verify`: the
// numbers depend on the machine, so run it before and after a change and compare.
//
//   npm run build -w unity-asset-reader
//   node scripts/bench-load.mjs [<path to a build's dist/index.mjs>]
//
// Every case runs in a process of its own. `time` is the fastest run, the one
// other work on the machine disturbed least. `peak` is the most resident memory
// the process held in the first run, Node.js and the input included. `kept` is the
// JavaScript heap the result of a run holds, without the bytes of the files.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { compress } from "lzma1";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
const FIXTURES = join(ROOT, "fixtures/bundles");
const MIB = 2 ** 20;
/** Output size of the synthetic cases; the fixtures are too small to show a peak. */
const SIZE = 64 * MIB;

/** Every fixture bundle, with the gzip layer `load()` refuses taken off. */
function fixtures() {
  return readdirSync(FIXTURES, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => ({
      name: path,
      data: path.endsWith(".gz") ? gunzipSync(readFileSync(path)) : readFileSync(path),
    }));
}

/** Big-endian integers of `size` bytes, as bundle and pre-2022 file headers hold them. */
function be(size, ...values) {
  const out = Buffer.alloc(size * values.length);
  values.forEach((value, i) => {
    if (size === 8) out.writeBigInt64BE(BigInt(value), i * 8);
    else if (size === 4) out.writeInt32BE(value, i * 4);
    else out.writeUInt16BE(value, i * 2);
  });
  return out;
}

/** An LZ4 block of `matchLength`-byte matches, `literals` new bytes before each. */
function lz4Block(matchLength, literals) {
  const sequence = matchLength + literals;
  const count = Math.floor((SIZE - 80) / sequence);
  const parts = [Buffer.from([0xf0, 64 - 15]), Buffer.alloc(64, "0123456789abcdef")];
  // The 64 literals above and the first match are one sequence.
  parts.push(Buffer.from([64, 0]));
  let written = 64 + 4;
  const one = Buffer.concat([
    Buffer.from([(literals << 4) | (matchLength - 4)]),
    Buffer.alloc(literals, "xyz"),
    Buffer.from([64, 0]),
  ]);
  parts.push(Buffer.alloc(count * one.length, one));
  written += count * sequence;
  const tail = 12;
  parts.push(Buffer.from([tail << 4]), Buffer.alloc(tail, "tail"));
  return { data: Buffer.concat(parts), size: written + tail };
}

/** A UnityFS bundle of one block holding one resource file. */
function bundle(data, size, compression) {
  const info = Buffer.concat([
    Buffer.alloc(16),
    be(4, 1, size, data.length),
    be(2, compression),
    be(4, 1),
    be(8, 0, size),
    be(4, 0),
    Buffer.from("bench.resS\0"),
  ]);
  const head = Buffer.concat([
    Buffer.from("UnityFS\0"),
    be(4, 6),
    Buffer.from("5.x.x\x002018.4.0f1\0"),
  ]);
  const total = head.length + 20 + info.length + data.length;
  return Buffer.concat([head, be(8, total), be(4, info.length, info.length, 0x40), info, data]);
}

/** A format 15 (Unity 5.0) file, whose objects name their type by class id. */
function format15(typeCount, objectCount) {
  const types = [];
  for (let i = 0; i < typeCount; i++) types.push(be(4, 1000 + i), Buffer.alloc(16));
  const objects = Buffer.alloc(objectCount * 28);
  for (let i = 0; i < objectCount; i++) {
    const at = i * 28;
    const classId = 1000 + (i % typeCount);
    objects.writeBigInt64BE(BigInt(i + 1), at);
    objects.writeInt32BE(classId, at + 16);
    objects.writeUInt16BE(classId, at + 20);
    objects.writeInt16BE(-1, at + 22);
  }
  const front = Buffer.concat([
    Buffer.from("5.0.0f4\0"),
    be(4, 19),
    Buffer.from([0]),
    be(4, typeCount),
    ...types,
    be(4, objectCount),
  ]);
  // The object table is aligned to 4 bytes of the file, and so is every record.
  const pad = Buffer.alloc((4 - ((20 + front.length) % 4)) % 4);
  const tail = Buffer.concat([be(4, 0, 0), Buffer.from([0])]);
  const metadata = Buffer.concat([front, pad, objects, tail]);
  const total = 20 + metadata.length;
  const bigEndian = Buffer.from([1, 0, 0, 0]);
  return Buffer.concat([be(4, metadata.length, total, 15, total), bigEndian, metadata]);
}

/** Load every fixture into one env, and read each asset's data, then `done` with it. */
function readAssets(load, done) {
  const files = fixtures();
  return () => {
    const env = load(files);
    for (const asset of env.assets()) {
      try {
        asset.data;
      } catch {
        // Some fixtures hold objects that cannot be read, to test just that.
      }
      done(asset);
    }
    return env;
  };
}

/** Each case prepares its input and returns the work to measure. */
const CASES = {
  "fixtures: load": ({ load }) => {
    const files = fixtures();
    return () => files.map((file) => load([file]));
  },
  "fixtures: read every type tree": ({ load, readTypeTree }) => {
    const objects = fixtures()
      .flatMap((file) => load([file]).objects)
      .filter((object) => object.serializedType?.nodes?.length);
    return () => {
      for (const object of objects) readTypeTree(object);
    };
  },
  'fixtures: assets("Texture2D")': ({ load }) => {
    const files = fixtures();
    return () => {
      const env = load(files);
      for (const _ of env.assets("Texture2D"));
      return env;
    };
  },
  "fixtures: data of every asset": ({ load }) => readAssets(load, () => {}),
  // A build without `release()` keeps the data, so the two builds compare as they are.
  "fixtures: data of every asset, released": ({ load }) =>
    readAssets(load, (asset) => asset.release?.()),
  "100,000 objects: assets()": ({ load }) => {
    const input = format15(100, 100_000);
    return () => {
      const env = load(input);
      for (const _ of env.assets());
      return env;
    };
  },
  '100,000 objects: assets("Texture2D")': ({ load }) => {
    const input = format15(100, 100_000);
    return () => {
      const env = load(input);
      for (const _ of env.assets("Texture2D"));
      return env;
    };
  },
  "LZ4 block, 4-byte matches": ({ decompressLz4 }) => {
    const { data, size } = lz4Block(4, 0);
    return () => decompressLz4(data, size);
  },
  "LZ4 block, 8-byte matches": ({ decompressLz4 }) => {
    const { data, size } = lz4Block(8, 0);
    return () => decompressLz4(data, size);
  },
  "LZ4 block, 6 literals + 10-byte matches": ({ decompressLz4 }) => {
    const { data, size } = lz4Block(10, 6);
    return () => decompressLz4(data, size);
  },
  "single-block LZ4 bundle": ({ load }) => {
    const { data, size } = lz4Block(18, 0);
    const input = bundle(data, size, 2);
    return () => load(input);
  },
  "single-block LZMA bundle": ({ load }) => {
    const packed = Buffer.from(compress(Buffer.alloc(SIZE, "0123456789abcdef"), 1));
    // `.lzma` is 5 property bytes, the size in 8, then the stream; UnityFS drops the size.
    const input = bundle(Buffer.concat([packed.subarray(0, 5), packed.subarray(13)]), SIZE, 1);
    return () => load(input);
  },
  "format 15 file, 100 types, 100,000 objects": ({ readSerializedFile }) => {
    const input = format15(100, 100_000);
    return () => readSerializedFile(input);
  },
};

/** A case runs at least this often and for this long, so that it is measured compiled. */
const MIN_RUNS = 5;
const MIN_MS = 3000;

if (process.argv[3] === undefined) {
  const entry = resolve(process.argv[2] ?? join(ROOT, "packages/core/dist/index.mjs"));
  console.log("| case | time, ms | peak, MiB | kept, MiB |\n|---|---:|---:|---:|");
  for (const name of Object.keys(CASES)) {
    const args = ["--expose-gc", fileURLToPath(import.meta.url), entry, name];
    const { status, stdout } = spawnSync(process.execPath, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    });
    if (status !== 0) process.exit(1);
    const { ms, peak, kept } = JSON.parse(stdout);
    const memory = `${(peak / MIB).toFixed(0)} | ${(kept / MIB).toFixed(1)}`;
    console.log(`| ${name} | ${ms.toFixed(1)} | ${memory} |`);
  }
} else {
  const core = await import(pathToFileURL(process.argv[2]).href);
  const run = CASES[process.argv[3]](core);
  globalThis.gc();
  // Linux: forget the peak that preparing the input reached. Elsewhere a case whose
  // preparation takes more memory than its run reports too high a peak.
  if (process.platform === "linux") writeFileSync("/proc/self/clear_refs", "5");
  let ms = Infinity;
  let peak = 0;
  let total = 0;
  for (let i = 0; i < MIN_RUNS || total < MIN_MS; i++) {
    const start = performance.now();
    run();
    const took = performance.now() - start;
    ms = Math.min(ms, took);
    total += took;
    if (i === 0) peak = process.resourceUsage().maxRSS * 1024;
    globalThis.gc();
  }
  // After the runs, so that compiled code and what core sets up once do not count. A
  // compilation still under way holds the last run's result: wait until it is done.
  await new Promise((done) => setTimeout(done, 200));
  globalThis.gc();
  const before = process.memoryUsage().heapUsed;
  // Global, so that the result is not collected before it is measured.
  globalThis.result = run();
  globalThis.gc();
  const kept = process.memoryUsage().heapUsed - before;
  console.log(JSON.stringify({ ms, peak, kept }));
}
