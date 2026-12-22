import typescript from "@rollup/plugin-typescript";
import resolve from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import terser from "@rollup/plugin-terser";

/**
 * Emits index.d.ts again as index.d.mts for `import` and index.d.cts for `require()` (#446).
 * Copies, not the re-export dualDeclarations() of rollup.reader.mjs writes: `export *` leaves out
 * the default export, and `arethetypeswrong` misreads a re-exported one (`MissingExportEquals`).
 * src/ is one file, so there is no relative import to rewrite.
 */
const typesPerModuleKind = {
  name: "types-per-module-kind",
  generateBundle: {
    order: "post",
    handler({ format }, bundle) {
      const fileName = format === "cjs" ? "index.d.cts" : "index.d.mts";
      this.emitFile({ type: "asset", fileName, source: bundle["index.d.ts"].source });
    },
  },
};

export default {
  input: "./src/index.ts",
  output: [
    {
      file: "dist/index.cjs",
      format: "cjs",
      sourcemap: true,
      exports: "named",
      inlineDynamicImports: true,
    },
    {
      file: "dist/index.mjs",
      format: "es",
      sourcemap: true,
      inlineDynamicImports: true,
    },
  ],
  external: [
    // Node.js built-ins that should remain external
    "path",
    "fs",
    "child_process",
    "crypto",
    "url",
    "module",
    // WASM module (separate file, not bundled)
    /^\.\.\/wasm\//,
  ],
  plugins: [
    resolve({
      browser: false,
      preferBuiltins: true,
    }),
    commonjs(),
    typescript({
      tsconfig: "./tsconfig.json",
      declaration: true,
      declarationMap: true,
      sourceMap: true,
      outputToFilesystem: true,
      // An incremental rebuild emits no index.d.ts when no source changed; typesPerModuleKind
      // needs one from this build.
      incremental: false,
    }),
    typesPerModuleKind,
    terser({
      compress: {
        drop_console: false,
        drop_debugger: true,
        pure_funcs: [],
        passes: 1, // Single pass to avoid hanging
      },
      format: {
        // Only the bundler hints on the wasmPath import() in src/index.ts (#171).
        comments: /webpackIgnore|turbopackIgnore|@vite-ignore/,
        preserve_annotations: true,
      },
      mangle: {
        keep_classnames: true,
        keep_fnames: true,
      },
      sourceMap: true,
      maxWorkers: 1, // Avoid worker issues with dynamic imports
    }),
  ],
};
