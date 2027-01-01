/**
 * The lock's state: the queue, the turns its hooks keep and the log, behind one small interface (a directory).
 * Every change is
 * made under the store's mutex, and every file is written whole (a temporary file renamed over it), so a
 * reader never sees half a ticket. Files are parsed at this boundary: a malformed one is left out and listed
 * in the snapshot's `refused`, naming it and why, never a ticket taken on trust, nor a reason to
 * refuse every run.
 *
 * Layout of a store's directory:
 * - `queue/<id>.json`: a waiting ticket;
 * - `mutex/`: held while a change is made. It is built aside with its file `expires` (the time it may be
 *   broken at, and its holder's token) and renamed into place in one step, so it never exists
 *   without it: a holder that died blocks the store until that time, never longer. A time that cannot be read (a
 *   foreign directory, a file a power loss left empty) is the directory's own time plus the mutex's span, and a time
 *   further ahead than that span is broken at once, as the clock that wrote it was stepped back or is another's. A
 *   holder releases only a
 *   mutex holding its own token. Review only: two processes breaking the same stale mutex at once can
 *   take a fresh one by mistake in the instant between the rename and its re-check; the one that did gives
 *   it back, and a change starts no process (the waiters are read before it, run.ts's `rank`) and only reads and
 *   writes these files, so it needs a holder dead mid-change and a race to matter;
 * - `grants/<id>.json`: a turn not yet used, as the run's hooks write it;
 * - `grants-used/<id>.json`: a turn a run consumed, kept for a day so that its id stays refused as used;
 * - `log.jsonl`: one line per event, appended.
 */

import { appendFileSync, closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { RunClass, Ticket } from "./admission.ts";
import { PID_MOST } from "./child.ts";
import { writeWhole } from "./files.ts";
import { parseGrant, parseUsed, type Grant, type UsedGrant } from "./grant-records.ts";

/** A file of the store it could not read: its path, and why (kept apart, never split back from one text). */
export interface Refused {
  /** The file's path. */
  readonly file: string;
  /** Why it was left out. */
  readonly reason: string;
}

/** What the store keeps, read whole. */
export interface Snapshot {
  /** The waiting tickets. */
  readonly queue: readonly Ticket[];
  /** The grants not yet used, expired ones included: their next reader drops those. */
  readonly grants: readonly Grant[];
  /** The grants used, kept for a day. */
  readonly used: readonly UsedGrant[];
  /**
   * The files it could not read, left out of the lists above: one bad file is refused alone, never every run.
   */
  readonly refused: readonly Refused[];
}

/** The state's interface: what the lock does with its state, wherever it is kept. */
export interface State {
  /**
   * Runs `change` under the mutex with the state as it is; `undefined` when the mutex is held.
   * @throws {Error} what `change` or a write of its `Edit` throws (a `StateError` for an id that is no file name), or
   * what the file system throws taking the mutex; the mutex is given back either way.
   */
  readonly change: <T>(change: (snapshot: Snapshot, edit: Edit) => T) => T | undefined;
  /**
   * The queue's tickets, read without the mutex, whether it is held or not: each file is written whole, so none is
   * read in half. Already old when it returns: what a change does with it is checked again in the change. A file
   * that does not parse is left out, said by the next change's `refused`.
   */
  readonly queued: () => readonly Ticket[];
  /**
   * Appends `event` to the log, stamped with the clock, without the mutex: one line written whole by one append, so
   * that a busy store never drops it. Lines of several runs keep the order they were appended in.
   * @throws {Error} what the file system throws appending it.
   */
  readonly append: (event: Readonly<Record<string, unknown>>) => void;
}

/** The writes a change may make. */
export interface Edit {
  /** Adds a ticket to the queue. */
  readonly enqueue: (ticket: Ticket) => void;
  /** Removes a ticket: one whose run started, or that gave up waiting. */
  readonly release: (id: string) => void;
  /** Appends one event to the log. */
  readonly log: (event: Readonly<Record<string, unknown>>) => void;
  /** Adds a grant. */
  readonly grant: (grant: Grant) => void;
  /** Consumes a grant: kept as used, removed from the grants. */
  readonly use: (used: UsedGrant) => void;
  /** Removes a grant not used. */
  readonly dropGrant: (id: string) => void;
  /** Removes a used grant. */
  readonly dropUsed: (id: string) => void;
}

/** An id the store refuses to write or remove a file under (a file it reads is never an error: it is listed in `refused`). */
export class StateError extends Error {
  /** The error for `file`, saying what is wrong with it. */
  public constructor(file: string, reason: string) {
    super(`${file}: ${reason}`);
    this.name = "StateError";
  }
}

/** The highest priority a ticket carries, as a priorities file's entry is at most (`policy-files.ts`). */
const PRIORITY_MOST = 100;

/** The run classes, to check a parsed class against. */
const CLASSES: readonly RunClass[] = ["light", "heavy", "measure"];

/**
 * What every ticket file declares its run needs: one core, no memory, no time, a field kept for another reader of the
 * queue, outside the package's versioning as the rest of the store is (no format of it is versioned yet); this version
 * declares no needs and its admission does not read the field, so a ticket read back leaves it out.
 */
const DECLARED = { cores: 1, memoryMiB: 0, minutes: 0 } as const;

/** An id is a file name: letters, digits, `.`, `_` and `-`, at most 128, never `.` or `..`. */
export function validId(id: string): boolean {
  return /^[A-Za-z0-9._-]{1,128}$/u.test(id) && id !== "." && id !== "..";
}

/** Whether `value` is a plain object, so that its fields can be read. */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `value` is a finite number at least `least`. */
function atLeast(value: unknown, least: number): value is number {
  return Number.isFinite(value) && Number(value) >= least;
}

/**
 * `value` as a ticket, or why it is none: a field it does not know is left out, so that a store another version wrote
 * still reads; a waiter whose pid no process can have (above `most`, this system's `PID_MOST`) is none.
 */
export function parseTicket(value: unknown, most = PID_MOST): Ticket | string {
  if (!isRecord(value)) {
    return "not an object";
  }
  const { id, session, runClass, enqueuedAt, waiter } = value;
  if (typeof id !== "string" || !validId(id)) {
    return "no valid id";
  }
  if (typeof session !== "string" || session === "") {
    return "no session";
  }
  const known = CLASSES.find((name) => name === runClass);
  if (known === undefined) {
    return "no run class";
  }
  if (!atLeast(enqueuedAt, 0)) {
    return "no arrival time";
  }
  const { first } = value;
  if (first !== undefined && (typeof first !== "string" || !validId(first))) {
    return "no valid grant";
  }
  const { gpu } = value;
  if (gpu !== undefined && gpu !== true) {
    return "no valid GPU mark";
  }
  const { ready } = value;
  if (ready !== undefined && ready !== false) {
    return "no valid readiness";
  }
  const { priority } = value;
  if (priority !== undefined && !(Number.isSafeInteger(priority) && atLeast(priority, 0) && priority <= PRIORITY_MOST)) {
    return "no valid priority";
  }
  if (!isRecord(waiter) || typeof waiter["host"] !== "string" || waiter["host"] === "" || !Number.isSafeInteger(waiter["pid"]) || !atLeast(waiter["pid"], 1) || waiter["pid"] > most || typeof waiter["started"] !== "string" || waiter["started"] === "") {
    return "no valid waiter";
  }
  return {
    id,
    session,
    runClass: known,
    enqueuedAt,
    waiter: { host: waiter["host"], pid: waiter["pid"], started: waiter["started"] },
    ...(first === undefined ? {} : { first }),
    ...(gpu === undefined ? {} : { gpu }),
    ...(priority === undefined ? {} : { priority }),
    ...(ready === undefined ? {} : { ready }),
  };
}

/**
 * A store in `root`, its clock `now`, its mutex broken after `mutexMs`; `writeTime` writes the mutex's time into its file,
 * the system's write by default (a test's stands for a disk that fills).
 */
export function directoryState(root: string, now: () => number, mutexMs: number, writeTime: (fd: number, text: string) => void = writeText): State {
  const queueDir = join(root, "queue");
  const mutex = join(root, "mutex");
  const grantDir = join(root, "grants");
  const usedDir = join(root, "grants-used");
  for (const dir of [queueDir, grantDir, usedDir]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  return {
    change: (change) => {
      const token = take();
      if (token === undefined) {
        return undefined;
      }
      try {
        const refused: Refused[] = [];
        return change(
          {
            queue: read(queueDir, parseTicket, refused),
            grants: read(grantDir, (value) => parseGrant(value, validId), refused),
            used: read(usedDir, (value) => parseUsed(value, validId), refused),
            refused,
          },
          edit(),
        );
      } finally {
        release(token);
      }
    },
    queued: () => read(queueDir, parseTicket, []),
    append: (event) => {
      appendFileSync(join(root, "log.jsonl"), `${JSON.stringify({ at: now(), ...event })}\n`, { mode: 0o600 });
    },
  };

  /**
   * Takes the mutex, breaking a stale one; its holder's token, or `undefined` when it is held.
   * @throws {Error} what the file system throws making its own mutex, the store left as it was.
   */
  function take(): string | undefined {
    const token = `${String(now() + mutexMs)} ${randomUUID()}`;
    const mine = `${mutex}.${randomUUID()}`;
    mkdirSync(mine, { mode: 0o700 });
    // Not flushed to the disk: on macOS a flush is the whole drive's cache, seconds a change on a busy machine, for every
    // run. A power loss that leaves the time empty leaves a mutex whose time cannot be read, broken at the directory's
    // own time plus `mutexMs` (`stale`), never held for longer. One that cannot be written is removed, so that the store
    // is left as it was.
    try {
      const fd = openSync(join(mine, "expires"), "wx", 0o600);
      try {
        writeTime(fd, token);
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      rmSync(mine, { recursive: true, force: true });
      throw error;
    }
    if (placed(mine)) {
      return token;
    }
    if (stale(mutex)) {
      const aside = `${mutex}.stale.${randomUUID()}`;
      if (moved(mutex, aside)) {
        if (!stale(aside)) {
          // A fresh mutex replaced the stale one before the rename: give it back.
          moved(aside, mutex);
        } else {
          rmSync(aside, { recursive: true });
          if (placed(mine)) {
            return token;
          }
        }
      }
    }
    rmSync(mine, { recursive: true });
    return undefined;
  }

  /**
   * Gives the mutex back when it is still this holder's: renamed aside in one step, then removed. Never
   * removed in place: a recursive removal empties it before it removes it, and a rename by another run
   * onto that empty directory succeeds, so the removal would then fail on the other run's mutex (seen as
   * a rare crash of a run, 2026-11-29). A mutex renamed aside that is not its own (its own expired and
   * was broken, and another run holds a new one) is put back at once; review only: in that instant a third
   * run could take the mutex beside its holder, which needs this holder to have outlived its expiry.
   */
  function release(token: string): void {
    const aside = `${mutex}.released.${randomUUID()}`;
    // A mutex already gone leaves nothing aside: its token reads as none, and the rename back fails.
    moved(mutex, aside);
    if (readText(join(aside, "expires")) === token) {
      rmSync(aside, { recursive: true });
    } else {
      moved(aside, mutex);
    }
  }

  /** Whether `dir` became the mutex: a rename fails while a mutex, never empty, is there. */
  function placed(dir: string): boolean {
    return moved(dir, mutex);
  }

  /** Whether `from` was renamed to `to`. */
  function moved(from: string, to: string): boolean {
    try {
      renameSync(from, to);
    } catch {
      return false;
    }
    return true;
  }

  /**
   * Whether the mutex `dir` may be broken: its time (`expires`, `<time> <token>`) has come, or is further ahead than
   * `mutexMs`; a time that cannot be read is the directory's own plus `mutexMs`. Never a mutex already gone.
   */
  function stale(dir: string): boolean {
    // The directory, then its time, then the clock: nothing read was made after the clock's reading, which a mutex
    // released and made again during the check would otherwise be, read as made ahead of the clock and broken while
    // held. Whole milliseconds, as the clock gives them. A mutex already gone has no time of its own: not a number
    // (`Object` of nothing has no `mtimeMs`), which no comparison below passes (review: no test reaches it between
    // the reads).
    const made = Math.floor(Number(Reflect.get(Object(lstatSync(dir, { throwIfNoEntry: false })), "mtimeMs")));
    const time = /^(\d+) \S+$/u.exec(String(readText(join(dir, "expires"))))?.[1];
    const at = now();
    const expires = time === undefined ? made + mutexMs : Number(time);
    return expires <= at || expires > at + mutexMs;
  }

  /** The text of `file`, or `undefined` when it cannot be read (a mutex gone). */
  function readText(file: string): string | undefined {
    let text: string | undefined;
    try {
      text = new TextDecoder().decode(readFileSync(file));
    } catch {
      // Gone: no text.
    }
    return text;
  }

  /** Every entry of `dir` that parses, in the order of their names (admission orders them); each other one is added to `refused`. */
  function read<T>(dir: string, parse: (value: unknown) => T | string, refused: Refused[]): T[] {
    const found: T[] = [];
    for (const name of jsonEntries(readdirSync(dir))) {
      const file = join(dir, name);
      let parsed: T | string = "not JSON";
      try {
        parsed = parse(JSON.parse(new TextDecoder().decode(readFileSync(file))));
      } catch {
        // Not JSON, or gone since the listing: refused as not JSON.
      }
      if (typeof parsed === "string") {
        refused.push({ file, reason: parsed });
      } else {
        found.push(parsed);
      }
    }
    return found;
  }

  /**
   * Writes `value` to `file` whole (`writeWhole`), its temporary named apart, so that none left by a crash blocks the next.
   * @throws {Error} what the file system throws.
   */
  function write(file: string, value: unknown): void {
    writeWhole(file, `${JSON.stringify(value)}\n`, `${file}.${randomUUID()}.tmp`);
  }

  /**
   * The file of `id` in `dir`, the id checked first.
   * @throws {StateError} for an id that is no file name (`validId`).
   */
  function fileOf(dir: string, id: string): string {
    if (!validId(id)) {
      throw new StateError(dir, `refused id ${JSON.stringify(id).slice(0, 140)}`);
    }
    return join(dir, `${id}.json`);
  }

  /** The writes of one change. */
  function edit(): Edit {
    return {
      enqueue: (ticket) => {
        write(fileOf(queueDir, ticket.id), { ...ticket, declared: DECLARED });
      },
      release: (id) => {
        rmSync(fileOf(queueDir, id), { force: true });
      },
      log: (event) => {
        appendFileSync(join(root, "log.jsonl"), `${JSON.stringify({ at: now(), ...event })}\n`);
      },
      grant: (grant) => {
        write(fileOf(grantDir, grant.id), grant);
      },
      // A grant is used only as the change read it, under the mutex: a file gone there makes the claim
      // suspect, so it throws.
      use: (used) => {
        write(fileOf(usedDir, used.grant.id), used);
        rmSync(fileOf(grantDir, used.grant.id));
      },
      // Every poll of every run drops what is stale: two runs in the mutex's review-only window (two
      // breakers of a stale mutex) can drop the same file, and the second finds it gone, which is fine.
      dropGrant: (id) => {
        rmSync(fileOf(grantDir, id), { force: true });
      },
      dropUsed: (id) => {
        rmSync(fileOf(usedDir, id), { force: true });
      },
    };
  }
}

/**
 * The names of `entries` (a directory's listing) that are the store's files, `*.json`, in sorted order: so that the
 * store's refusals are said in one order whatever order the file system lists them in, and a write's temporary file
 * is never read as one.
 */
export function jsonEntries(entries: readonly string[]): string[] {
  return entries.filter((entry) => entry.endsWith(".json")).sort();
}

/** Writes `text` at `fd`, whole: the system's write, which a full disk refuses. */
function writeText(fd: number, text: string): void {
  writeSync(fd, text);
}
