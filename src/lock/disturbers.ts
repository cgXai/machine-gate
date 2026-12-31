/**
 * The measure guard's pure part: which processes disturb a measure, read from a settings file of
 * exact process names, and what a reading of `ps` shows of them since the measure's start.
 *
 * A measure waits to start while a disturber runs: one the active mode tolerates is admitted while it is idle
 * (`idle-app.ts`, `mode.ts`), every other disturber, the calm process included, always holds it. It is
 * marked invalid when, during its run, a disturber starts (one whose pid and name together the start did not see, so
 * that a disturber that takes the pid of another the start admitted is named), or one admitted idle turns busy, no
 * longer runs or has a share that cannot be read (its bundle's share read again at each reading, `turnedBusy`), or a
 * reading cannot see the processes (`seen`: ps could not start, did not answer in time, was ended by a signal, printed
 * too much, exited nonzero, printed a line the guard cannot read, or lists no launchd or not the lock's own process, a
 * necessary condition of a listing of the whole machine rather than a proof), each its own cause. The lock
 * reads `PS_QUERY` (`ps -A -ww -o pid=,ppid=,comm=` in the C locale, by absolute paths) once at the start, every
 * `SHARED_POLL_MS` until the command ends, then once more, and compares each line's basename exactly with the list: no
 * pattern, no substring, so a helper or a look-alike never counts. `pgrep -x` is not used: macOS matches it against a
 * name cut to 16 characters. A process that descends from the child the lock started (its parents, followed within
 * that one reading, lead to it) is left out: the measured command's own work never voids its measure. The guard only
 * observes: it signals, pauses and asks nothing of any process but the readings it starts, each killed past
 * `READ_TIMEOUT_MS`.
 *
 * Limits, by design:
 * - the detector is the truth only for the processes alive at a reading: a disturber that starts and exits between two
 *   readings (`SHARED_POLL_MS` apart) is invisible;
 * - a disturber is known by its pid and its name, so the same disturber started again under the very pid the start
 *   saw for it passes for the one admitted;
 * - a descendant of the measured command counts once it is no longer one: a process it leaves running when its parent
 *   ends is taken by launchd (pid 1) and then counts as any other, which fails safe; a walk up the parents that meets a
 *   cycle or a parent the reading does not list ends there, the process counted outside the tree;
 * - only a disturber's own executable is matched: a helper process (its name not on the list) is never one, though the
 *   share of an idle-admitted disturber counts every process of its bundle;
 * - a line the guard cannot read holds every measure while the process that prints it lives, said with the line: in the
 *   C locale `ps` escapes control and non-ASCII bytes (a newline in a name prints as `\012`, on one line, as probed on
 *   macOS 26 on 2026-12-20 and 2026-12-21), so a well-formed listing has none, and skipping one could skip a
 *   disturber;
 * - a listing that holds launchd and the lock's own process is taken as whole: one narrowed so that both stay visible
 *   would pass (none known on macOS, where `/bin/ps` is setuid root, and a sandbox that hides other processes hides the
 *   lock too);
 * - an idle-admitted disturber's share is `ps`'s `%cpu`, a decaying average read once per reading: a burst between
 *   two readings may go unseen (how short is not yet measured); one threshold, `IDLE_SHARE`, admits and voids, so a
 *   disturber idling near it may admit a measure, then void it at the next reading; the shares are a second reading,
 *   with no control of their own, milliseconds after the listing; and a process the measured command starts inside
 *   such a bundle counts in its share, which fails safe;
 * - the file is read once per run: a change while a measure waits takes effect at the next run;
 * - the lock's own processes are told apart by name alone (`LOCK_OWN`), so work outside the lock under one of those
 *   names, Node's included, is never seen;
 * - nothing else of the user's use of the machine is watched.
 */

import { basename } from "node:path";
import { escaped } from "../escaped.ts";
import { idleShare, shareOf, type Idleness } from "./idle-app.ts";
import { failureSaid, type Answer } from "./query.ts";
import { INVALIDATED_EXIT } from "./exits.ts";
import { DISK_QUERY, LOAD_QUERY, MEMORY_QUERY } from "./readings.ts";
import { markdownProse } from "./words.ts";

/** How often a measure's run reads the processes, in ms. */
export const SHARED_POLL_MS = 2000;



/**
 * The query that lists the processes: `env` sets the C locale for `ps` alone and unsets `COLUMNS`, and `-ww` asks for
 * every column, so that no width ever cuts a long path; both by absolute path, so that no other `ps` found first on
 * `PATH` (one that cuts names or prints another format) reads the machine.
 */
export const PS_QUERY = ["/usr/bin/env", ["-u", "COLUMNS", "LC_ALL=C", "/bin/ps", "-A", "-ww", "-o", "pid=,ppid=,comm="]] as const;

/** The query that reads the processes' shares of a core for the idle rule (`idle-app.ts`), asked as `PS_QUERY` is. */
export const SHARES_QUERY = ["/usr/bin/env", ["-u", "COLUMNS", "LC_ALL=C", "/bin/ps", "-A", "-ww", "-o", "%cpu=,comm="]] as const;

/** A process as `ps` lists it: its pid, its parent's and the basename of its command. */
export interface Process {
  /** Its pid. */
  readonly pid: number;
  /** Its parent's pid, as the same reading gives it. */
  readonly ppid: number;
  /** The basename of its command (its executable's path or argv0), spaces kept. */
  readonly name: string;
}

/**
 * What a reading of the shares saw of a disturber admitted idle that voids a measure (`turnedBusy`): it turned busy,
 * with its bundle's share in percent of one core; it no longer runs, no process of its bundle listed; or its share
 * could not be read, with why (ps gave no status, exited nonzero, or printed a line that cannot be read).
 */
export type Turned =
  | { readonly cause: "turned busy"; readonly disturber: string; readonly share: number }
  | { readonly cause: "gone"; readonly disturber: string }
  | { readonly cause: "share unseen"; readonly disturber: string; readonly why: string };

/**
 * What a reading saw that voids a measure, when (`seen`), and when the last reading that saw nothing was (`clean`), in
 * UTC, ISO 8601: a disturber started during the run, between the two; what the shares showed of a disturber admitted
 * idle (`Turned`); or processes that could not be seen, with the cause (`seen`). A sighting by the reading after the
 * command's end may come after the run's window.
 */
export type Sighting = ({ readonly cause: "started"; readonly disturber: string } | Turned | { readonly cause: "unseen"; readonly why: string }) & { readonly clean: string; readonly seen: string };

/** Why a measure was invalidated: what was seen, and the run's window, in UTC, ISO 8601. */
export type Invalidated = Sighting & {
  /** The command's run, from its start to its end. */
  readonly window: { readonly start: string; readonly end: string };
};

/**
 * The first of `idle`, the disturbers a measure was admitted beside as idle, that `shares` (a `ps -A -o %cpu=,comm=`
 * reading) no longer shows idle under `idleness`, and what it shows (`Turned`): its bundle's share, as its detector
 * reads it, at its idle share or above, no process of its bundle, or a share it cannot read (`shareOf`), each of which
 * fails safe; `undefined` while every one stays idle.
 */
export function turnedBusy(idle: readonly string[], shares: Answer, idleness: Idleness): Turned | undefined {
  for (const disturber of idle) {
    const read = shareOf(shares, disturber, idleness.detector);
    if (read === undefined) {
      return { cause: "gone", disturber };
    }
    if ("unread" in read) {
      return { cause: "share unseen", disturber, why: read.unread };
    }
    if (!idleShare(read.tenths, idleness)) {
      return { cause: "turned busy", disturber, share: read.tenths / 10 };
    }
  }
  return undefined;
}

/** Whether `text` holds a control character: C0, DEL or C1, as `escaped` writes them. */
function controlIn(text: string): boolean {
  return Array.from(text).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
  });
}

/** A line that starts like an idle mark, in any case and spacing: a mode tolerates an app instead (`tolerate`). */
const MARK_LIKE = /^idle\s*:/iu;

/** The processes every reading of the guard starts (`PS_QUERY`): as disturbers, every measure would void itself. */
const GUARD_OWN: readonly string[] = ["env", "ps"];

/**
 * The processes the lock itself runs while a measure waits: its own Node, its waiting peers' and a reservation's
 * keeper's (`KEEPER`, run by the same Node); the programs the launcher runs before a new run's Node starts (`sh`, its
 * interpreter, and the commands it starts), held to the launcher by a test; and the readings each waiting run makes
 * at each poll, by the basename of the program `env` starts for each; as disturbers, a measure would wait on the lock.
 */
const LOCK_OWN: readonly string[] = [
  "node",
  "sh",
  "readlink",
  "dirname",
  "awk",
  ...[MEMORY_QUERY, LOAD_QUERY, DISK_QUERY].map(([, args]) => basename(args[1])),
];

/**
 * Why a name is refused, in the order `wrongWith` tries them, the first that holds said: the one table the README's
 * list (`refusalsList`) and a setting's range (`nameRange`) are written from, so that a refusal cannot go unsaid there;
 * `among` marks a reason that judges a name among the file's others, which a setting of one name never meets.
 */
export const NAME_REFUSALS: readonly { readonly why: string; readonly among: boolean; readonly refuses: (name: string, named: ReadonlySet<string>) => boolean }[] = [
  { why: "a control character", among: false, refuses: (name) => controlIn(name) },
  { why: "blanks around the name", among: false, refuses: (name) => name.trim() !== name },
  { why: "a slash, where a name is a basename", among: false, refuses: (name) => name.includes("/") },
  { why: "a character ps does not print as is, outside printable ASCII", among: false, refuses: (name) => !/^[\x20-\x7e]*$/u.test(name) },
  { why: "a process the guard itself starts at each reading", among: false, refuses: (name) => GUARD_OWN.includes(name) },
  { why: "a process the lock itself runs while a measure waits (its Node and launcher, the waiting runs' readings, a reservation's keeper)", among: false, refuses: (name) => LOCK_OWN.includes(name) },
  // A value runs to the end of its line: `Backup Agent # nightly` would name a process that never runs.
  { why: "a blank then #, which starts no comment after a name", among: false, refuses: (name) => /\s#/u.test(name) },
  { why: "an idle mark, which this file does not read: a mode of the settings tolerates an app (tolerate = <name>)", among: false, refuses: (name) => MARK_LIKE.test(name) },
  { why: "given twice", among: true, refuses: (name, named) => named.has(name) },
];

/**
 * The range of one process name as a setting takes it, written from `NAME_REFUSALS` in its order: every reason that
 * judges a name alone (`among` false), so that the settings' range says each refusal the setting's check applies.
 */
export function nameRange(): string {
  return `a process name as ps prints it, never ${NAME_REFUSALS.filter((refusal) => !refusal.among)
    .map((refusal) => refusal.why)
    .join("; nor ")}`;
}

/** The README's list of the disturbers file's refusals: one line per reason of `NAME_REFUSALS`, in its order, as prose (`markdownProse`). */
export function refusalsList(): string {
  return [...NAME_REFUSALS.map((refusal) => `- ${markdownProse(refusal.why)};`), ""].join("\n");
}

/**
 * What is wrong with the name `name` (never empty: a blank line is left out, an empty setting refused) among `named`,
 * or `undefined` when it is a name: the first reason of `NAME_REFUSALS` that holds. A name is one `ps` in the C locale
 * prints as written (printable ASCII: it writes any other byte escaped, `M-` or `\ooo`, so that such a name could
 * never match), a basename, and none of the guard's or the lock's own processes.
 */
export function wrongWith(name: string, named: ReadonlySet<string>): string | undefined {
  return NAME_REFUSALS.find((refusal) => refusal.refuses(name, named))?.why;
}

/**
 * The disturbers the settings file `file` holds as `text`: one exact process name per line, a line of blanks only or
 * starting with `#` left out; a line `wrongWith` refuses (a reason of `NAME_REFUSALS`) refuses the file, with one line
 * naming the file, the line and its text, escaped and bounded, under the settings' name `tool`.
 */
export function disturbersOf(tool: string, text: string, file: string): { readonly names: readonly string[] } | { readonly error: string } {
  const names = new Set<string>();
  for (const [index, line] of text.split("\n").entries()) {
    if (line.trim() === "" || line.startsWith("#")) {
      continue;
    }
    const why = wrongWith(line, names);
    if (why !== undefined) {
      return { error: `error: ${tool}: the disturbers file '${escaped(file, 300)}', line ${String(index + 1)}: ${why}: '${escaped(line, 80)}'; the command was not run` };
    }
    names.add(line);
  }
  return { names: [...names] };
}

/**
 * The processes of `ps -A -o pid=,ppid=,comm=`'s `output`: each line a pid, blanks, its parent's pid, one space, then
 * its command, whose basename is the process's name; the first line that is not empty and cannot be read so, by its
 * number from 1 and its text, otherwise. A carriage return or a line or paragraph separator stays in the command.
 */
export function processesOf(output: string): { readonly processes: readonly Process[] } | { readonly unreadable: number; readonly text: string } {
  const processes: Process[] = [];
  for (const [index, line] of output.split("\n").entries()) {
    if (line === "") {
      continue;
    }
    // To the end of the line, whatever it holds: `.` alone would stop at a carriage return or a line separator, and
    // with the `s` flag `.*` takes the rest of the line, so the pattern needs no end anchor.
    const read = /^ *(\d+) +(\d+) (.*)/su.exec(line);
    if (read === null) {
      return { unreadable: index + 1, text: line };
    }
    // Stryker disable next-line StringLiteral: every group is required by the pattern, so a match always holds them and the defaults are never taken; equivalent.
    const [, pid = "", ppid = "", comm = ""] = read;
    processes.push({ pid: Number(pid), ppid: Number(ppid), name: comm.slice(comm.lastIndexOf("/") + 1) });
  }
  return { processes };
}

/**
 * What a reading of the processes (`PS_QUERY`'s `result`) saw: its processes, or the one cause it did not see them, each
 * in its own words: why ps gave no status (`failureSaid`: it could not start, did not answer in time, was ended by a
 * signal, printed too much), its exit status, its first line it cannot read (escaped and bounded), or launchd (pid 1)
 * or `lockPid`, the lock's own process, missing from it. Every listing of the whole machine holds those two, so a
 * listing that lacks either did not see the machine (empty, or narrowed by a sandbox or another `ps`); one that holds
 * both is taken as whole: a necessary condition, not a proof, which a narrowing that kept launchd and the lock visible
 * would pass (none seen on macOS, where `/bin/ps` is setuid root, and a sandbox that hides other processes hides the lock,
 * the parent of the `env` that starts `ps`).
 */
export function seen(result: Answer, lockPid: number): { readonly processes: readonly Process[] } | { readonly unseen: string } {
  if ("failed" in result) {
    return { unseen: failureSaid("ps", result) };
  }
  if (result.status !== 0) {
    return { unseen: `ps exited ${String(result.status)}` };
  }
  const read = processesOf(result.stdout);
  if ("unreadable" in read) {
    return { unseen: `ps line ${String(read.unreadable)} unreadable: '${escaped(read.text, 80)}'` };
  }
  if (!read.processes.some((one) => one.pid === 1)) {
    return { unseen: "ps listed no launchd (pid 1)" };
  }
  return read.processes.some((one) => one.pid === lockPid) ? read : { unseen: `ps listed not this lock (pid ${String(lockPid)})` };
}

/**
 * The name a reading `observed` (`seen`) gives the lock's own process `lockPid`, when it is among the `disturbers`:
 * every run of the lock carries that process, so a measure waiting on it would wait on itself for ever; `undefined`
 * when the processes were not seen or the name is no disturber. The name is the reading's own, so that it is exact
 * whatever the lock's Node is called (a versioned or renamed binary), where a fixed table (`LOCK_OWN`) is not.
 */
export function ownDisturber(observed: ReturnType<typeof seen>, lockPid: number, disturbers: readonly string[]): string | undefined {
  if ("unseen" in observed) {
    return undefined;
  }
  return running(observed.processes, disturbers).find((one) => one.pid === lockPid)?.name;
}

/**
 * Whether `pid` is `root` or descends from it in `processes`, one reading: its parents followed up the reading until
 * `root`; a cycle, a parent the reading does not list, or no root (`undefined`, before the command starts) ends the
 * walk outside the tree.
 */
export function inTree(processes: readonly Process[], pid: number, root: number | undefined): boolean {
  const parents = new Map(processes.map((one) => [one.pid, one.ppid]));
  const walked = new Set<number>();
  for (let at: number | undefined = pid; at !== undefined && !walked.has(at); at = parents.get(at)) {
    if (at === root) {
      return true;
    }
    walked.add(at);
  }
  return false;
}

/** The processes among `processes` whose name is one of `disturbers`, exactly. */
export function running(processes: readonly Process[], disturbers: readonly string[]): readonly Process[] {
  return processes.filter((one) => disturbers.includes(one.name));
}

/**
 * The first disturber `processes` (one reading, `seen`) shows running outside the tree of `child`, the measured
 * command, under a pid and a name that `known`, the disturbers seen at the start, does not hold together; `undefined`
 * when none started. A pid alone is not compared: another disturber that takes the pid of one seen at the start is
 * named. The same disturber started again under the same pid is not told apart. The tree is read from this one
 * reading alone (`inTree`).
 */
export function firstStarted(known: readonly Pick<Process, "pid" | "name">[], processes: readonly Process[], disturbers: readonly string[], child: number | undefined): string | undefined {
  return running(processes, disturbers).find((one) => !inTree(processes, one.pid, child) && !known.some((at) => at.pid === one.pid && at.name === one.name))?.name;
}

/** What `sighting` saw, as the lines say it. */
function sightingSaid(sighting: Sighting): string {
  switch (sighting.cause) {
    case "started":
      return `${escaped(sighting.disturber, 80)} started between ${sighting.clean} and ${sighting.seen}`;
    case "turned busy":
      return `${escaped(sighting.disturber, 80)} turned busy between ${sighting.clean} and ${sighting.seen} (${String(sighting.share)}% of one core)`;
    case "gone":
      return `${escaped(sighting.disturber, 80)} no longer runs between ${sighting.clean} and ${sighting.seen} (no process of its bundle listed)`;
    case "share unseen":
      return `the share of ${escaped(sighting.disturber, 80)} could not be read between ${sighting.clean} and ${sighting.seen} (${sighting.why})`;
    case "unseen":
      return `the processes could not be seen at ${sighting.seen} (${sighting.why})`;
  }
}

/** The line a run writes under the settings' name `tool` when a reading voids its measure, at once: the run goes on to its command's end. */
export function disturbedLine(tool: string, sighting: Sighting): string {
  return `${tool}: measure disturbed: ${sightingSaid(sighting)}; it runs to its end, then exits ${String(INVALIDATED_EXIT)}\n`;
}

/**
 * The line a run writes under the settings' name `tool` when its measure is invalidated, `code` its command's own exit
 * code, `rerun` the command line that runs the measure again (`commandShown`), given as its hint.
 */
export function invalidatedLine(tool: string, invalidated: Invalidated, code: number, rerun: string): string {
  return `${tool}: measure invalidated: ${sightingSaid(invalidated)} during ${invalidated.window.start}..${invalidated.window.end}; its command exited ${String(code)}: rerun it (see: ${rerun})\n`;
}
