import { CorruptError } from "../errors.js";
import type { StreamFile } from "./BundleFile.js";

/**
 * Refuse a container whose files share bytes (#486).
 *
 * Unity writes files one after the other. Entries that share bytes let nested
 * containers multiply: 8 entries on one nested file, 8 levels deep, are 16
 * million files in a thousand bytes. Upstream has no such check. Empty files
 * take no bytes, so they may lie anywhere.
 *
 * @param what the container, for the message
 * @param files its files, all views into `data`
 * @param data the bytes the entries' offsets count from
 * @throws {CorruptError} when two files that are not empty overlap
 */
export function refuseOverlap(what: string, files: readonly StreamFile[], data: Uint8Array): void {
  // Sorted, because comparing every pair is quadratic on a crafted table. When
  // any two overlap, two neighbors do.
  const sorted = files
    .filter((file) => file.data.length > 0)
    .sort((a, b) => a.data.byteOffset - b.data.byteOffset);
  for (let i = 1; i < sorted.length; i++) {
    const before = sorted[i - 1]!;
    const file = sorted[i]!;
    const end = before.data.byteOffset + before.data.length;
    if (file.data.byteOffset < end) {
      throw new CorruptError(
        `${what} "${file.path}" at offset ${file.data.byteOffset - data.byteOffset} overlaps ` +
          `"${before.path}", which ends at ${end - data.byteOffset}`,
      );
    }
  }
}
