/**
 * The lock's places, its commit point: the exclusive
 * lock `$LOCK` (heavy runs and measures), the light slots `$LOCK.light.1` to `.8`, the measures' waiting
 * room `$LOCK.measure/<pid>`, and the reaper `$LOCK.reap`, each a directory made atomically by `mkdir`.
 * A place holds `pid` (its holder), `command` and `class`, one file each, readable by a shell, and `holder`
 * (its own pid and start time, JSON), so that a pid the system gave again never keeps a place, and `child` (its command's, JSON): the orphan rule, so
 * that a place whose holder crashed stays held while its child lives, and only a dead child frees it. A
 * measure's entry in the waiting room, a regular file, holds its start time the same way; an empty one is judged by
 * its pid alone. A campaign's reservation (`reservation.ts`) is an entry too, which holds until its end.
 *
 * A place is stale when its holder is gone and it has no live child, or when it names no holder and is
 * older than `STALE_MS` (a run killed between taking it and writing its pid). A stale place is removed under
 * the reaper, read again inside it, so two runs that find the same stale place never remove the one the
 * first of them then took.
 */

import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, readlinkSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Child } from "./child.ts";
import { MOST_LIGHT_SLOTS } from "./readings.ts";
import { reservedBy } from "./reservation.ts";

/**
 * How old a place with no holder, or a reaper, must be to be removed, in ms: 60 seconds, well past the few milliseconds
 * between a place's `mkdir` and its first file, and above the reaper's longest hold (its race pause and two readings at
 * their ceiling, `READ_TIMEOUT_MOST_S`, leaving at least `PAUSE_ROOM_MS` to a race pause an embedding program sets),
 * as a test computes from the constants.
 */
export const STALE_MS = 60_000;

/** The room `STALE_MS` leaves, past two readings at their ceiling, for the reaper's race pause, in ms: 10 seconds. */
export const PAUSE_ROOM_MS = 10_000;

/** What the places need of the machine: seams for the tests. */
export interface PlacesIo {
  /** This user's id: the owner of every place the lock makes. */
  readonly uid: number;
  /** This run's own process, which the reaper names while it holds it. */
  readonly self: Child;
  /** The clock, in ms. */
  readonly now: () => number;
  /** Whether a process of this pid lives (`kill -0`). */
  readonly alive: (pid: number) => boolean;
  /** Whether a child still lives: its pid, started when it was. */
  readonly lives: (child: Child) => boolean;
  /**
   * A child as one reading sees it, its pid started when it was: gone, living, or living and stopped; one whose state
   * cannot be read lives and is not stopped, as `lives` has it.
   */
  readonly seen: (child: Child) => "gone" | "lives" | "stopped";
  /** Waits before a removal under the reaper: the run's `racePauseMs`, none for a real run. */
  readonly pause: () => Promise<void>;
  /** Tells the log that a place is kept for an orphaned child of a crashed supervisor. */
  readonly orphaned: (place: string, child: Child) => void;
}

/** The most bytes a file of the lock may hold to be read: our choice, far above a line, so that a huge file is never read whole. */
export const MOST_BYTES = 65_536;

/** What a file of the lock holds: nothing there, its text, or a refusal with why. */
export type FileText = { readonly kind: "absent" } | { readonly kind: "text"; readonly text: string } | { readonly kind: "refused"; readonly why: string };

/** What the file system said, short: its code, which every error Node's file system throws carries (`EACCES`). */
function causeOf(error: unknown): string {
  const code: unknown = Reflect.get(Object(error), "code");
  return String(code);
}

/**
 * The file `file` as the lock reads one: absent when nothing is there (`absent`), its text when it is a regular file of
 * at most `MOST_BYTES` bytes, and refused otherwise, with why: a directory, any other kind of file (opened without
 * waiting, so that a FIFO never holds a poll), one too large, or what the file system refused opening it.
 * @throws {Error} what the file system throws reading a regular file it opened (an I/O error of the disk).
 */
export function fileText(file: string): FileText {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error: unknown) {
    return absent(error) ? { kind: "absent" } : { kind: "refused", why: causeOf(error) };
  }
  try {
    const kind = fstatSync(fd);
    if (!kind.isFile()) {
      return { kind: "refused", why: kind.isDirectory() ? "is a directory" : "is no regular file" };
    }
    // One byte past the most, so that a file that holds more is told apart from one that holds exactly the most.
    const buffer = Buffer.alloc(MOST_BYTES + 1);
    let length = 0;
    // Read until the end of the file (a read of 0 bytes) or one byte past the most, with no start value to stand for a read.
    while (length <= MOST_BYTES) {
      const got = readSync(fd, buffer, length, buffer.length - length, null);
      if (got === 0) {
        break;
      }
      length += got;
    }
    return length > MOST_BYTES ? { kind: "refused", why: `holds more than ${String(MOST_BYTES)} bytes` } : { kind: "text", text: new TextDecoder().decode(buffer.subarray(0, length)) };
  } finally {
    closeSync(fd);
  }
}

/**
 * The text of a file, or `undefined` when there is none to read: absent or refused alike, for the readers where both
 * mean no value (a place's holder or child, a reaper's holder as it is released); a place, a threshold and the mode file read `fileText` instead.
 */
export function readOptional(file: string): string | undefined {
  const read = fileText(file);
  return read.kind === "text" ? read.text : undefined;
}

/** Whether a place holds a file of its holder it cannot read: then it is held, never judged by its age. */
function unreadable(place: string): boolean {
  return ["pid", "holder", "child"].some((name) => fileText(join(place, name)).kind === "refused");
}

/** Whether `error`, thrown by the file system, says that a path is absent: none there, or a part of it no directory; never a value that is no `Error`. */
export function absent(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

/** Removes `path` and everything under it; nothing when it is already gone (another run removed it). */
export function remove(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

/** Every name the lock writes in a place: its holder's files, its command's, and the orphan mark (a directory). */
export const PLACE_NAMES = ["pid", "command", "class", "holder", "child", "orphan"] as const;

/**
 * Removes the place `place` of another run of the user `uid`, read without following a link: `"removed"`; `"gone"`
 * when nothing is there; else why it is no place the lock made, every file left as it was: a file or a link at its
 * path, a directory another user owns, or a name in
 * it the lock never writes (`PLACE_NAMES`, the orphan mark an empty directory). So that a lock path set by mistake on
 * a directory of the user's is refused, never emptied.
 */
export function removePlace(place: string, uid: number): "removed" | "gone" | { readonly refused: string } {
  const found = lstatSync(place, { throwIfNoEntry: false });
  if (found === undefined) {
    return "gone";
  }
  if (!found.isDirectory()) {
    return { refused: "is no directory the lock made" };
  }
  if (found.uid !== uid) {
    return { refused: "is owned by another user" };
  }
  const names = entries(place);
  const foreign = names.find((name) => !PLACE_NAMES.some((known) => known === name) || (name === "orphan" ? !emptyDirectory(join(place, name)) : !lstatSync(join(place, name)).isFile()));
  if (foreign !== undefined) {
    return { refused: `holds ${foreign}, which the lock never writes` };
  }
  for (const name of names) {
    if (name === "orphan") {
      rmdirSync(join(place, name));
    } else {
      unlinkSync(join(place, name));
    }
  }
  rmdirSync(place);
  return "removed";
}

/**
 * Why the directory `dir`, which the lock made or found for this user (`uid`) alone (its store, its waiting room), may
 * not be used, or `undefined` when it may: it must be a directory, no link, that this user owns and no one else may
 * write in. In a sticky directory such as `/tmp`, another account could make it first, or plant a link there, and so
 * read the runs' command lines or write where the lock appends.
 */
export function ownDirectoryProblem(dir: string, uid: number): string | undefined {
  const found = lstatSync(dir, { throwIfNoEntry: false });
  if (found === undefined) {
    return `${dir} does not exist`;
  }
  if (found.isSymbolicLink() || !found.isDirectory()) {
    return `${dir} is no directory of its own (a link, or another kind of file)`;
  }
  if (found.uid !== uid) {
    return `${dir} is owned by another user`;
  }
  return (found.mode & 0o022) === 0 ? undefined : `${dir} is writable by others`;
}

/** How many links a lock's directory may go through before it is refused: more than a system's own path needs. */
const MOST_LINKS = 8;

/**
 * Why the directory of `lock` may not hold the places of the user `uid`, or `undefined` when it may: it must be a
 * directory this user owns that no one else may write in, so that another account can neither make the lock's name
 * first, nor plant a link where the lock removes what it finds, nor replace a place between two reads. The one
 * exception is a directory of `shared`, named by a policy whose lock other programs share there: accepted only when
 * it is a sticky directory the system owns (`/tmp`'s), where no other user may remove or rename this user's places
 * and each place is checked where it is used (`unowned`); none by default. A link on the way is followed when this
 * user or the system owns it, at most `MOST_LINKS`.
 */
export function lockParentProblem(lock: string, uid: number, shared: readonly string[]): string | undefined {
  let dir = dirname(lock);
  for (let hop = 0; hop <= MOST_LINKS; hop += 1) {
    const found = lstatSync(dir, { throwIfNoEntry: false });
    if (found === undefined) {
      return `its directory ${dir} does not exist`;
    }
    if (!found.isSymbolicLink()) {
      if (!found.isDirectory()) {
        return `its directory ${dir} is no directory`;
      }
      if (shared.includes(dir) && found.uid === 0 && (found.mode & 0o1000) !== 0) {
        return undefined;
      }
      if (found.uid !== uid) {
        return `its directory ${dir} is owned by another user`;
      }
      return (found.mode & 0o022) === 0 ? undefined : `its directory ${dir} is writable by others`;
    }
    if (found.uid !== uid && found.uid !== 0) {
      return `its directory ${dir} is a link another user owns`;
    }
    if (hop === MOST_LINKS) {
      break;
    }
    dir = resolve(dirname(dir), readlinkSync(dir));
  }
  return `its directory ${dirname(lock)} is a chain of links longer than ${String(MOST_LINKS)}`;
}

/** Whether `path` is a directory, not a link, that holds nothing; not when it is gone (another run removed it). */
function emptyDirectory(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true && entries(path).length === 0;
}

/**
 * Whether `name`, an entry of the waiting room, is one the lock writes: a pid, as a regular file. Anything else (a
 * directory, empty or not, a link, a name of another kind) is no measure's, and is never removed.
 */
function roomEntry(room: string, name: string): boolean {
  if (!/^[1-9][0-9]*$/u.test(name)) {
    return false;
  }
  // Gone between the listing and this look (a measure ended, another run removed a dead entry): no entry.
  return lstatSync(join(room, name), { throwIfNoEntry: false })?.isFile() === true;
}

/**
 * The mark a waiting measure writes beside its entry in the waiting room `room` while it waits, removed once it holds
 * its place: a measure found stopped while it waits is passed over, never one that holds its place. A name older
 * versions skip, since an entry's name is a pid alone (`roomEntry`).
 */
export function waitingMark(room: string, pid: number | string): string {
  return join(room, `${String(pid)}.waiting`);
}

/** Whether a regular file stands at `path`. */
function regularAt(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

/** Whether the waiting mark of `name` in `room` stands, as a regular file. */
function marked(room: string, name: string): boolean {
  return regularAt(waitingMark(room, name));
}

/**
 * Removes a waiting room's entry `roomEntry` accepted, a regular file: nothing when it is gone (another run removed it
 * first). Never a directory, which `rmSync` without `recursive` refuses: one that stands in its place since it was
 * read ends the run with the file system's refusal, nothing removed.
 * @throws {Error} any refusal of the file system but the file's absence, as it gives it.
 */
function removeEntry(path: string): void {
  rmSync(path, { force: true });
}

/** The names in `dir`, none when it is absent. */
export function entries(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Whether `dir` was made now, by this call: `mkdir` fails when it exists. */
export function made(dir: string): boolean {
  try {
    // For this user alone: a place holds the command line of its run.
    mkdirSync(dir, { mode: 0o700 });
  } catch {
    return false;
  }
  return true;
}

/** A place's holder, as its `pid` file names it; `undefined` when it names none, a text that is no pid included. */
export function holderOf(place: string): number | undefined {
  const text = readOptional(join(place, "pid"))?.trim();
  return text !== undefined && /^[1-9][0-9]*$/u.test(text) ? Number(text) : undefined;
}

/** A place's child, from its `child` file; `undefined` when it has none that reads as one. */
export function childOf(place: string): Child | undefined {
  return processIn(join(place, "child"));
}

/** The process a file names as JSON, `{ pid, started }`; `undefined` when it names none. */
function processIn(file: string): Child | undefined {
  let value: unknown;
  try {
    value = JSON.parse(String(readOptional(file)));
  } catch {
    // No file, or not JSON: no process (`value` stays undefined).
  }
  // Read outside the parse's catch, so that a check missing would fail on the values it lets through.
  return typeof value === "object" && value !== null && "pid" in value && "started" in value && typeof value.pid === "number" && typeof value.started === "string" ? { pid: value.pid, started: value.started } : undefined;
}

/** Whether `from` was renamed to `to`: a rename fails onto a directory that holds anything, or from one gone. */
function moved(from: string, to: string): boolean {
  try {
    renameSync(from, to);
  } catch {
    return false;
  }
  return true;
}

/** Whether `path` exists and is older than `ms` now. */
function older(path: string, now: number, ms: number): boolean {
  const found = statSync(path, { throwIfNoEntry: false });
  return found !== undefined && now - found.mtimeMs > ms;
}

/** The places of the lock `lock`, and what they do. */
export interface Places {
  /** The exclusive lock. */
  readonly lock: string;
  /**
   * Every light slot a run may hold, as many as the slots file may allow (MOST_LIGHT_SLOTS): a run takes the first
   * ones the file allows now, and a measure, the reaper and `holds` see them all, whatever the count now.
   */
  readonly slots: readonly string[];
  /** The measures' waiting room. */
  readonly room: string;
  /** The GPU slot, `$LOCK.gpu`, held beside its class's place by a run given `--gpu`. */
  readonly gpu: string;
  /** Whether `place` is stale now. */
  readonly stale: (place: string) => boolean;
  /** Removes `place` when it is stale, under the reaper; why it refused to, a place the lock did not make, else `undefined`. */
  readonly reap: (place: string) => Promise<string | undefined>;
  /**
   * What holds the door, other than `own`: a campaign's reservation, else a measure that waits or runs, else nothing;
   * the entries of measures gone, and of reservations ended, are removed, and so is a waiting mark left with no entry
   * by a measure no longer living. Each measure's entry is read once (`PlacesIo.seen`).
   */
  readonly measureWaits: (own: number) => "reservation" | "measure" | undefined;
  /** Whether a light slot is held now, its stale ones reaped; a slot the lock did not make, by its path and why. */
  readonly lightsRun: () => Promise<boolean | { readonly place: string; readonly refused: string }>;
  /**
   * The first of the lock's places that exists and is no directory this user owns (a link planted at its path, a file,
   * another user's directory), by its path and why; `undefined` when every one is sound. Read at each poll, before a
   * place is used, so that in a shared sticky directory a place replaced since is never followed.
   */
  readonly unowned: () => { readonly place: string; readonly refused: string } | undefined;
  /** Whether `pid` holds the lock or a light slot that is not stale: alive, or crashed with its command still running. */
  readonly holds: (pid: number) => boolean;
}

/** The places of `lock`. */
export function places(lock: string, io: PlacesIo): Places {
  const slots = Array.from({ length: MOST_LIGHT_SLOTS }, (_slot, index) => `${lock}.light.${String(index + 1)}`);
  const room = `${lock}.measure`;
  const gpu = `${lock}.gpu`;
  const reaper = `${lock}.reap`;

  const stale = (place: string): boolean => {
    // Held while its holder cannot be read: a live holder's place is never taken for an old one.
    if (unreadable(place)) {
      return false;
    }
    const holder = holderOf(place);
    // A holder that wrote its start time is judged by it; one that did not (a shell's) by its pid alone.
    const known = processIn(join(place, "holder"));
    if (holder === undefined) {
      // No pid it can read: a holder that wrote its start time still holds it while it lives, never freed for a
      // pid file it is writing or one spoiled; else the place is judged by its age.
      return known === undefined ? older(place, io.now(), STALE_MS) : !io.lives(known) && older(place, io.now(), STALE_MS);
    }
    if (known?.pid === holder ? io.lives(known) : io.alive(holder)) {
      return false;
    }
    const child = childOf(place);
    if (child !== undefined && io.lives(child)) {
      if (made(join(place, "orphan"))) {
        io.orphaned(place, child);
      }
      return false;
    }
    return true;
  };

  /**
   * Removes `place` when it is stale, under the reaper, which names this run while it holds it and is given back
   * whatever the removal does. A reaper held by a run that is gone is broken, to be taken at a later poll: renamed aside,
   * read again there, and put back if its holder lives (one took it meanwhile). A live holder's is never broken, however
   * long it holds it (a stopped run, a pause), since another run breaking it could then remove a place taken meanwhile;
   * only a reaper that names no holder (its run killed between making it and naming itself) is broken by age,
   * `STALE_MS`. Why it refused to remove `place`, a place the lock did not make, else `undefined`. Review only, as the
   * store's mutex: a reaper put back can fail when a third run made a new one in the instant since, which needs three
   * runs racing within that instant and a holder gone.
   */
  const reap = async (place: string): Promise<string | undefined> => {
    if (!stale(place)) {
      return undefined;
    }
    if (!made(reaper)) {
      if (reaperGone(reaper)) {
        const aside = `${reaper}.broken.${String(io.self.pid)}`;
        // Put back when it lives after all, or holds what the lock never writes, which is left as it is.
        if (moved(reaper, aside) && (!reaperGone(aside) || removePlace(aside, io.uid) !== "removed")) {
          moved(aside, reaper);
        }
      }
      return undefined;
    }
    try {
      writeFileSync(join(reaper, "holder"), JSON.stringify(io.self), { mode: 0o600 });
      if (!stale(place)) {
        return undefined;
      }
      await io.pause();
      const removal = removePlace(place, io.uid);
      return typeof removal === "string" ? undefined : removal.refused;
    } finally {
      // Its own reaper only: one moved aside as gone and made again by another run meanwhile is that run's. Set aside
      // under this run's name, read, and put back when it is not this run's, as the store's mutex is released.
      const leaving = `${reaper}.release.${String(io.self.pid)}`;
      if (moved(reaper, leaving)) {
        const holder = readOptional(join(leaving, "holder"));
        if (holder === JSON.stringify(io.self)) {
          removePlace(leaving, io.uid);
        } else {
          moved(leaving, reaper);
        }
      }
    }
  };

  /** Whether the reaper `dir` is held by no run: its holder gone, or none named and older than `STALE_MS`. */
  const reaperGone = (dir: string): boolean => {
    if (unreadable(dir)) {
      return false;
    }
    const holder = processIn(join(dir, "holder"));
    return holder === undefined ? older(dir, io.now(), STALE_MS) : !io.lives(holder);
  };

  return {
    lock,
    slots,
    room,
    gpu,
    stale,
    reap,
    unowned: () => {
      for (const place of [lock, ...slots, room, gpu, reaper]) {
        const found = lstatSync(place, { throwIfNoEntry: false });
        if (found !== undefined && (!found.isDirectory() || found.uid !== io.uid)) {
          return { place, refused: found.isDirectory() ? "is owned by another user" : "is no directory the lock made" };
        }
      }
      return undefined;
    },
    measureWaits: (own) => {
      let found: "reservation" | "measure" | undefined;
      for (const entry of entries(room)) {
        // A waiting mark whose entry is gone and whose pid lives no more is removed: its measure left between its two
        // removals. A mark removed wrongly only counts its measure as waiting, the side that keeps runs out.
        const lone = /^([1-9][0-9]*)\.waiting$/u.exec(entry)?.[1];
        // The name listed is the one judged and removed, so that only a mark's exact name is ever removed.
        if (lone !== undefined && lone !== String(own) && !roomEntry(room, lone) && regularAt(join(room, entry)) && !io.alive(Number(lone))) {
          removeEntry(join(room, entry));
          continue;
        }
        // A name the lock never writes there is no measure's: neither counted nor removed.
        if (entry === String(own) || !roomEntry(room, entry)) {
          continue;
        }
        const read = fileText(join(room, entry));
        const started = read.kind === "text" ? read.text.trim() : undefined;
        const pid = Number(entry);
        const reserved = reservedBy(started);
        // A campaign's reservation holds while its end is to come and its pid lives, started when it says; an entry
        // that cannot be read holds, as a place does, never removed for what it might say.
        // A measure's entry is read once (`seen`): whether it lives and whether it is stopped come from one reading.
        const seen = reserved === undefined && started !== undefined && started !== "" ? io.seen({ pid, started }) : undefined;
        const holds =
          read.kind === "refused" ||
          (reserved === undefined
            ? seen === undefined
              ? io.alive(pid)
              : seen !== "gone"
            : io.now() < reserved.until * 1000 && io.lives({ pid, started: reserved.started }));
        // A measure stopped while it waits (its mark stands) is passed over, neither counted nor removed, so that it
        // holds no run back until it runs again; one that holds its place has no mark, and is seen whatever its state.
        const passedOver = seen === "stopped" && marked(room, entry);
        if (passedOver) {
          continue;
        }
        if (holds) {
          // A reservation is said before a measure: it is the longer hold, and the one a run cannot see otherwise.
          found = reserved === undefined ? (found ?? "measure") : "reservation";
        } else {
          removeEntry(join(room, entry));
          removeEntry(waitingMark(room, entry));
        }
      }
      return found;
    },
    lightsRun: async () => {
      let busy = false;
      for (const slot of slots) {
        const refused = await reap(slot);
        if (refused !== undefined) {
          return { place: slot, refused };
        }
        busy ||= existsSync(slot);
      }
      return busy;
    },
    holds: (pid) => [lock, ...slots].some((place) => holderOf(place) === pid && !stale(place)),
  };
}
