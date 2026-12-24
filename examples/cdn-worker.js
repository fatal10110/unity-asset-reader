// A small reader Worker to copy: it loads files and answers `list`, `get` and
// `decode` messages. cdn.html uses it. Reading a bundle blocks the thread it
// runs on, so doing it here keeps the page responsive.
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

// Only for this repo's tests: `cdn-worker.js?local` loads the packages from
// `node examples/serve.mjs` instead of jsDelivr. You can leave it out of a copy.
const LOCAL = new URL(import.meta.url).searchParams.has("local");
const CDN = "https://cdn.jsdelivr.net/npm";
// Change these together. jsDelivr's build of the texture package imports one
// exact version of the other two: `unity-asset-reader@2.1.0` and
// `texture2ddecoder-wasm@1.3.0`. With another CORE_VERSION the parser is loaded
// twice; with another DECODER_VERSION the WASM files may not fit their JS.
// To see the versions: https://cdn.jsdelivr.net/npm/unity-asset-reader-texture@2.1.0/+esm
const CORE_VERSION = "2.1.0";
const TEXTURE_VERSION = "2.1.0";
const DECODER_VERSION = "1.3.0";

/** Base URL of a package: jsDelivr, or the local stand-in (which ignores versions). */
const packageUrl = (name, version) => (LOCAL ? `/npm/${name}` : `${CDN}/${name}@${version}`);

/** The two packages, loaded and set up once; every message waits for them. */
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
      pathId: String(asset.pathId), // a bigint; a string is easier to show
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
