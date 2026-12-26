// Patches the Emscripten glue that build-wasm.sh generates, which runs this. The two patches are
// those of packages/decoder/scripts/patch-glue.mjs, which says more; the packages share no code.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const GLUE = fileURLToPath(new URL("../wasm/etcpak.js", import.meta.url));

/** Each `from` is what emsdk 4.0.7 emits. */
const PATCHES = [
  {
    // webpack's server bundles wrap Node's "module" in a namespace with only `default` (#202).
    name: "createRequire for webpack server bundles",
    from: 'const{createRequire}=await import("module");',
    to:
      'const nodeModule=await import("module");' +
      "const createRequire=nodeModule.createRequire||nodeModule.default.createRequire;",
  },
  {
    // The glue rejects a promise it has not returned yet, which would end a Node.js process (#415).
    name: "no unhandled rejection when the load fails",
    from: "readyPromiseReject=reject});",
    to: "readyPromiseReject=reject});readyPromise.catch(()=>{});",
  },
];

let glue = readFileSync(GLUE, "utf8");
for (const { name, from, to } of PATCHES) {
  const count = glue.split(from).length - 1;
  if (count !== 1) {
    console.error(`patch-glue: ${name}: expected 1 \`${from}\` in ${GLUE}, found ${count}`);
    process.exit(1);
  }
  glue = glue.replace(from, to);
}
writeFileSync(GLUE, glue);
