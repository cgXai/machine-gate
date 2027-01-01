/**
 * A campaign's reservation: `--reserve <pid> --for
 * <duration>` writes the waiting room's entry of the campaign's pid, one line, `reserved from <start> until <end> by
 * <the pid's start time>`, and returns. While that pid lives, started when it was, and the end has not come, no new
 * light or heavy run starts, as for a measure that waits (`places.ts`'s `measureWaits`); measures still run. At most
 * `MAX_RESERVATION_S`, so that a stuck campaign never holds the machine overnight. A keeper
 * left in the background removes the entry when the pid ends or the end comes (`RunIo`'s `keep`).
 */

import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { escaped, wordsOf } from "../escaped.ts";
import type { Reading } from "./child.ts";
import { writeWhole } from "./files.ts";
import { usageError } from "./words.ts";

/**
 * The longest reservation, in seconds: 4 hours. Our choice, because a campaign of measures longer than that holds every
 * light and heavy run of the machine for most of a working day; a longer one is reserved again.
 */
export const MAX_RESERVATION_S = 4 * 3600;

/** The one form `--reserve` takes, said under the settings' name `tool` when another is given, with the hint naming `script`. */
export function reserveForm(tool: string, script: string): string {
  return usageError(tool, "--reserve takes a pid and a duration, as --reserve <pid> --for <duration>", script);
}

/** What `--reserve` asked: a pid and a length in seconds, or the usage error. */
export type Asked = { readonly kind: "asked"; readonly pid: number; readonly seconds: number } | { readonly kind: "refused"; readonly error: string };

/** The reservation `args` ask for (the whole command line after the script's name), or the usage error under `tool`, its hint naming `script`. */
export function parseReserve(tool: string, script: string, args: readonly string[]): Asked {
  if (args.length !== 4 || args[0] !== "--reserve" || args[2] !== "--for") {
    return { kind: "refused", error: reserveForm(tool, script) };
  }
  const pid = String(args[1]);
  const given = String(args[3]);
  if (!/^[1-9][0-9]*$/u.test(pid)) {
    return { kind: "refused", error: usageError(tool, `--reserve takes a process id, a positive whole number (given: '${escaped(pid, 40)}')`, script) };
  }
  const duration = /^([1-9][0-9]*)([smh])$/u.exec(given);
  if (duration === null) {
    return { kind: "refused", error: usageError(tool, `--for takes a whole number of seconds, minutes or hours, as 90m or 4h (given: '${escaped(given, 40)}')`, script) };
  }
  const unit = duration[2];
  const seconds = Number(duration[1]) * (unit === "h" ? 3600 : unit === "m" ? 60 : 1);
  if (seconds > MAX_RESERVATION_S) {
    return { kind: "refused", error: usageError(tool, `a reservation lasts at most ${String(MAX_RESERVATION_S / 3600)}h (given: ${given})`, script) };
  }
  return { kind: "asked", pid: Number(pid), seconds };
}

/**
 * An instant as the reservation line writes it: UTC, ISO 8601, to the second. `toISOString` always ends
 * in its milliseconds and `Z` (`.sssZ`, five characters), which are cut and the `Z` put back.
 */
export function instant(seconds: number): string {
  return `${new Date(seconds * 1000).toISOString().slice(0, -5)}Z`;
}

/** The reservation line from `from` until `until` (in seconds) of a pid started at `started`. */
export function reservationLine(from: number, until: number, started: string): string {
  return `reserved from ${instant(from)} until ${instant(until)} by ${started}`;
}

/** A reservation read back: its end, in seconds, and its pid's start time. */
export interface Reservation {
  /** Its end, in seconds; not a number when the line's end is no instant, so that it never holds. */
  readonly until: number;
  /** Its pid's start time. */
  readonly started: string;
}

/**
 * The reservation the entry's text `text` (trimmed) holds, or `undefined` for any other text: a measure's entry,
 * or a line that is no reservation's, which the waiting room then judges as a measure's start time that no
 * process has, and removes.
 */
export function reservedBy(text: string | undefined): Reservation | undefined {
  const line = /^reserved from \S+ until (\S+) by (\S.*)$/u.exec(String(text));
  return line === null ? undefined : { until: Date.parse(String(line[1])) / 1000, started: String(line[2]) };
}

/** What a reservation needs of the machine: a seam for the tests. */
export interface ReserveIo {
  /** The clock, in ms. */
  readonly now: () => number;
  /** A process by its pid. */
  readonly identify: (pid: number) => Reading;
  /** Leaves the keeper behind: it removes `entry` while it still holds `line` once `pid` (started at `started`) ends or `until` (seconds) comes, polling every `pollMs`. */
  readonly keep: (keeper: { readonly entry: string; readonly line: string; readonly pid: number; readonly started: string; readonly until: number; readonly pollMs: number }) => void;
  /** Writes to standard error. */
  readonly err: (text: string) => void;
  /** This user's id: the owner of the waiting room. */
  readonly uid: number;
}

/**
 * Makes the reservation `args` ask for on the lock `lock`, by the run of pid `ownPid`, said under `tool`; its exit code:
 * 0 made, 2 for a usage error or a room or a temporary the lock did not make (refused, left alone), 1 when no process
 * answers for the pid, its start time cannot be read, or the file system refuses the write (said in one line, nothing
 * made). It runs no command, so a 1 here is told apart from no command's own.
 */
export function reserve(tool: string, script: string, args: readonly string[], lock: string, ownPid: number, pollMs: number, io: ReserveIo): number {
  const asked = parseReserve(tool, script, args);
  if (asked.kind === "refused") {
    io.err(`${asked.error}\n`);
    return 2;
  }
  const reading = io.identify(asked.pid);
  if (reading.kind !== "found") {
    io.err(reading.kind === "none" ? `error: ${tool}: no process ${String(asked.pid)} to reserve for\n` : `error: ${tool}: cannot read the start time of pid ${String(asked.pid)}: ${reading.why}\n`);
    return 1;
  }
  const from = Math.floor(io.now() / 1000);
  const until = from + asked.seconds;
  const line = reservationLine(from, until, reading.child.started);
  const room = `${lock}.measure`;
  const entry = join(room, String(asked.pid));
  // Written beside the lock, then renamed into the room: no run reads half a line, and the room holds only pids.
  const writing = `${lock}.reserving.${String(ownPid)}`;
  /** The one line and code of a write the file system refused, nothing made. */
  const unwritten = (error: unknown): number => {
    io.err(`error: ${tool}: the reservation cannot be written in ${room}: ${escaped(wordsOf(error), 300)}; no reservation made\n`);
    return 1;
  };
  try {
    if (lstatSync(room, { throwIfNoEntry: false }) === undefined) {
      mkdirSync(room, { mode: 0o700 });
    }
  } catch (error: unknown) {
    return unwritten(error);
  }
  const found = lstatSync(room);
  if (!found.isDirectory() || found.uid !== io.uid) {
    io.err(`error: ${tool}: ${room} is no directory the lock made: left alone; no reservation made\n`);
    return 2;
  }
  // Made new, for this user alone: a file or a link planted at its name is refused, never written through.
  try {
    writeWhole(entry, `${line}\n`, writing);
  } catch (error: unknown) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      io.err(`error: ${tool}: ${writing} is already there: left alone; no reservation made\n`);
      return 2;
    }
    return unwritten(error);
  }
  io.keep({ entry, line, pid: asked.pid, started: reading.child.started, until, pollMs });
  io.err(`${tool}: reserved for pid ${String(asked.pid)} from ${instant(from)} until ${instant(until)}\n`);
  return 0;
}
