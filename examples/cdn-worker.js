// A small reader Worker to copy: it loads files and answers `list`, `get` and
// `decode` messages, moving buffers instead of copying them. cdn.html uses it.
// The parse path is sync (plan D4), so a big bundle parsed here never freezes
// the page.
//
// Every message is `{ id, type, ...args }`, answered by `{ id, ok: true, result }`
// or `{ id, ok: false, error }`. An asset is named by `index`, its place in
// `list`, or by `path`, its path in the Unity project ("Assets/UI/Icon.png").
//
//   load   { files: [{ name, data: ArrayBuffer }] }  -> { count }
//   list   {}                                        -> { assets: [{ index, ... }] }
//   get    { index } or { path }                     -> { type, name, data }
//   decode { index } or { path }                     -> { name, width, height, rgba }
//
// Import maps do not reach into Workers, so the packages are imported from
// jsDelivr's `/+esm` endpoint, which rewrites their bare imports (`lzma1`,
// `unity-asset-reader`, `texture2ddecoder-wasm`, ...) to CDN URLs as well.

// cdn.html starts this file as `cdn-worker.js?local` when the page was opened
// with `?local`: the packages then come from `node examples/serve.mjs`, which
// serves this repo's own builds under /npm/<name>/+esm.
const LOCAL = new URL(import.meta.url).searchParams.has("local");
const CDN = "https://cdn.jsdelivr.net/npm";
// Each package has its own version (#192). These are the published ones
// (checked live, #150). jsDelivr's `/+esm` build of the texture package fixes
// its imports to one exact version each: `unity-asset-reader@2.0.0` and
// `texture2ddecoder-wasm@1.2.6`. CORE_VERSION must be that same version, or
// the Worker loads two copies of core. DECODER_VERSION is pinned to it too, so
// the WASM glue comes from the decoder release whose JS the texture package runs.
const CORE_VERSION = "2.0.0";
const TEXTURE_VERSION = "2.0.0";
const DECODER_VERSION = "1.2.6";

/** Base URL of a package: jsDelivr, or the local stand-in (which ignores versions). */
const packageUrl = (name, version) => (LOCAL ? `/npm/${name}` : `${CDN}/${name}@${version}`);

// Needs texture2ddecoder-wasm 1.2.3 or later: 1.2.2's initialize() refuses to
// run in a Worker (#149).
const ready = (async () => {
  const [reader, texture] = await Promise.all([
    import(`${packageUrl("unity-asset-reader", CORE_VERSION)}/+esm`),
    import(`${packageUrl("unity-asset-reader-texture", TEXTURE_VERSION)}/+esm`),
  ]);
  await texture.initTexture({
    wasmPath: `${packageUrl("texture2ddecoder-wasm", DECODER_VERSION)}/wasm`,
  });
  return { ...reader, ...texture };
})();

let env;
/** `env.assets()` of the last load, which `index` refers to. */
let assets = [];

/** The asset a message names. */
function find({ index, path }) {
  const asset = path === undefined ? assets[index] : env?.get(path);
  if (asset === undefined) {
    throw new Error(`no asset ${path ?? `number ${index}`} in the loaded files`);
  }
  return asset;
}

/** An asset's name for the list, which one damaged asset must not fail. */
function nameOf(asset) {
  try {
    return asset.name;
  } catch (error) {
    return `(${error.message})`;
  }
}

/**
 * A copy of an asset's data that can be posted. Its byte arrays are views into
 * the unpacked bundle, and posting a view sends the whole buffer behind it, so
 * each is copied out on its own; the copies' buffers go into `transfer`.
 */
function detach(value, transfer) {
  if (ArrayBuffer.isView(value)) {
    const own = value.slice();
    transfer.push(own.buffer);
    return own;
  }
  if (Array.isArray(value)) return value.map((item) => detach(item, transfer));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, detach(item, transfer)]),
  );
}

/** What each message does. `transfer` lists the buffers of the result to move to the page. */
const handlers = {
  /** Unpack and parse files, which replace those of the last load. */
  async load(lib, { files }) {
    // open(), not load(): it unwraps a gzip-wrapped file, which load() refuses.
    env = await lib.open(files);
    assets = [...env.assets()];
    return { result: { count: assets.length } };
  },
  /** What every asset is, without reading its data. */
  list(lib) {
    const rows = assets.map((asset, index) => ({
      index,
      type: asset.typeName,
      name: nameOf(asset),
      path: asset.path,
      pathId: String(asset.pathId), // bigint (D9); a string is easier to show
      size: asset.byteSize,
      isImage: lib.isImage(asset), // whether `decode` takes it
    }));
    return { result: { assets: rows } };
  },
  /** One asset's fields. 64-bit values stay bigint, which postMessage carries. */
  get(_lib, args) {
    const asset = find(args);
    const transfer = [];
    const data = detach(asset.data, transfer);
    return { result: { type: asset.typeName, name: asset.name, data }, transfer };
  },
  /** The pixels of a Texture2D or a Sprite: RGBA, top row first. */
  async decode(lib, args) {
    const asset = find(args);
    if (!lib.isImage(asset)) throw new Error(`${asset.typeName} ${asset.name} is not an image`);
    const { width, height, rgba } = await lib.decodeImage(asset);
    // The pixels are not part of the bundle's bytes, so they can go themselves; a
    // view of a bigger buffer would carry the rest along.
    const own = rgba.byteLength === rgba.buffer.byteLength ? rgba : rgba.slice();
    return { result: { name: asset.name, width, height, rgba: own }, transfer: [own.buffer] };
  },
};

self.onmessage = async ({ data: { id, type, ...args } }) => {
  try {
    if (!Object.hasOwn(handlers, type)) throw new Error(`unknown message type ${type}`);
    const { result, transfer = [] } = await handlers[type](await ready, args);
    self.postMessage({ id, ok: true, result }, transfer);
  } catch (error) {
    self.postMessage({ id, ok: false, error: String(error?.message ?? error) });
  }
};
