/**
 * Whether a disturber a measure waits on (`disturbers.ts`) is idle enough for a measure to start beside it, which
 * counts only for a disturber the active mode tolerates (`tolerate`, `mode.ts`): a measure is admitted with the app
 * open if all its processes together use under the idle share (the settings' `idle_share`, `IDLE_SHARE` by default)
 * of one core, as `ps`'s `%cpu` gives it, and `run.ts` reads the share again at each reading of the run
 * (`turnedBusy`). This is the macOS method, the one detector (`MACOS_BUNDLE`).
 *
 * `ps -A -o %cpu=,comm=` gives one line per process: its share, with one decimal, and its executable's path. macOS's
 * `%cpu` is "a decaying average over up to a minute of previous (real) time" (ps(1)): weighted toward the recent past,
 * so not a plain mean of the last minute, and over less for a young process. An app that has just gone idle therefore
 * reads above the share for a while, which only delays a measure; a short burst of the app just before or between
 * readings may read under its peak, or have decayed by the next reading, which is the cost of one read rather than a
 * sampled interval (how short a burst goes unseen is not yet measured). The app's processes are those whose path holds
 * `/<app>.app/`: its own and every helper inside its bundle. Shares are summed in integer tenths, as `ps` prints them,
 * so the bound compares exactly. A share with a comma for decimal point (a French locale's ps) is read as with a point;
 * any other line, more decimals included, is a line it cannot read, and a share it cannot read is never idle, so a
 * measure waits rather than starts beside a busy app. An output listing none of the app's processes (empty, or an app
 * named apart from its bundle) gives no share, which is never idle either.
 */

import { escaped } from "../escaped.ts";
import { failureSaid, type Answer } from "./query.ts";

/** The default share of one core, in percent, under which an app counts as idle (`idle_share`). */
export const IDLE_SHARE = 2;

/** A bundle's share as a reading gives it: in tenths of a percent of one core, or why it cannot be read. */
export type Share = { readonly tenths: number } | { readonly unread: string };

/**
 * The total share, in tenths of a percent of one core, of the processes of `app` in `ps -A -o %cpu=,comm=`'s `output`;
 * the first line it cannot read, by its number from 1 and its text, escaped and bounded; `undefined` when no process
 * of the app is listed.
 */
export function appShare(output: string, app: string): Share | undefined {
  const bundle = `/${app}.app/`;
  let total: number | undefined;
  for (const [index, line] of output.split("\n").entries()) {
    if (line.trim() === "") {
      continue;
    }
    // A line is whole once split at newlines, so the path needs no end anchor.
    const read = /^\s*(\d+)(?:[.,](\d))?\s+(\S.*)/u.exec(line);
    if (read === null) {
      return { unread: `ps line ${String(index + 1)} unreadable: '${escaped(line, 80)}'` };
    }
    // Stryker disable next-line StringLiteral: the whole part and the path are required by the pattern, so their defaults are never taken, and an absent tenth reads 0 whether its default is "0" or empty (`Number("")` is 0); equivalent.
    const [, whole = "", tenth = "0", path = ""] = read;
    if (path.includes(bundle)) {
      total = (total ?? 0) + Number(whole) * 10 + Number(tenth);
    }
  }
  return total === undefined ? undefined : { tenths: total };
}

/**
 * A detector of an app's use: its share of one core in the `ps` listing `output` (`SHARES_QUERY`), in tenths of a
 * percent, or the line it cannot read; `undefined` when it lists no process of the app. The lock's one seam for how
 * idle is detected.
 */
export type Detector = (output: string, app: string) => Share | undefined;

/** The one detector: the macOS method, the processes under the app's bundle path (`appShare`). */
export const MACOS_BUNDLE: Detector = appShare;

/** How an app is judged idle: the detector that reads its use, and the share under which it is idle (the settings'). */
export interface Idleness {
  /** What reads the app's share. */
  readonly detector: Detector;
  /** The share of one core under which it is idle, in tenths of a percent. */
  readonly tenths: number;
}

/**
 * The share of `app` in a shares reading's `answer`: as `detector` reads its output when it exited 0, or why it gave
 * none (`failureSaid`), or its exit status.
 */
export function shareOf(answer: Answer, app: string, detector: Detector): Share | undefined {
  if ("failed" in answer) {
    return { unread: failureSaid("ps", answer) };
  }
  return answer.status === 0 ? detector(answer.stdout, app) : { unread: `ps exited ${String(answer.status)}` };
}

/** A share in tenths of a percent of one core, written as `ps` prints one: the whole percent, a point, one digit. */
export function percentOf(tenths: number): string {
  return `${String(Math.trunc(tenths / 10))}.${String(tenths % 10)}`;
}

/** Whether a share of `tenths` tenths of a percent is under `idleness`'s share, compared in integers. */
export function idleShare(tenths: number, idleness: Idleness): boolean {
  return tenths < idleness.tenths;
}

/**
 * A share the settings accept (`idle_share`: digits, with one decimal at most) in tenths of a percent, read from its
 * digits, so that the bound is exact where a product in floating point is not (1.1 times 10 is 11.000000000000002).
 */
export function tenthsOf(share: string): number {
  // Stryker disable next-line StringLiteral: a split always gives its first part, so the whole's default is never taken, and an absent tenth reads 0 whether its default is "0" or empty (`Number("")` is 0); equivalent.
  const [whole = "", tenth = "0"] = share.split(".");
  return Number(whole) * 10 + Number(tenth);
}
