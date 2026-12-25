/**
 * The last lines an entry writes when the lock program itself fails: one line each, the cause escaped and bounded by
 * the one rule (`escaped`), total over any thrown value. It imports only `../escaped.ts`, which imports nothing, so
 * that the entry loads it before its `try` and still says in one line that any other module could not load.
 */

import { escaped, wordsOf } from "../escaped.ts";

/** How much of an error the last-resort line shows, in characters. */
export const CAUSE_SHOWN = 300;

/**
 * The line ending an entry that failed with `error`, under the settings' name `name`: one line, its cause escaped and
 * cut at `CAUSE_SHOWN` (`escaped`), saying whether the command had started. Total: it never throws, whatever `error` is.
 */
export function lastResort(name: string, error: unknown, started: boolean): string {
  const cause = escaped(wordsOf(error), CAUSE_SHOWN);
  return started ? `error: ${name}: the lock program failed while its command ran: ${cause}\n` : `error: ${name}: the lock program failed: ${cause}; the command was not run\n`;
}

/**
 * The line of an entry whose modules could not load (`error`, as the import rejected), under the entry's fixed name
 * `name`: one line, its cause escaped and cut at `CAUSE_SHOWN`, the command not run. Total, as `lastResort`.
 */
export function cannotLoad(name: string, error: unknown): string {
  return `error: ${name}: the lock program cannot load: ${escaped(wordsOf(error), CAUSE_SHOWN)}; the command was not run\n`;
}
