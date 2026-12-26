import { fstatSync, writeFileSync } from "node:fs";

import { main } from "./main.js";
import { describeError, errorLine, escapeControls } from "./util.js";

const args = process.argv.slice(2);

/** Whether output was lost to a write error. */
let writeFailed = false;
// The command is the first argument that is neither an option nor, for the one option
// `diff` takes a value for, that value.
const command = args.find((arg, i) => !arg.startsWith("-") && args[i - 1] !== "--unity-version");
// `diff` says "they differ" with 1.
const WRITE_FAILED = command === "diff" ? 2 : 1;

/**
 * A writer to `stream` that stops, without a word, once its reader is gone
 * (`ls ... | head -1`): the command goes on to its own exit status, so `diff`'s
 * still says whether the builds differ and `extract` still writes every file.
 * After any other write error, such as a full disk, it stops too, and the
 * exit status is {@link WRITE_FAILED}.
 *
 * @param report told of that error, once
 */
function writer(
  stream: NodeJS.WriteStream & { fd: number },
  report?: (error: unknown) => void,
): (text: string) => void {
  let open = true;
  const stop = (error: unknown): void => {
    if (!open) return;
    open = false;
    if ((error as NodeJS.ErrnoException).code === "EPIPE") return;
    writeFailed = true;
    process.exitCode = WRITE_FAILED;
    report?.(error);
  };
  stream.on("error", stop);
  // The stream drops, without an error, what a disk filling up did not take of a
  // write. `writeFileSync()` writes the rest, or throws.
  const isFile = fstatSync(stream.fd).isFile();
  return (text) => {
    if (!open) return;
    if (!isFile) {
      stream.write(text);
      return;
    }
    try {
      writeFileSync(stream.fd, text);
    } catch (error) {
      stop(error);
    }
  };
}

// Standard error too: `2>&1 | head` closes both.
const err = writer(process.stderr);
const out = writer(process.stdout, (error) =>
  err(errorLine(`standard output: ${describeError(error)}`)),
);

// The bin: exit codes as `main` returns them, set rather than `process.exit()`
// so a large `ls --json` or `dump` on a pipe is written out in full first.
main(args, { out, err }).then(
  (code) => {
    if (!writeFailed) process.exitCode = code;
  },
  (error: unknown) => {
    // A bug in the CLI: the stack keeps its lines.
    const text = `error: ${error instanceof Error ? error.stack : String(error)}`;
    process.stderr.write(`${text.split("\n").map(escapeControls).join("\n")}\n`);
    process.exitCode = 1;
  },
);
