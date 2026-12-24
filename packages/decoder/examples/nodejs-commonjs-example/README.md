# Pure Node.js CommonJS Example

This example shows how to use `texture2ddecoder-wasm` from Node.js with CommonJS (`require`). It
decodes a few blocks of BC1 and BC3 data, then a real texture: a 400x400 file in ETC2 format, which
it saves as a PNG.

## Setup

You need Node.js 20.19+ or 22.12+.

```bash
npm install
npm start
```

The last step writes `decoded-etc2.png`. Without the `sharp` package, which makes the PNG, it writes
the raw pixels to `decoded-etc2.raw`.

## Usage

The code is in [`index.js`](index.js). The core of it:

```javascript
const fs = require("node:fs");
const { decode_bc1 } = require("texture2ddecoder-wasm");

(async () => {
  const data = fs.readFileSync("texture.bin"); // the raw blocks, without a file header
  const pixels = await decode_bc1(data, 512, 512);
  if (!pixels) throw new Error("The data does not decode");
  fs.writeFileSync("output.raw", pixels); // BGRA, 4 bytes per pixel
})();
```

CommonJS has no top-level `await`, so the calls are in an `async` function.

There is nothing to initialize: in Node.js the first decode call loads the WASM files from the
installed package.

## Integration with Image Libraries

The pixels are BGRA. Image libraries want RGBA, so swap red and blue first. For example with
[sharp](https://www.npmjs.com/package/sharp), inside the same `async` function:

```javascript
const sharp = require("sharp");

for (let i = 0; i < pixels.length; i += 4) {
  const blue = pixels[i];
  pixels[i] = pixels[i + 2];
  pixels[i + 2] = blue;
}
await sharp(pixels, { raw: { width: 512, height: 512, channels: 4 } }).toFile("output.png");
```

## Next Steps

- [ESM example](../nodejs-esm-example/): the same with `import`
- [API reference](../../README.md#api-reference) and
  [supported formats](../../README.md#supported-formats)
