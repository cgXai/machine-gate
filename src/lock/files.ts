/**
 * Writing a file of the lock whole: a temporary file, made new for this user alone, renamed over it, so that a reader
 * never sees half a file and a failure leaves the directory as it was.
 */

import { closeSync, openSync, renameSync, rmSync, writeSync } from "node:fs";

/**
 * Writes `text` to `file` whole, through `temporary`, beside it: made new (a file or a link already at its name is
 * refused, never written through) with mode `0600`, then renamed over `file`.
 * @throws {Error} what the file system throws, the temporary removed when this call made it.
 */
export function writeWhole(file: string, text: string, temporary: string): void {
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}
