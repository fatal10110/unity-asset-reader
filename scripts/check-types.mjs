// Packaging guard for the published types (#393, #446): packs every package and runs
// `arethetypeswrong` on the tarball, so `import` and `require()` consumers each get
// declarations of their own module kind.
//
//   node scripts/check-types.mjs [decoder|core|texture|node|mesh|audio|spine|shader|animation|write|encode|cli]...
//
// With no arguments every package is checked. Needs a built `dist/`. Exits 1 when a
// package has a problem, after checking them all.
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PACKAGE_DIRS } from "./check-release.mjs";

const repo = resolve(import.meta.dirname, "..");

/**
 * Pack one package and check its tarball. The CLI has no types; the checker says so and passes.
 *
 * @param {string} dir absolute path of the package
 * @returns {{ ok: boolean, output: string }} the checker's verdict and report
 */
export function checkTypes(dir) {
  const { status, stdout, stderr, error } = spawnSync(
    "npx",
    ["--no-install", "attw", "--pack", dir, "--no-emoji", "--no-color"],
    { cwd: repo, encoding: "utf8", shell: process.platform === "win32" },
  );
  return { ok: status === 0, output: error ? String(error) : `${stdout}${stderr}`.trim() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const names = process.argv.length > 2 ? process.argv.slice(2) : PACKAGE_DIRS;
  let failed = false;
  for (const name of names) {
    const { ok, output } = checkTypes(join(repo, "packages", name));
    if (ok) console.log(`✓ ${name}: types match the module kind`);
    else console.error(`✗ ${name}:\n${output}`);
    failed ||= !ok;
  }
  process.exit(failed ? 1 : 0);
}
