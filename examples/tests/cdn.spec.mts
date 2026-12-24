// Smoke test of examples/cdn.html (#35, plan §5): a bundle picked in the page
// is read in a Worker and its Texture2D drawn to the canvas, from plain static
// hosting with no COOP/COEP.
//
// By default the packages come from serve.mjs (`?local`), this repo's builds
// behind a stand-in for jsDelivr's `/+esm`, so CI tests the code of the
// commit. `CDN_LIVE=1` opens the page without `?local` instead: the Worker
// then imports the published packages from jsDelivr (#150). That needs the
// network and checks what is on npm, not this commit, so CI does not run it.
import { expect, test, type Page, type Worker } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
// Types only: Playwright loads fixtures/helpers.ts as CommonJS (the root
// package.json has no "type"), where its `import.meta.url` does not parse.
import type { Golden, GoldenTexture } from "../../fixtures/helpers.ts";

const LIVE = process.env.CDN_LIVE === "1";

const FIXTURES = new URL("../../fixtures/", import.meta.url);
const GOLDENS: Record<string, Golden> = JSON.parse(
  readFileSync(new URL("goldens.json", FIXTURES), "utf8"),
).fixtures;

const fixturePath = (name: string) => fileURLToPath(new URL(`bundles/${name}`, FIXTURES));

/** Rows in reverse order, as `reverseRows` in fixtures/helpers.ts. */
function reverseRows(rgba: Uint8Array, width: number): Uint8Array {
  const stride = width * 4;
  const out = new Uint8Array(rgba.length);
  for (let from = 0; from < rgba.length; from += stride) {
    out.set(rgba.subarray(from, from + stride), rgba.length - from - stride);
  }
  return out;
}

/** What the init script records in the page. */
interface Smoke {
  /** Every `ImageData` the page put on a canvas, as it was passed. */
  images: { width: number; height: number; data: number[] }[];
}

declare global {
  interface Window {
    smoke: Smoke;
  }
}

/** The golden of the one texture called `name` in fixture `fixture`. */
function goldenTexture(fixture: string, name: string): GoldenTexture {
  const found = Object.values(GOLDENS[fixture]!.serialized ?? {})
    .flatMap((file) => Object.values(file.textures ?? {}))
    .filter((texture) => texture.name === name);
  expect(found, `${fixture}: textures called ${name}`).toHaveLength(1);
  return found[0]!;
}

/** The last image the page put on the canvas, compared with its golden. */
async function expectLastImage(page: Page, texture: GoldenTexture): Promise<number[]> {
  const image = await page.evaluate(() => window.smoke.images.at(-1));
  expect(image).toBeDefined();
  expect([image!.width, image!.height]).toEqual([texture.width, texture.height]);
  // The page gets top-down rows; the goldens hash Unity's bottom-up order.
  const rgba = reverseRows(Uint8Array.from(image!.data), image!.width);
  expect(createHash("sha256").update(rgba).digest("hex")).toBe(texture.rgbaSha256);
  return image!.data;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const smoke: Smoke = { images: [] };
    window.smoke = smoke;
    // Record the pixels as the page hands them over: reading the canvas back
    // would not give them exactly, since canvases store alpha premultiplied.
    const put = CanvasRenderingContext2D.prototype.putImageData;
    CanvasRenderingContext2D.prototype.putImageData = function (
      this: CanvasRenderingContext2D,
      ...args: Parameters<typeof put>
    ) {
      const [image] = args;
      smoke.images.push({ width: image.width, height: image.height, data: Array.from(image.data) });
      return put.apply(this, args);
    } as typeof put;
  });
});

test("cdn.html reads a bundle in a Worker and draws its Texture2D", async ({ page }) => {
  const workers: Worker[] = [];
  page.on("worker", (worker) => workers.push(worker));

  const response = await page.goto(LIVE ? "/examples/cdn.html" : "/examples/cdn.html?local");
  expect(response?.ok()).toBe(true);

  await test.step("static hosting: no COOP/COEP, not cross-origin isolated (D6)", async () => {
    const headers = response!.headers();
    expect(headers["cross-origin-opener-policy"]).toBeUndefined();
    expect(headers["cross-origin-embedder-policy"]).toBeUndefined();
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(false);
  });

  // LZ4 bundle; the RGBA32 pixels are in its .resS node. Decoded in TS, but
  // initTexture still loads the WASM.
  const lz4 = "editor/6000.3.25f1/lz4/texture";
  const checker = goldenTexture(lz4, "checker");
  await page.setInputFiles("#file", fixturePath(lz4));
  // The first load fetches the packages and the WASM; a cold jsDelivr cache takes seconds.
  await expect(page.locator("#caption")).toHaveText("checker: 4 x 4", {
    timeout: LIVE ? 30_000 : undefined,
  });

  await test.step("the objects are listed", async () => {
    const objects = Object.values(GOLDENS[lz4]!.objects).flat();
    const rows = page.locator("#objects tbody tr");
    await expect(rows).toHaveCount(objects.length);
    await expect(rows.filter({ hasText: "Texture2D" })).toHaveCount(1);
    await expect(rows.filter({ hasText: "AssetBundle" })).toHaveCount(1);
  });

  await test.step("the canvas gets the golden pixels", async () => {
    await expectLastImage(page, checker);
    const size = await page.evaluate(() => {
      const canvas = document.getElementById("canvas") as HTMLCanvasElement;
      return [canvas.width, canvas.height];
    });
    expect(size).toEqual([4, 4]);
  });

  await test.step("Fields shows what the Worker's `get` answers", async () => {
    await page
      .getByRole("row", { name: /Texture2D/ })
      .getByRole("button", { name: "Fields" })
      .click();
    await expect(page.locator("#fields")).toContainText(`"width": ${checker.width}`);
    const shown = JSON.parse((await page.locator("#fields").textContent())!);
    expect([shown.name, shown.width, shown.height]).toEqual(["checker", 4, 4]);
  });

  // D4's point is that the sync parse never runs on the page's thread. With
  // fixtures this small a frame-timing check could not fail either way, so
  // the proof is structural: a Worker ran, and the page loaded no package.
  await test.step("the reader runs in the Worker, not on the page (D4)", async () => {
    const worker = workers.find((w) => new URL(w.url()).pathname === "/examples/cdn-worker.js");
    expect(worker).toBeDefined();
    // The page's own resource timeline: nothing of the packages is loaded on the main thread.
    const mainThread = await page.evaluate(() =>
      performance.getEntriesByType("resource").map((entry) => entry.name),
    );
    expect(mainThread.filter((url) => new URL(url).pathname.startsWith("/npm/"))).toEqual([]);

    // One core instance: the Worker's own import of unity-asset-reader and the
    // texture package's peer import of it are the same module URL. On jsDelivr
    // that fails when CORE_VERSION is not the exact version the texture
    // package's `/+esm` build imports.
    const inWorker = await worker!.evaluate(() =>
      performance.getEntriesByType("resource").map((entry) => entry.name),
    );
    const core = inWorker.filter((url) =>
      /^\/npm\/unity-asset-reader(@[^/]*)?\//.test(new URL(url).pathname),
    );
    expect(core, "unity-asset-reader modules loaded in the Worker").toHaveLength(1);
    expect(new URL(core[0]!).pathname).toMatch(/\/\+esm$/);
  });

  await test.step("block formats decode through the WASM in the Worker", async () => {
    const windows = "editor/6000.3.25f1/block/windows";
    await page.setInputFiles("#file", fixturePath(windows));
    // The first Texture2D is drawn at once: DXT1 Crunch.
    await expect(page.locator("#caption")).toHaveText("28_DXT1Crunched: 32 x 16");
    await expectLastImage(page, goldenTexture(windows, "28_DXT1Crunched"));

    await page.getByRole("row", { name: /10_DXT1\b/ }).getByRole("button", { name: "Show" }).click();
    await expect(page.locator("#caption")).toHaveText("10_DXT1: 32 x 16");
    const dxt1 = await expectLastImage(page, goldenTexture(windows, "10_DXT1"));
    // DXT1 is opaque, so the canvas holds exactly what was put on it.
    const onCanvas = await page.evaluate(() => {
      const canvas = document.getElementById("canvas") as HTMLCanvasElement;
      return Array.from(canvas.getContext("2d")!.getImageData(0, 0, 32, 16).data);
    });
    expect(onCanvas).toEqual(dxt1);
  });

  await expect(page.locator("#status")).toHaveAttribute("data-state", "ready");
});

test("cdn.html opens its sample without a file of the user's own", async ({ page }) => {
  await page.goto(LIVE ? "/examples/cdn.html" : "/examples/cdn.html?local");
  await page.getByRole("button", { name: "Try a sample" }).click();
  await expect(page.locator("#caption")).toHaveText("28_DXT1Crunched: 32 x 16", {
    timeout: LIVE ? 30_000 : undefined,
  });
  await expectLastImage(page, goldenTexture("editor/6000.3.25f1/block/windows", "28_DXT1Crunched"));
  await expect(page.locator("#status")).toHaveAttribute("data-state", "ready");
});

test("cdn-worker.js answers list, get and decode with buffers of their own", async ({ page }) => {
  const name = "editor/6000.3.25f1/lz4/texture";
  const checker = goldenTexture(name, "checker");
  const { path } = GOLDENS[name]!.container![0]!;
  await page.goto("/examples/cdn.html");
  const seen = await page.evaluate(
    async ({ worker, bundle, path }) => {
      const reader = new Worker(worker, { type: "module" });
      type Answer = { id: number; ok: boolean; result: any; error: string };
      let id = 0;
      const call = (type: string, args = {}, transfer: ArrayBuffer[] = []) =>
        new Promise<any>((resolve, reject) => {
          const own = id++;
          reader.addEventListener("message", ({ data }: MessageEvent<Answer>) => {
            if (data.id !== own) return;
            if (data.ok) resolve(data.result);
            else reject(new Error(data.error));
          });
          reader.addEventListener("error", (event) => reject(new Error(event.message)));
          reader.postMessage({ id: own, type, ...args }, transfer);
        });
      const failure = (type: string, args = {}) =>
        call(type, args).then(
          () => "no error",
          (error: Error) => error.message,
        );

      const data = await (await fetch(bundle)).arrayBuffer();
      const { count } = await call("load", { files: [{ name: "a.bundle", data }] }, [data]);
      const { assets } = await call("list");
      const texture = assets.find((asset: any) => asset.path === path);
      const { index } = texture;
      const got = await call("get", { path });
      // Twice: the answers' buffers are copies, so moving them leaves the bundle whole.
      const again = await call("get", { index });
      const image = await call("decode", { path });
      const views: ArrayBufferView[] = Object.values(got.data).filter(ArrayBuffer.isView);
      return {
        sent: data.byteLength,
        rows: [count, assets.length],
        texture,
        names: [got.type, got.name, again.name, image.name],
        same: JSON.stringify(got.data, String) === JSON.stringify(again.data, String),
        whole: views.map((view) => view.byteLength === view.buffer.byteLength),
        image: { width: image.width, height: image.height, rgba: Array.from(image.rgba as number[]) },
        errors: [
          await failure("get", { path: "nope" }),
          await failure("decode", { index: assets.findIndex((asset: any) => !asset.isImage) }),
          await failure("nope"),
        ],
      };
    },
    {
      worker: LIVE ? "/examples/cdn-worker.js" : "/examples/cdn-worker.js?local",
      bundle: `/fixtures/bundles/${name}`,
      path,
    },
  );

  const objects = Object.values(GOLDENS[name]!.objects).flat();
  expect(seen.sent, "the file's buffer was moved, not copied").toBe(0);
  expect(seen.rows).toEqual([objects.length, objects.length]);
  expect(seen.texture).toMatchObject({ type: "Texture2D", name: "checker", path, isImage: true });
  expect(seen.names).toEqual(["Texture2D", "checker", "checker", "checker"]);
  expect(seen.same).toBe(true);
  // Its imageData is one; as a view it would bring the whole CAB's bytes along.
  expect(seen.whole.length).toBeGreaterThan(0);
  expect(seen.whole.every(Boolean)).toBe(true);
  expect([seen.image.width, seen.image.height]).toEqual([checker.width, checker.height]);
  const rgba = reverseRows(Uint8Array.from(seen.image.rgba), checker.width);
  expect(createHash("sha256").update(rgba).digest("hex")).toBe(checker.rgbaSha256);
  expect(seen.errors).toEqual([
    "no asset nope in the loaded files",
    expect.stringMatching(/^AssetBundle .* is not an image$/),
    "unknown message type nope",
  ]);
});
