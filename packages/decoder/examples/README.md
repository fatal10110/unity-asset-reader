# texture2ddecoder-wasm Examples

Working setups for decoding textures with `texture2ddecoder-wasm`. Pick the one closest to your
project, copy it and adapt it.

| Example | What it shows |
| --- | --- |
| [nodejs-esm-example/](nodejs-esm-example/) | Node.js with `import`: BC1, BC3, ETC2 and ASTC, and a texture file |
| [nodejs-commonjs-example/](nodejs-commonjs-example/) | Node.js with `require()`: BC1 and BC3, and a texture file |
| [cdn-example.html](cdn-example.html) | One HTML page that loads everything from a CDN, with no install and no build |
| [vite-cdn-example/](vite-cdn-example/) | The same page as a Vite project |
| [vite-react-example/](vite-react-example/) | A React component, and its Vite config |
| [nextjs-example/](nextjs-example/) | A Next.js client component (App Router) |

For other bundlers and frameworks, see the [Bundler Guide](../BUNDLER_GUIDE.md).

## Run the Node.js examples

```bash
cd examples/nodejs-esm-example   # or examples/nodejs-commonjs-example
npm install
npm start
```

## Run the CDN page

```bash
cd examples
python3 -m http.server 8000
```

Then open <http://localhost:8000/cdn-example.html>. Other ways to serve it are in the
[CDN example README](cdn-example-README.md).

## Run the Vite example

```bash
cd examples/vite-cdn-example
npm install
npm run dev
```

## Use the React and Next.js files

These two are files for an existing project, not complete projects. Install the package in yours,
and copy the component into it:

```bash
npm install texture2ddecoder-wasm
```

## Where the WASM files come from

In a browser the examples load the WASM files from a CDN, so there is nothing to copy:

```typescript
import { initialize } from "texture2ddecoder-wasm";

await initialize({
  wasmPath: "https://cdn.jsdelivr.net/npm/texture2ddecoder-wasm@1.3.0/wasm",
});
```

In production, serve them from your own site instead. The page then does not depend on another
server:

```bash
npx texture2ddecoder-copy-wasm public/wasm
```

```typescript
await initialize({ wasmPath: "/wasm" });
```

## Additional Resources

- [Bundler Guide](../BUNDLER_GUIDE.md): the setup for each bundler
- [Main README](../README.md): formats and API
- [npm package](https://www.npmjs.com/package/texture2ddecoder-wasm)

## Contributing Examples

Have a working project for another setup, such as webpack 5, SvelteKit, Angular, Remix, Astro,
Nuxt 3, Deno or Bun? Send a PR.
