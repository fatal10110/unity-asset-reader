// Patches the Emscripten glue that build-wasm.sh generates. Run by build-wasm.sh.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const GLUE = fileURLToPath(new URL("../wasm/texture2ddecoder.js", import.meta.url));

/** Each `from` is what emsdk 4.0.7 emits (EXPORT_ES6, ENVIRONMENT includes node). */
const PATCHES = [
  {
    // In Node.js the glue gets `require` with `const{createRequire}=await import("module")`. When
    // webpack bundles the glue for a server (a Next.js route handler, `next build --webpack`), it
    // keeps "module" as an external `require("module")` and wraps it in a namespace object that
    // has the export's own properties only when the export is an object. Node's "module" exports a
    // function (`Module`), so the namespace holds only `default`, and `createRequire` is
    // undefined. The patched glue takes `createRequire` from `default` when the namespace lacks it.
    name: "createRequire for webpack server bundles (#202)",
    from: 'const{createRequire}=await import("module");',
    to:
      'const nodeModule=await import("module");' +
      "const createRequire=nodeModule.createRequire||nodeModule.default.createRequire;",
  },
  {
    // When the load fails, the glue rejects `readyPromise` and also throws, so the factory rejects
    // before it returns `readyPromise` to anyone. That second rejection is unhandled, which ends a
    // Node.js process even when the caller catches the first. A no-op handler marks it handled; the
    // caller still gets the factory's own rejection.
    name: "no unhandled rejection when the load fails (#415)",
    from: "readyPromiseReject=reject});",
    to: "readyPromiseReject=reject});readyPromise.catch(()=>{});",
  },
];

let glue = readFileSync(GLUE, "utf8");
for (const { name, from, to } of PATCHES) {
  const count = glue.split(from).length - 1;
  if (count !== 1) {
    console.error(
      `patch-glue: ${name}: expected 1 \`${from}\` in ${GLUE}, found ${count}. ` +
        "Did the emsdk version in build-wasm.sh change? Update scripts/patch-glue.mjs to match.",
    );
    process.exit(1);
  }
  glue = glue.replace(from, to);
}
writeFileSync(GLUE, glue);
for (const { name } of PATCHES) console.log(`✓ Patched ${GLUE}: ${name}`);
