/**
 * A reservation's keeper, left running detached by the run that made the reservation (`reservation.ts`): while the
 * reservation's entry still holds its line (one made again replaces it, and its own keeper takes over), it removes the
 * entry once the process that reserved the room ends, or its pid is another process's, or the reservation's end comes.
 * A process whose start time cannot be read lives, as every reading of the lock has it (`livesBy`), so that a keeper
 * never ends a reservation on a reading it could not make; a later run then finds the process gone.
 */

import type { Child } from "./child.ts";
import type { FileText } from "./places.ts";

/** What the keeper reads and changes: the entry, the clock, whether a process lives, and its sleep between readings. */
export interface KeeperIo {
  /** The entry as the lock reads a file (`fileText`): a FIFO or a directory at its name is no text, never waited on. */
  readonly read: (entry: string) => FileText;
  /** Removes the entry, nothing when it is gone. */
  readonly remove: (entry: string) => void;
  /** The clock, in ms. */
  readonly now: () => number;
  /** Whether the process `child` lives: its pid running with its start time, or unreadable (`lives`), its reading given `timeoutMs`. */
  readonly lives: (child: Child, timeoutMs: number) => boolean;
  /** Waits `ms`. */
  readonly sleep: (ms: number) => Promise<void>;
}

/** A reservation a keeper keeps: its entry and line as the reservation wrote them, its process, its end, the poll and the time a reading is given. */
export interface Kept {
  /** The reservation's entry, in the measure room. */
  readonly entry: string;
  /** The line the entry holds, without its newline (`reservationLine`). */
  readonly line: string;
  /** The process that reserved the room. */
  readonly child: Child;
  /** The reservation's end, in seconds since the epoch. */
  readonly until: number;
  /** How long it sleeps between readings, in ms. */
  readonly pollMs: number;
  /** How long each reading of its process may take, in ms: the reservation's `read_timeout`, since the keeper reads no settings. */
  readonly readTimeoutMs: number;
}

/**
 * Keeps `kept`: reads it again every `pollMs` while its entry holds its line, before its end, and its process lives;
 * then removes the entry if it still holds the line, never one made again since.
 */
export async function keep(kept: Kept, io: KeeperIo): Promise<void> {
  const holds = (): boolean => {
    const text = io.read(kept.entry);
    // Exactly as the reservation wrote it, its newline included.
    return text.kind === "text" && text.text === `${kept.line}\n`;
  };
  while (holds() && io.now() < kept.until * 1000 && io.lives(kept.child, kept.readTimeoutMs)) {
    await io.sleep(kept.pollMs);
  }
  if (holds()) {
    io.remove(kept.entry);
  }
}

/** A whole number written in decimal, without a sign or a leading zero, as the run writes the keeper's numbers. */
const WHOLE = /^(?:0|[1-9][0-9]*)$/u;

/**
 * The reservation the keeper's arguments name, as the run passes them (`keeperArgs`): the entry, the line, the pid, its
 * start time, the end in seconds, the poll and the reading time in ms; `undefined` for any other form, so that a keeper started wrong
 * keeps nothing (and removes nothing).
 */
export function keptOf(args: readonly string[]): Kept | undefined {
  const [entry, line, pid, started, until, pollMs, readTimeoutMs, ...more] = args;
  if (entry === undefined || line === undefined || pid === undefined || started === undefined || until === undefined || pollMs === undefined || readTimeoutMs === undefined || more.length > 0) {
    return undefined;
  }
  const numbers = [pid, until, pollMs, readTimeoutMs].map((text) => (WHOLE.test(text) ? Number(text) : Number.NaN));
  const [child, end, poll, reading] = numbers;
  if (child === undefined || end === undefined || poll === undefined || reading === undefined || !numbers.every((one) => Number.isSafeInteger(one)) || child === 0 || poll === 0 || reading === 0 || entry === "" || started === "") {
    return undefined;
  }
  return { entry, line, child: { pid: child, started }, until: end, pollMs: poll, readTimeoutMs: reading };
}

/** The keeper's arguments for `kept`, the form `keptOf` reads back. */
export function keeperArgs(kept: Kept): string[] {
  return [kept.entry, kept.line, String(kept.child.pid), kept.child.started, String(kept.until), String(kept.pollMs), String(kept.readTimeoutMs)];
}
