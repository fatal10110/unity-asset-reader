// loadPath() with `onError`: a file or folder that cannot be read is left out
// and reported, and the others load (#384).

import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test, type TestContext } from "node:test";
import {
  CorruptError,
  diff,
  load,
  UnsupportedError,
  type Env,
  type Failure,
  type OnError,
} from "unity-asset-reader";

import { loadFixture } from "../../../fixtures/helpers.js";
import { loadPath, readPath } from "../src/index.js";

const tmp = mkdtempSync(join(tmpdir(), "unity-asset-reader-on-error-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

/** Write `files` (`/`-separated relative path → bytes) below a new folder. */
function folder(name: string, files: Record<string, Uint8Array>): string {
  const root = join(tmp, name);
  mkdirSync(root);
  for (const [path, data] of Object.entries(files)) {
    const full = join(root, ...path.split("/"));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
  }
  return root;
}

const bundle = loadFixture("editor/6000.3.25f1/lz4/main");
const [main] = load(bundle).files as [{ path: string; data: Uint8Array }];
/** The bundle whose one SerializedFile `main` names as an external. */
const [shared] = load(loadFixture("editor/6000.3.25f1/lz4/shared")).files as [
  { path: string; data: Uint8Array },
];
const zip = Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4);
/** Asset bytes that start like a gzip file, and are none. */
const gzipLike = Uint8Array.of(0x1f, 0x8b, ...Array.from({ length: 17 }, (_, i) => i));
/** A SerializedFile by its header, with metadata that does not parse. */
const corrupt = Uint8Array.from(main.data).fill(0xff, 48);

/** `loadPath()` with a callback, and what it has reported so far. */
function tolerant(path: string): { env: Env; reported: Failure[] } {
  const reported: Failure[] = [];
  return { env: loadPath(path, { onError: (failure) => void reported.push(failure) }), reported };
}

const paths = (env: Env) => env.files.map((f) => f.path);
const wheres = (failures: Failure[]) => failures.map((f) => f.where);

/** What `run` throws. */
function thrown(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  return assert.fail("did not throw");
}

/** Make `path` a link to nothing: an entry no user can read. False when links cannot be made. */
function dangle(t: TestContext, path: string): boolean {
  try {
    symlinkSync(join(tmp, "gone"), path, "file");
    return true;
  } catch {
    t.skip("cannot create symbolic links here");
    return false;
  }
}

test("a zip, a gzip-like .resS and a 2 GiB file do not stop a folder's bundle", (t) => {
  const root = folder("acceptance", {
    main: bundle,
    "notes.zip": zip,
    "shared.resS": gzipLike,
    "sub/big.resS": new Uint8Array(),
  });
  const big = join(root, "sub", "big.resS");
  t.after(() => rmSync(big, { force: true }));
  // Sparse: it takes no space on disk, and nothing reads it.
  truncateSync(big, 2_306_867_200);

  const { env, reported } = tolerant(root);
  assert.deepEqual(paths(env), [main.path, "shared.resS"]);
  assert.deepEqual(env.files[1]!.data, gzipLike);
  assert.equal(env.objects.length, load(bundle).objects.length);

  assert.deepEqual(wheres(reported), [{ file: big }, { file: join(root, "notes.zip") }]);
  const [tooBig, zipped] = reported.map((f) => f.error) as [UnsupportedError, UnsupportedError];
  assert.ok(tooBig instanceof UnsupportedError);
  assert.equal(tooBig.kind, "file size");
  assert.equal(tooBig.found, 2_306_867_200);
  assert.equal(
    tooBig.message,
    `${big}: unsupported file size: 2306867200 (above the 2147483647 byte limit)`,
  );
  assert.ok(zipped instanceof UnsupportedError);
  assert.match(zipped.message, /notes\.zip: unsupported container: zip/);
  assert.deepEqual(env.errors, reported);
  assert.equal(env.errors, env.errors);

  const skipped = loadPath(root, { onError: "skip" });
  assert.deepEqual(paths(skipped), paths(env));
  assert.deepEqual(skipped.errors, reported);

  // The default is strict, and throws the same error.
  assert.deepEqual(
    thrown(() => loadPath(root)),
    tooBig,
  );
  assert.deepEqual(
    thrown(() => loadPath(root, { onError: "throw" })),
    tooBig,
  );
  rmSync(big);
  assert.deepEqual(
    thrown(() => loadPath(root)),
    zipped,
  );
});

test("a resource file that starts like gzip is not inflated, as a sidecar or split either", () => {
  const root = folder("gzip-like", {
    [main.path]: main.data,
    [`${main.path}.resS.split0`]: gzipLike.subarray(0, 10),
    [`${main.path}.resS.split1`]: gzipLike.subarray(10),
    [`${main.path}.resource`]: gzipLike,
  });
  const env = loadPath(join(root, main.path));
  assert.deepEqual(paths(env), [main.path, `${main.path}.resS`, `${main.path}.resource`]);
  assert.deepEqual(env.files[1]!.data, gzipLike);
  assert.deepEqual(env.files[2]!.data, gzipLike);
  assert.deepEqual(env.errors, []);
});

test("an error names the file when its path occurs in the message by chance", (t) => {
  const root = folder("chance", {
    "big/size": new Uint8Array(),
    "phrase/unsupported file size": new Uint8Array(),
    "split/file.split0": new Uint8Array(),
    "gzip/gzip": gzipLike,
    "gap/split.split1": zip,
    "corrupt/a": corrupt,
  });
  const cwd = process.cwd();
  t.after(() => process.chdir(cwd));
  /** What each way to load `name` from its own folder says, given it is one message. */
  const message = (dir: string, name: string): string => {
    process.chdir(join(root, dir));
    const strict = thrown(() => loadPath(name)).message;
    assert.equal(thrown(() => loadPath(".")).message, strict);
    assert.deepEqual(
      loadPath(name, { onError: "skip" }).errors.map((f) => f.error.message),
      [strict],
    );
    return strict;
  };

  const tooBig = "unsupported file size: 2306867200 (above the 2147483647 byte limit)";
  for (const [dir, name] of [
    ["big", "size"],
    ["phrase", "unsupported file size"],
    ["split", "file.split0"],
  ] as const) {
    const big = join(root, dir, name);
    t.after(() => rmSync(big, { force: true }));
    truncateSync(big, 2_306_867_200);
    assert.equal(message(dir, name), `${name}: ${tooBig}`);
  }
  assert.match(message("gzip", "gzip"), /^gzip: gzip stream of 19 bytes failed to inflate/);
  assert.equal(
    message("gap", "split.split1"),
    "split: split file is missing part .split0 (found .split1)",
  );

  // load() reports this one under `onError`, so only the strict message is ours.
  process.chdir(join(root, "corrupt"));
  assert.match(thrown(() => loadPath("a")).message, /^a: read of 4 bytes at offset /);
});

test("a file and a subfolder without read permission are left out", (t) => {
  const root = folder("permissions", {
    main: bundle,
    "locked.bin": zip,
    "private/inside": bundle,
  });
  const locked = [join(root, "locked.bin"), join(root, "private")] as const;
  chmodSync(tmp, 0o755);
  for (const path of locked) chmodSync(path, 0o000);
  // Permissions do not stop root, so read as another user when it runs this.
  const asRoot = process.getuid?.() === 0;
  if (asRoot) process.seteuid!(65534);
  t.after(() => {
    if (asRoot) process.seteuid!(0);
    for (const path of locked) chmodSync(path, 0o755);
  });
  if (process.platform === "win32") {
    t.skip("no such permissions on Windows");
    return;
  }

  const { env, reported } = tolerant(root);
  assert.deepEqual(paths(env), [main.path]);
  // Folders are listed before any file is read.
  assert.deepEqual(wheres(reported), [{ file: locked[1] }, { file: locked[0] }]);
  for (const { where, error } of reported) {
    assert.equal((error as NodeJS.ErrnoException).code, "EACCES");
    assert.ok(error.message.includes(where.file!), error.message);
  }
  assert.deepEqual(env.errors, reported);
  assert.equal((thrown(() => loadPath(root)) as NodeJS.ErrnoException).path, locked[1]);

  // The folder given is not one of the items.
  assert.equal(
    (thrown(() => loadPath(locked[1], { onError: "skip" })) as NodeJS.ErrnoException).code,
    "EACCES",
  );
  // The file given is one, as an input of load() is.
  const only = loadPath(locked[0], { onError: "skip" });
  assert.deepEqual([paths(only), wheres(only.errors)], [[], [{ file: locked[0] }]]);
});

test("a split file is left out whole, and once, when a part is missing or unreadable", (t) => {
  const root = folder("split", {
    main: bundle,
    "gap.resS.split0": gzipLike,
    "gap.resS.split2": gzipLike,
    "short.resS.split0": gzipLike,
  });
  const part = join(root, "short.resS.split1");
  if (!dangle(t, part)) return;

  const { env, reported } = tolerant(root);
  assert.deepEqual(paths(env), [main.path]);
  assert.deepEqual(wheres(reported), [
    { file: join(root, "gap.resS") },
    { file: join(root, "short.resS") },
  ]);
  assert.ok(reported[0]!.error instanceof CorruptError);
  assert.match(reported[0]!.error.message, /gap\.resS: split file is missing part \.split1/);
  // The error names the part.
  assert.equal((reported[1]!.error as NodeJS.ErrnoException).code, "ENOENT");
  assert.ok(reported[1]!.error.message.includes(part));
});

test("a SerializedFile that does not parse is reported when it is parsed, after the rest", () => {
  const root = folder("corrupt", { "a/bad.assets": corrupt, "b.gz": gzipLike, main: bundle });
  const { env, reported } = tolerant(root);
  const gz = { file: join(root, "b.gz") };
  assert.deepEqual(wheres(reported), [gz]);
  assert.deepEqual(paths(env), ["a/bad.assets", main.path]);

  assert.equal(env.objects.length, load(bundle).objects.length);
  assert.deepEqual(wheres(reported), [gz, { file: join(root, "a", "bad.assets") }]);
  assert.deepEqual(env.errors, reported);
  // Core still knows the env.
  assert.deepEqual(diff(env, env), []);
});

test("an AssetBundle object that cannot be read is reported with its path on disk (#433)", () => {
  const [own] = load(main).assets("AssetBundle");
  const unreadable = Uint8Array.from(main.data);
  unreadable.fill(0xff, own!.reader.byteStart, own!.reader.byteStart + 16);
  const root = folder("assetbundle", { "a/bad.assets": unreadable, main: bundle });
  const [path] = [...load(bundle).assets()].flatMap((a) => a.path ?? []);
  assert.throws(() => loadPath(root).get(path!), CorruptError);

  const { env, reported } = tolerant(root);
  assert.equal(env.get(path!)?.path, path);
  const where = { file: join(root, "a", "bad.assets"), pathId: own!.pathId };
  assert.deepEqual(wheres(reported), [where]);
  assert.deepEqual(env.errors, reported);
  // Complete when it is the first thing read, too.
  assert.deepEqual(wheres(loadPath(root, { onError: "skip" }).errors), [where]);
});

test("a failure inside a container keeps the place load() gives it", () => {
  const root = folder("container", { "sub/cut.bundle": bundle.subarray(0, 100), main: bundle });
  // A UnityWebData file holding the bundle cut short.
  const name = Buffer.from("data.unity3d");
  const signature = Buffer.from("UnityWebData1.0\0");
  const table = Buffer.alloc(16);
  const head = signature.length + table.length + name.length;
  [head, head, 100, name.length].forEach((value, i) => table.writeInt32LE(value, i * 4));
  writeFileSync(
    join(root, "sub", "game.data"),
    Buffer.concat([signature, table, name, bundle.subarray(0, 100)]),
  );
  const { env, reported } = tolerant(root);
  assert.deepEqual(paths(env), [main.path]);
  assert.deepEqual(wheres(reported), [
    { file: join(root, "sub", "cut.bundle") },
    { file: "data.unity3d", container: "sub/game.data" },
  ]);
  assert.deepEqual(env.errors, reported);
});

test("one file: an unreadable external or sidecar is left out and reported once", (t) => {
  // Both files look for the same `<stem>.resource`.
  const own = `${shared.path}.assets`;
  const root = folder("externals", { [own]: main.data, [shared.path]: shared.data });
  const sidecar = join(root, `${shared.path}.resource`);
  if (!dangle(t, sidecar)) return;

  const first = tolerant(join(root, own));
  assert.deepEqual(paths(first.env), [shared.path, own]);
  assert.deepEqual(wheres(first.env.errors), [{ file: sidecar }]);
  assert.deepEqual(first.env.errors, first.reported);

  writeFileSync(join(root, shared.path), gzipLike);
  const second = tolerant(join(root, own));
  assert.deepEqual(paths(second.env), [own]);
  assert.deepEqual(wheres(second.reported), [{ file: sidecar }, { file: join(root, shared.path) }]);
  assert.ok(second.env.objects.length > 0);
});

test("one file: metadata that does not parse is reported by load(), once", () => {
  const root = folder("metadata", { "bad.assets": corrupt, "bad.assets.resS": gzipLike });
  const path = join(root, "bad.assets");
  const { env, reported } = tolerant(path);
  assert.deepEqual(paths(env), ["bad.assets", "bad.assets.resS"]);
  assert.deepEqual(reported, []);
  assert.deepEqual(wheres(env.errors), [{ file: path }]);
  assert.deepEqual(reported, env.errors);
});

test("what is not one file's own failure throws in every mode", () => {
  const root = folder("arguments", { main: bundle, "b.gz": gzipLike });
  const missing = join(root, "missing");
  assert.equal(
    (thrown(() => loadPath(missing, { onError: "skip" })) as NodeJS.ErrnoException).code,
    "ENOENT",
  );
  for (const onError of ["ignore", null, 1]) {
    assert.throws(() => loadPath(missing, { onError: onError as OnError }), {
      name: "TypeError",
      message: `loadPath: onError must be "throw", "skip" or a function, got ${onError}`,
    });
  }
  const stop = new Error("stop");
  assert.equal(
    thrown(() =>
      loadPath(root, {
        onError: () => {
          throw stop;
        },
      }),
    ),
    stop,
  );
});

test("a folder of 130,000 files does not overflow the stack", () => {
  const root = folder("many", {});
  mkdirSync(join(root, "sub"));
  for (let i = 0; i < 130_000; i++) writeFileSync(join(root, "sub", String(i)), "");
  assert.equal(readPath(root).length, 130_000);
});
