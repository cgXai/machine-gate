import { constants } from "node:os";
/**
 * The errors of the file system a test meets, by the system's name for each: libuv's number for it, and the code and
 * words Node gives it. A quota reached has a number but no entry in Node's error table here, so Node names it
 * `UNKNOWN`, "unknown error" (its number is the platform's own, `constants.errno.EDQUOT`).
 */
export const KNOWN = {
  EACCES: { errno: -13, code: "EACCES", words: "permission denied" },
  EEXIST: { errno: -17, code: "EEXIST", words: "file already exists" },
  ENOENT: { errno: -2, code: "ENOENT", words: "no such file or directory" },
  EISDIR: { errno: -21, code: "EISDIR", words: "illegal operation on a directory" },
  ENOSPC: { errno: -28, code: "ENOSPC", words: "no space left on device" },
  EDQUOT: { errno: -constants.errno.EDQUOT, code: "UNKNOWN", words: "unknown error" },
  EIO: { errno: -5, code: "EIO", words: "i/o error" },
  EBADF: { errno: -9, code: "EBADF", words: "bad file descriptor" },
  ELOOP: { errno: -62, code: "ELOOP", words: "too many symbolic links encountered" },
} as const;

/**
 * The error Node throws for the error the system names `name` on the call `syscall` at `path` (and `dest`, for a rename), whole: its message
 * and the fields it carries, so that a test asserts the error itself, as the file system gives it; a call on an open
 * file (`write`) names no path, and neither does its error.
 */
export function systemError(name: keyof typeof KNOWN, syscall: string, path?: string, dest?: string): Error {
  const { errno, code, words } = KNOWN[name];
  const message = `${code}: ${words}, ${syscall}${path === undefined ? "" : ` '${path}'`}${dest === undefined ? "" : ` -> '${dest}'`}`;
  return Object.assign(new Error(message), { errno, code, syscall, ...(path === undefined ? {} : { path }), ...(dest === undefined ? {} : { dest }) });
}
