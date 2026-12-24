# CDN Example - README

[`cdn-example.html`](cdn-example.html) is a single page that loads `texture2ddecoder-wasm` from the
jsDelivr CDN. It needs no install and no build tools.

- **Load Real ETC2 Image** decodes `compressed_etc2_rgba_400x400.bin`, a 400x400 texture in ETC2
  format with 8-bit alpha, and draws it on a canvas. The file is 160 KB; the decoded pixels are
  640 KB.
- The other buttons run the BC1, BC3, ETC1 and ASTC decoders on generated data, so they draw a
  pattern, not a picture.

## How to Run

Serve the `examples` folder over HTTP with any static server, and open
<http://localhost:8000/cdn-example.html>. For example:

```bash
cd examples
python3 -m http.server 8000
# or
npx http-server -p 8000
# or
php -S localhost:8000
```

In VS Code, the "Live Server" extension works too: right-click `cdn-example.html` and select "Open
with Live Server".

## Troubleshooting

- **`Access to fetch at 'file://...' has been blocked by CORS policy`:** you opened the file directly.
  Use an HTTP server, as above.
- **404 for the page or the texture file:** start the server in the `examples` folder, not in the
  root of the project.

## Next Steps

For hot reload (HMR) and build tools, try the [Vite CDN Example](vite-cdn-example/).
