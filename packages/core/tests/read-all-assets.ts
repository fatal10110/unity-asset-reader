// Run by crafted-file-limits.test.ts in a process of its own, with a small heap: reads the file on
// stdin, holding the data of every asset, and prints how many it could read. A file, not `--eval`:
// there, Node 20 and 22.12 find no named exports in a `.ts` module.
import { readFileSync } from "node:fs";

import { load } from "../src/env.js";

const env = load({ name: "level0", data: new Uint8Array(readFileSync(0)) });
let read = 0;
const errors: Error[] = [];
for (const asset of env.assets()) {
  try {
    void asset.data;
    read++;
  } catch (error) {
    errors.push(error as Error);
  }
}
const names = [...new Set(errors.map((error) => error.name))];
console.log(JSON.stringify({ read, refused: errors.length, names, message: errors[0]?.message }));
