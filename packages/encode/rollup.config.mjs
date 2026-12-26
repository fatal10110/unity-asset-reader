import { readerConfig } from "../../rollup.reader.mjs";

// The generated glue names node builtins, so it is not bundled: it ships in wasm/, beside dist/
// (plan §2, 2026-12-26a).
export default readerConfig({ browser: true, external: [/^\.\.\/wasm\//] });
