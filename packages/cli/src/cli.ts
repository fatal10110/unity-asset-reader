import { main } from "./main.js";

/**
 * A writer to `stream` that stops, without a word, once its reader is gone
 * (`ls ... | head -1`): the command goes on to its own exit status, so `diff`'s
 * still says whether the builds differ and `extract` still writes every file.
 */
function writer(stream: NodeJS.WriteStream): (text: string) => void {
  let open = true;
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    open = false;
  });
  return (text) => {
    if (open) stream.write(text);
  };
}

// The bin: exit codes as `main` returns them, set rather than `process.exit()`
// so a large `ls --json` or `dump` on a pipe is written out in full first.
main(process.argv.slice(2), {
  out: writer(process.stdout),
  // Standard error too: `2>&1 | head` closes both.
  err: writer(process.stderr),
}).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`error: ${error instanceof Error ? error.stack : String(error)}\n`);
    process.exitCode = 1;
  },
);
