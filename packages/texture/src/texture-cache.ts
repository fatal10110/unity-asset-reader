import type { ObjectReader } from "unity-asset-reader";
import type { RgbaImage } from "./convert.js";

/** What a {@link TextureCache} keeps: 128 MiB of pixels, eight 2048 x 2048 textures. */
const MAX_BYTES = 128 * 2 ** 20;

/**
 * The decoded textures one `images()` call keeps for the sprites to come, and
 * the ones it merged with an alpha texture: at most `maxBytes` of pixels, the
 * least recently used dropped first. The last one used always stays, however
 * large, so that the sprites of one oversized atlas do not each decode it.
 * Internal: not exported from the package.
 */
export class TextureCache {
  /** Least recently used first. */
  private readonly images = new Map<object, RgbaImage>();
  /** The key in `images` of a texture merged with an alpha texture. */
  private readonly pairs = new Map<ObjectReader, Map<ObjectReader, object>>();
  private bytes = 0;

  constructor(private readonly maxBytes = MAX_BYTES) {}

  /**
   * The image of `texture`, merged with `alphaTexture` if given; `make` makes
   * one that is not kept. Await each call before the next, but for the calls
   * `make` itself does. The image is shared: do not change it.
   *
   * @throws what `make` throws; nothing is kept then
   */
  async get(
    texture: ObjectReader,
    alphaTexture: ObjectReader | undefined,
    make: () => Promise<RgbaImage>,
  ): Promise<RgbaImage> {
    const key = alphaTexture ? this.pairKey(texture, alphaTexture) : texture;
    let image = this.images.get(key);
    if (image) {
      this.images.delete(key); // to go back in as the last used
    } else {
      image = await make();
      this.bytes += image.data.length;
    }
    this.images.set(key, image);
    for (const [oldest, { data }] of this.images) {
      if (this.bytes <= this.maxBytes || oldest === key) break;
      this.images.delete(oldest);
      this.bytes -= data.length;
    }
    return image;
  }

  private pairKey(texture: ObjectReader, alphaTexture: ObjectReader): object {
    let keys = this.pairs.get(texture);
    if (!keys) this.pairs.set(texture, (keys = new Map()));
    let key = keys.get(alphaTexture);
    if (!key) keys.set(alphaTexture, (key = {}));
    return key;
  }
}
