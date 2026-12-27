/**
 * The lock's run: one process per command, which waits until the machine has room for the command's class, takes its
 * place, starts the command, keeps the place while it runs and gives it back when it ends. A place is a directory
 * made atomically (`places.ts`), the machine's readings come from its own tools (`readings.ts`), and:
 * - a queue: waiting runs take their turn by priority and ageing (`admission.ts`'s `ordered`), heavy runs for the lock
 *   and light runs, by arrival alone, for the slots, instead of whoever polls first; a ticket whose waiter is gone is
 *   removed by the next run that reads the queue;
 * - the child's identity in its place (`child`), so that a place whose supervisor crashed stays held while its child
 *   lives (the orphan rule), said in the log;
 * - the log: each start (with the most runs queued ahead of it and the last count), end, and orphan, and each wait
 *   once per change of its kind (`WaitKind`) or of the machine's bound it is outside of (`outside`, whatever kind
 *   won), with that poll's readings and bounds, one JSON line each, with its host;
 * - a campaign's reservation, `--reserve <pid> --for <duration>` (`reservation.ts`), which holds every run but the
 *   campaign's own while its process lives, until its end;
 * - the measure guard (`disturbers.ts`): a measure waits while a disturber runs (a process the disturbers file names
 *   exactly, the `DISTURBERS_FILE` variable's, else the settings', plus the calm process when the `CALM_PROCESS`
 *   variable or the settings name one), and one that starts during its run invalidates it, as does one admitted idle
 *   that turns busy, no longer runs or has a share that cannot be read, or a reading that cannot see the processes,
 *   each reading bounded by the settings' read timeout: exit `INVALIDATED_EXIT`, said in a line at the sighting and
 *   one at the end and in the log, the disturber left alone;
 * - a measure admitted beside a disturber the active mode tolerates while it is idle (`idle-app.ts`, `mode.ts`), where
 *   it waits for every disturber the mode does not tolerate, and for the calm process, to close; the mode is read at
 *   each poll, and a measure keeps the one it was admitted under while it runs;
 * - the mode command, `--mode set <name>`, `--mode show` and `--mode clear` (`mode.ts`);
 * - the GPU slot (`--gpu`, the lock's path with `.gpu` added): one GPU run at a time machine-wide, held beside the
 *   run's class's place; a GPU run that finds it held gives its own place back and waits holding nothing, and a GPU
 *   ticket holds no run back while the GPU is held; its command is told by the `GPU` variable;
 * - the policy's data files the settings name, each read at every poll (`policy-files.ts`): the priorities waiting runs
 *   are ranked by (`priorities_file`, and the urgent tier of light runs, `urgent_floor`); the heartbeat of the floors'
 *   writer (`heartbeat_file`), which, stale under `stale_floor = closed`, holds every start, its memory floor read as
 *   100%; and the prefixes heavy runs may start under (`hold_heavy_file`), a heavy run outside them held
 *   out of the queue.
 *
 * What a machine's policy adds to this mechanism comes through the hooks (`Hooks`), which an embedder gives `run`: a
 * sweep at each poll, a command of its own, a turn claimed ahead of the queue, and the priorities a waiting run is
 * ranked by. They are an extension point outside the package's versioning while it is before 1.0. Given none
 * (`INERT_HOOKS`), as the package's entry runs it, the run is inert in each: nothing swept, no option added, no turn
 * claimed nor dropped, every run of equal priority, no sticky directory shared; and this module reads no module of a
 * policy.
 *
 * Every variable the run reads is named by the settings' prefix and its name in `settings.ts`'s `VARIABLES` (`POLL`,
 * `CLASS`, …), and every threshold and path comes from the settings file (`settings.ts`), which the entry names.
 *
 * This process supervises its command: it starts it, keeps its place while it runs whatever signal it receives (the
 * machine is still loaded by the command), and releases it when it ends.
 */

import { escaped, wordsOf } from "../escaped.ts";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ordered, type Policy, type RunClass, type Ticket } from "./admission.ts";
import { livesBy, type Child, type Reading } from "./child.ts";
import { absent, fileText, lockParentProblem, readOptional, made, ownDirectoryProblem, places, remove, type Places } from "./places.ts";
import { heartbeat, holdReader, isUnder, prioritiesReader } from "./policy-files.ts";
import { reserve, reserveForm, type ReserveIo } from "./reservation.ts";
import { type Ceiling, ceilingGiven, ceilingReader, ceilingWell, DISK_QUERY, diskFloorReader, diskShown, floorReader, freeDiskKiB, freeMemory, GIVEN_SHOWN, heavySlotsReader, lightSlotsReader, load, LOAD_QUERY, type MachineBounds, NO_CEILING, MEMORY_QUERY, outside, PATH_SHOWN, type Reader, type Setting } from "./readings.ts";
import { defaults, KEYS, loadSettings, millisecondsOf, namesOf, POLL_LEAST_MS, POLL_MOST_S, pollSeconds, variable as prefixed, type Settings, type Variable } from "./settings.ts";
import { coresOf, type Declaration, declarationOf, machineSize, memoryOf, MOST_CORES, MOST_MEMORY_MIB, secondHeavyRefusal, SIZE_QUERY, slotsStale } from "./fit.ts";
import { directoryState, type Edit, type Snapshot, type State } from "./state.ts";
import { idleShare, MACOS_BUNDLE, percentOf, shareOf, type Idleness } from "./idle-app.ts";
import { active, factsOf, modeCommand, readMode } from "./mode.ts";
import { readOf, readValue, type Answer, type Read } from "./query.ts";
import { hundredthsShown } from "./quantities.ts";
import { disturbedLine, disturbersOf, firstStarted, ownDisturber, wrongWith, INVALIDATED_EXIT, invalidatedLine, PS_QUERY, running, seen, SHARES_QUERY, turnedBusy, type Invalidated, type Process, type Sighting } from "./disturbers.ts";
import { wakeOf, type Wake } from "./sleep.ts";
import { commandShown, rerunShown, scriptShown, usageError, wordShown } from "./words.ts";

/**
 * What a command run for a reading gave: its status and output, or why it gave none, outliving `timeoutMs` when one is
 * given among them (`query.ts`).
 */
export type Query = (command: string, args: readonly string[], timeoutMs?: number) => Answer;

/** A started command: its pid when it started, and its exit code once it ends (128 + n for signal n). */
export interface Started {
  /** Its pid; `undefined` when it could not start (then `ended` is 127). */
  readonly pid: number | undefined;
  /** Its exit code. */
  readonly ended: Promise<number>;
}

/** The world a run acts on: the real process in the package's entry, fakes in the tests. Files are real, in the lock's directory. */
export interface RunIo {
  /** The environment. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** This process's pid. */
  readonly pid: number;
  /** The platform the run is on, as Node names it (`darwin` for macOS): the lock runs on macOS only. */
  readonly platform: string;
  /** This machine's name. */
  readonly host: string;
  /** The working directory. */
  readonly cwd: string;
  /** The clock, in ms. */
  readonly now: () => number;
  /** Waits `ms` whatever happens: the store's retries, and the pause before a removal (`racePauseMs`). */
  readonly pause: (ms: number) => Promise<void>;
  /**
   * The pause before a place is removed under the reaper, in ms: 0 for a real run; a test sets it to start a second run
   * inside the window and see that the reaper keeps the place it took meanwhile.
   */
  readonly racePauseMs: number;
  /** Waits `ms`, or less when `wake` wakes first (`sleepOrWake`). */
  readonly sleep: (ms: number, wake: Wake) => Promise<void>;
  /** Runs a command for a reading. */
  readonly query: Query;
  /** Whether a process of this pid lives. */
  readonly alive: (pid: number) => boolean;
  /** A process by its pid: found with its start time, none (or no pid given), or unread when `ps` could not run or answer. */
  readonly identify: (pid: number | undefined, timeoutMs: number) => Reading;
  /** Writes the store's mutex time into its file; the system's write when absent (a test's stands for a disk that fills). */
  readonly write?: (fd: number, text: string) => void;
  /** Starts the command, its output and input this process's; a command it cannot start is said under `tool`, the settings' name. */
  readonly start: (command: string, args: readonly string[], env: Readonly<Record<string, string>>, tool: string) => Started;
  /** Calls `handler` on SIGINT, SIGTERM and SIGHUP, with the exit code each means (128 + n). */
  readonly onSignal: (handler: (code: number) => void) => void;
  /** A fresh unique token. */
  readonly token: () => string;
  /** Writes to standard error. */
  readonly err: (text: string) => void;
  /** Writes to stdout: the usage `--help` prints, and what a hook's command prints, the only output the lock writes there. */
  readonly out: (text: string) => void;
  /** Leaves a reservation's keeper behind, as `ReserveIo`'s `keep` says, given the settings' `read_timeout` for its readings. */
  readonly keep: (keeper: Parameters<ReserveIo["keep"]>[0] & { readonly readTimeoutMs: number }) => void;
  /** This user's id: the owner of every place the lock makes (`places.ts`). */
  readonly uid: number;
  /** This user's home, as the system's user database gives it (never `$HOME`): every `~/` path's; `undefined` when it gives none. */
  readonly home: string | undefined;
}

/**
 * Why a run waits, as the log's `waiting` event names it: a closed set, so that a split of the waits by cause is a
 * group-by. `calm`: a disturber a measure waits on runs; `unseen`: the processes cannot be seen (`seen`); `lights`: a
 * light run goes while a measure waits for the machine; `measure`: a measure waits; `reservation`: a campaign's
 * reservation holds; `changing`: the queue is being
 * changed; `store`: the store cannot be written for want of space (`storeFull`), or was made again once it was gone;
 * `queue`: runs are queued ahead; `gpu`: a GPU run goes; `memory`, `load`, `disk`: the machine is outside that bound,
 * or, for `memory`, a stale heartbeat closes its floor; `held`: within every bound, but the places it may take are
 * held, or a heavy run the hold list does not admit.
 */
export type WaitKind = "calm" | "unseen" | "lights" | "measure" | "reservation" | "changing" | "store" | "queue" | "gpu" | "memory" | "load" | "disk" | "held";

/** Why a heavy run is held by the hold list `file` from the directory `cwd`: under none of its prefixes, or the list refused. */
function holdWhy(file: string, cwd: string, read: { readonly prefixes: readonly string[] } | { readonly said: string }): string | undefined {
  if ("said" in read) {
    return `the hold list ${escaped(file, PATH_SHOWN)} cannot be used, so every heavy run is held`;
  }
  return read.prefixes.some((prefix) => isUnder(cwd, prefix)) ? undefined : `${escaped(cwd, PATH_SHOWN)} is under no prefix of ${escaped(file, PATH_SHOWN)}`;
}

/**
 * The key of the waiting line: the reason it prints, by its kind and its words (a disturber's name, the light slots'
 * count, the store's trouble), the queue's by its kind alone; none for a wait within the machine's bounds or on the
 * places held, which print only the readings. The line is said again exactly when this key changes, so that a reason
 * never stays on stderr once it has changed or gone, while a move between the machine's bounds, whose readings are a
 * dated snapshot and no claim of cause, is not said again, nor a queue's position as it counts down.
 */
export function saidKey(wait: { readonly kind: WaitKind; readonly why: string } | undefined): string {
  return `${wait?.kind ?? ""}/${wait === undefined || wait.kind === "queue" ? "" : wait.why}`;
}

/**
 * A memory of the last key it was given: `true` at each key that differs from the last, kept then; `undefined` is no
 * key, the memory's start, so that a first `undefined` is no change and the next key after one is.
 */
export function onChange(): (key: string | undefined) => boolean {
  let last: string | undefined;
  return (key) => {
    const changed = key !== last;
    last = key;
    return changed;
  };
}

/**
 * Whether `error` says the store cannot be written for want of space, and by which name: a disk full (`ENOSPC`) or a
 * quota reached (`EDQUOT`), `undefined` for any other error. Read by the error's number, the platform's own, since
 * Node names a quota reached `UNKNOWN` where its error table lacks it. The run waits on such a store, since space
 * comes back, where any other fault of its store ends it (exit 2, the command not run).
 */
export function storeFull(error: unknown): "ENOSPC" | "EDQUOT" | undefined {
  const errno: unknown = Reflect.get(Object(error), "errno");
  return errno === -constants.errno.ENOSPC ? "ENOSPC" : errno === -constants.errno.EDQUOT ? "EDQUOT" : undefined;
}

/** What a run that is no measure waits for when the measures' room holds the door: a reservation, or a measure. */
const DOOR_SAID = {
  reservation: { kind: "reservation", why: "a reservation holds" },
  measure: { kind: "measure", why: "a measure waits" },
} as const satisfies Readonly<Record<"reservation" | "measure", { readonly kind: WaitKind; readonly why: string }>>;

/** The disturbers of a run that is no measure: none. */
const NO_DISTURBERS: { readonly names: readonly string[] } = { names: [] };

/** The words of a wait the loop's checks name no reason for: the machine's bound it is outside of, or its places held. */
const WAIT_SAID: Readonly<Record<"memory" | "load" | "disk" | "held", string>> = {
  memory: "free memory under its floor",
  load: "load over its ceiling",
  disk: "free disk under its floor",
  held: "the places it may take are held",
};

/** The words of a wait on a bound whose reading could not be read: a run waits on it as on one outside its bound. */
const WAIT_UNREAD: Readonly<Record<"memory" | "load" | "disk", string>> = {
  memory: "free memory unread",
  load: "load unread",
  disk: "free disk unread",
};

/** The load's command as its causes name it, and what its output must hold, shared by the poll and the start's and end's log. */
const LOAD_NAME = "sysctl";

/** What `sysctl`'s output must hold to give a load (`LOAD_NAME`). */
const LOAD_WHAT = "load";

/** The words of a wait on the bound `bound`: outside it (`WAIT_SAID`), or unread, said with why (`WAIT_UNREAD`). */
export function waitWords(bound: "memory" | "load" | "disk", reading: Read<unknown>): string {
  return reading.kind === "unread" ? `${WAIT_UNREAD[bound]} (${reading.why})` : WAIT_SAID[bound];
}

/** The causes of the readings that could not be read, for the waiting record: `{ unread: { <bound>: <why> } }`, nothing when every one was read. */
export function unreadOf(readings: Readonly<Record<"memory" | "load" | "disk", Read<unknown>>>): { readonly unread?: Readonly<Record<string, string>> } {
  const unread = Object.fromEntries(Object.entries(readings).flatMap(([bound, reading]) => (reading.kind === "unread" ? [[bound, reading.why]] : [])));
  return Object.keys(unread).length === 0 ? {} : { unread };
}

/** Why a reading of the waiting line is `?`: ` (it cannot be read: <why>)`, nothing when it was read. */
export function unreadSaid(reading: Read<unknown>): string {
  return reading.kind === "unread" ? ` (it cannot be read: ${reading.why})` : "";
}

/** What a run lends its sweep (`Hooks.sweep`): its world, its lock, its store and its places, and who it is. */
export interface SweepContext {
  /** The run's world. */
  readonly io: RunIo;
  /** The lock's path. */
  readonly lock: string;
  /** The settings' prefix, under which the sweep reads its own variables, and their lock. */
  readonly settings: Pick<Settings, "prefix" | "lock">;
  /** The store's directory. */
  readonly stateDir: string;
  /** The store. */
  readonly store: State;
  /** The lock's places. */
  readonly at: Places;
  /** This run's process, by its pid and start time. */
  readonly me: Child;
  /** The run's class. */
  readonly runClass: RunClass;
  /** The checkout the run is in (`checkoutOf`). */
  readonly checkout: string;
  /** How long each reading it makes may take, in ms: the run's own bound (the settings' `read_timeout`). */
  readonly readTimeoutMs: number;
  /** Writes one event to the log, best effort. */
  readonly log: (event: Readonly<Record<string, unknown>>) => void;
}

/** A run's sweep: what it does at each poll and when it takes its place. */
export interface Sweeper {
  /** Records, as the run takes its place, what its command builds into, best effort. */
  readonly record: () => void;
  /** Sweeps when the free disk, `kib`, is low, best effort: what it throws is logged, never the run's. */
  readonly ifLow: (kib: number | undefined) => Promise<void>;
}

/** What the turn's hooks are told of the run that claims or reads them. */
export interface Claimant {
  /** This machine's name, for the log. */
  readonly host: string;
  /** This run's pid, for the log. */
  readonly pid: number;
  /** This run's ticket's id. */
  readonly ticket: string;
  /** The checkout the run is in. */
  readonly checkout: string;
  /** The time now, in ms. */
  readonly now: number;
}

/** The turn's hooks (`Hooks.grants`): a heavy run's turn ahead of the queue, claimed by the option the hooks add. */
export interface GrantHooks {
  /** The words of the command that prints the turns' usage, the hint of every refusal of a claim, each quoted as one shell word where it is shown (`commandShown`). */
  readonly help: readonly string[];
  /** Claims the grant `id` within a change of the store, its use written and logged: `undefined` when granted, else why not. */
  readonly claim: (id: string, snapshot: Snapshot, edit: Edit, claimant: Claimant) => string | undefined;
  /** Drops, within a change of the store, what of the grants is stale now, each drop logged as the hooks choose. */
  readonly drop: (snapshot: Snapshot, edit: Edit, claimant: Omit<Claimant, "ticket" | "checkout">) => void;
}

/** A command of the policy's own (`Hooks.keep`), which the run hands its option and what follows. */
export interface KeepHook {
  /**
   * The one form the command takes, said when its option comes among the run's flags, under the entry `script` as it
   * was run: what is wrong, and the words of the command that prints its usage, each quoted as one shell word where it
   * is shown (`commandShown`), as the run's own hints are.
   */
  readonly form: (script: string) => { readonly why: string; readonly help: readonly string[] };
  /** Runs the command, the whole command line after the script, on the store in `stateDir`, under `settings`; its exit code. */
  readonly run: (args: readonly string[], script: string, io: RunIo, place: { readonly stateDir: string; readonly settings: Settings }) => Promise<number>;
}

/** The priorities as they read at one poll: what is said of their file, and the entry each session is charged to. */
export interface Priorities {
  /** Why their file is ignored, said once while it stays so; `undefined` when it is sound or absent. */
  readonly said: string | undefined;
  /** The entry `session` is charged to and its priority, higher first; `undefined` when none: the lowest, 0. */
  readonly charge: (session: string) => { readonly prefix: string; readonly priority: number } | undefined;
}

/**
 * A machine's policy, apart from the lock's mechanism, given by an embedder: an extension point, outside the package's
 * versioning while it is before 1.0. Each optional hook is absent in `INERT_HOOKS`, and the run is then inert in it;
 * the shared directories, always given, are none there. Without
 * `sweep`, no sweep runs and nothing is recorded for one; without `keep` or `grants`, the option each adds is unknown
 * and nothing of the store's turns is dropped; without `priorities`, every run is of the same priority and none is
 * logged as having none.
 */
export interface Hooks {
  /** The disk's sweep, made for each run from what it lends (`SweepContext`). */
  readonly sweep?: (context: SweepContext) => Sweeper;
  /** A command of the policy's own. */
  readonly keep?: KeepHook;
  /** A heavy run's turn ahead of the queue. */
  readonly grants?: GrantHooks;
  /** The priorities, read again at every poll from the store's directory. */
  readonly priorities?: (stateDir: string) => Priorities;
  /**
   * The system's sticky directories, as their real paths, where this policy keeps its lock because other programs
   * share it there (`lockParentProblem`); every such directory it does not list is refused, all of them when it is empty.
   */
  readonly sharedParents: readonly string[];
}

/**
 * The words of the bound in a wait's log key when no bound of the machine decided it. A constant of the module, so that
 * its disable sits outside every block a mutant copies whole.
 */
// Stryker disable next-line StringLiteral: the key only goes to logWait, which compares keys; any constant in place of the empty part keeps the keys of a wait found above or of no bound equal or apart alike, and none of them meets a key of a bound's words, which opens with no kind and names a bound; equivalent.
const NO_BOUND_WORDS = "";

/** No policy at all: no sweep, no command of its own, no turn, every run of equal priority, no shared directory. */
export const INERT_HOOKS: Hooks = { sharedParents: [] };

/** The sweep of a run given none: nothing recorded, nothing swept. */
const NO_SWEEP: Sweeper = {
  record: () => undefined,
  // Stryker disable next-line ArrowFunction: the run awaits what ifLow gives, and awaiting undefined is awaiting a settled promise; equivalent.
  ifLow: () => Promise.resolve(),
};

/**
 * A threshold's reading at each poll, given its settings' value: the value its file `file` holds, read by the reader
 * `make` gives for it, else that value; that value alone when no file overrides it. A file that cannot be read
 * (`fileText`) gives that value too, said once under the settings' name `tool` while its cause stays the same, so that
 * a bound is never loosened in silence.
 */
function overridden<T>(tool: string, file: string | undefined, make: (path: string) => Reader<T>): (fallback: T) => Setting<T> {
  // Stryker disable next-line ConditionalExpression,BlockStatement: with no file, a reader of no path reads no text, as of an absent file, and gives the fallback alike; equivalent.
  if (file === undefined) {
    return (fallback) => ({ value: fallback, said: undefined });
  }
  const read = make(file);
  let refused: string | undefined;
  return (fallback) => {
    const text = fileText(file);
    if (text.kind === "refused") {
      const fresh = text.why !== refused;
      refused = text.why;
      return { value: fallback, said: fresh ? `${tool}: ${escaped(file, PATH_SHOWN)} cannot be read (${escaped(text.why, GIVEN_SHOWN)}): the settings' value applies` : undefined };
    }
    refused = undefined;
    return read(text.kind === "text" ? text.text : undefined, fallback);
  };
}

/** The priorities of a run given none: nothing said, every session uncharged, the lowest. */
const EQUAL: Priorities = { said: undefined, charge: () => undefined };

/** The refusal of an option the run's hooks do not take, under the settings' name `tool`: a usage error, the command not run. */
function unknownOption(tool: string, option: string, script: string): string {
  return usageError(tool, `unknown option ${wordShown(option)}`, script);
}

/**
 * The line and the exit code of a command the lock could not start, `error` the cause Node gave, under the settings'
 * name `tool`: 127 when it was not found, 126 otherwise, as a shell gives them; the command and the cause escaped.
 */
export function startRefusal(tool: string, command: string, error: Readonly<{ message: string; code?: unknown }>): { readonly line: string; readonly code: 126 | 127 } {
  return { line: `error: ${tool}: cannot start ${escaped(command, 200)}: ${escaped(error.message, 300)}`, code: error.code === "ENOENT" ? 127 : 126 };
}

/**
 * The usage `--help` prints, run as `script`, the class variable `classVariable`: each form of the command line, those
 * the hooks add among them, then what a run does.
 */
function usageOf(script: string, classVariable: string, hooks: Hooks): string {
  const pad = " ".repeat("usage: ".length);
  return [
    `usage: ${script} [--light | --heavy | --measure] [--gpu] [--] <command> [<argument>...]`,
    ...(hooks.grants === undefined ? [] : [`${pad}${script} --heavy --first <grant> [--gpu] [--] <command> [<argument>...]   (see: ${commandShown(hooks.grants.help)})`]),
    `${pad}${script} --reserve <pid> --for <duration>`,
    `${pad}${script} --mode show | --mode set <mode> | --mode clear`,
    ...(hooks.keep === undefined ? [] : [`${pad}${script} --keep ...   (see: ${script} --keep --help)`]),
    `${pad}${script} --help`,
    `Runs <command> once the machine has room for its class, heavy unless a class flag or ${classVariable} says`,
    "otherwise, and exits with its code. A command that opens with -- comes after a literal --.",
    "Among the flags, --cores <n> and --memory <MiB> declare the cores and the peak memory it needs: a claim written",
    "into its ticket and trusted, which nothing measures or enforces while it runs.",
    "",
  ].join("\n");
}

/**
 * How long a ticket waits before it goes first, in ms: 3 hours. Our choice, because a run of low priority must start
 * within a working day however many runs of higher priority keep arriving, and three hours leaves the priorities
 * their order for every shorter wait.
 */
export const AGEING_MS = 3 * 3_600_000;

/** How long a holder of the store's mutex may block it, in ms. */
export const MUTEX_MS = 10_000;

/**
 * How long a run tries the store for one change it needs (a turn's claim, leaving the queue) before it gives up, in ms:
 * the span a holder may keep the mutex, after which any run breaks it, and a tenth more. Our choice, because a store
 * busy past it is held by something other than a run's change (a foreign directory, a holder that keeps renewing it),
 * which retrying would wait on for ever.
 */
export const BUSY_MS = MUTEX_MS + MUTEX_MS / 10;

/** How long a run waits before it tries again, in ms: to leave the queue while the store is busy, or to read the command it started while `ps` cannot run. */
export const RETRY_MS = 100;

/**
 * How many times a run reads the command it started while `ps` cannot run, `RETRY_MS` apart, before it says it cannot
 * keep the command's place should the run be killed.
 */
export const IDENTIFY_TRIES = 10;

/** What the checks of a `.git` read (`checkoutRoot`): seams for the tests. */
export interface GitFiles {
  /** A path's type, a link followed (as git follows a `.git` link); `undefined` when it is absent (a dangling link too); throws when it cannot be read. */
  readonly stat: (path: string) => "file" | "directory" | "other" | undefined;
  /** The text of a file's first `bytes` bytes at most; `undefined` when it is absent; throws when it cannot be read. */
  readonly head: (path: string, bytes: number) => string | undefined;
}

/** How long a holder's command is shown in a waiting line, in characters: our choice, a long line's worth. */
export const HOLDER_SHOWN = 200;

/**
 * The command the run holding `place` wrote, as a waiting line shows it: escaped and cut to `HOLDER_SHOWN` characters
 * (`escaped`), since another run wrote it (a multi-line `sh -c` included); "nobody" when the place holds none.
 */
function commandOf(place: string): string {
  const command = fileText(join(place, "command"));
  return command.kind === "absent" ? "nobody" : command.kind === "refused" ? `a run whose command cannot be read (${command.why})` : escaped(command.text.trim(), HOLDER_SHOWN);
}

/**
 * `read(path)`, `undefined` when the path is absent.
 * @throws {Error} any other failure of `read`.
 */
function unlessAbsent<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if (absent(error)) {
      return undefined;
    }
    throw error;
  }
}

/** The real files, typed and read (their first bytes), each absent path told apart from one that cannot be read. */
export const realGitFiles: GitFiles = {
  stat: (path) =>
    unlessAbsent(() => {
      const found = statSync(path);
      return found.isFile() ? "file" : found.isDirectory() ? "directory" : "other";
    }),
  head: (path, bytes) =>
    unlessAbsent(() => {
      const file = openSync(path, "r");
      try {
        const buffer = new Uint8Array(bytes);
        return new TextDecoder().decode(buffer.subarray(0, readSync(file, buffer, 0, bytes, 0)));
      } finally {
        closeSync(file);
      }
    }),
};

/**
 * Whether `dir` is a checkout's root: its `.git`, read through `files` (the real ones by default), passes the checks git
 * makes of one, with no call to git: a directory that passes them (`repository`), a link followed as git
 * follows one, or a regular file starting `gitdir: ` (a linked worktree's or a submodule's) whose rest, its trailing
 * line ends dropped, names a directory that passes them, a relative one from the `.git` file's directory. Any other
 * `.git` is none, and `checkoutOf` walks on upward past it: a directory that fails them (a half clone without `HEAD`,
 * which git calls no repository), a file of other text or whose `gitdir: `
 * names no repository, a dangling link, a pipe (never read). Two differences from git, held by the test that runs git on
 * every shape ("agrees with git"): on a `.git` file it cannot use, git stops with an error, where this walks on upward;
 * and on a `.git` that is a pipe, git 2.39.2 passes over it as this does, while git 2.56.1 stops with an error (observed
 * on the CI's macOS runner on 2026-12-25, its cause hypothesised, a change of git's discovery in 2026, not confirmed).
 * A `.git` that exists but cannot be read, or one of whose parts cannot be read, is taken for the root, so that the
 * walk stops at the nearest `.git` there is, readable or not (git stops on a `.git` file it cannot open but passes over a `.git`
 * directory it cannot read, so a run there is charged to the checkout it may be, never to one around it). Not modelled: a `HEAD` that is a link (git reads the link's text, this follows it),
 * `objects` or `refs` a searchable file, and the variables and settings that move or refuse a repository (`GIT_DIR`,
 * `GIT_CEILING_DIRECTORIES`, `safe.directory`). The lock's one test of a checkout: a run's (`checkoutOf`) for its
 * ticket and a keep's owner, the sweep's checkouts, a grant's checkout, and the priorities
 * table's checkouts.
 */
export function checkoutRoot(dir: string, files: GitFiles = realGitFiles): boolean {
  try {
    const git = join(dir, ".git");
    const kind = files.stat(git);
    if (kind === "directory") {
      return repository(files, git);
    }
    if (kind !== "file" || files.head(git, "gitdir: ".length) !== "gitdir: ") {
      return false;
    }
    const target = pathIn(files, git)?.slice("gitdir: ".length) ?? "";
    return target !== "" && repository(files, resolve(dir, target));
  } catch {
    // A `.git`, or a part of it, that cannot be read: the root it may be, the walk stopped at it.
    return true;
  }
}

/**
 * The most of a `.git` file or a `commondir` that is read: more than any path the system takes (`PATH_MAX`, 1024 bytes
 * on macOS), so that a longer file names a path that cannot be read (never a whole file of any length).
 */
const PATH_BYTES = 4096;

/** The text of a git file at `path` naming a path, its first `PATH_BYTES` bytes, its trailing line ends dropped as git drops them; `undefined` when it is absent. */
function pathIn(files: GitFiles, path: string): string | undefined {
  return files.head(path, PATH_BYTES)?.replace(/[\r\n]+$/u, "");
}

/**
 * Whether `dir` passes the checks git makes of a repository's directory (`is_git_directory`): its `HEAD` a regular file
 * (a link followed) that starts `ref:`, blanks, then `refs/`, or with an object id of 40 hexadecimal digits (git's
 * `validate_headref`, which reads its first 255 bytes), and `objects` and `refs` directories in its common directory:
 * the one its `commondir` file names (a linked worktree's, its trailing line ends dropped, relative to `dir`), else
 * `dir` itself. Throws when a part cannot be read.
 */
function repository(files: GitFiles, dir: string): boolean {
  const head = join(dir, "HEAD");
  // A HEAD that starts with either form: found at 0; one gone since its type was read found nowhere (`undefined`).
  if (files.stat(head) !== "file" || files.head(head, 255)?.search(/ref:[ \t\n\r]*refs\/|[0-9a-fA-F]{40}/u) !== 0) {
    return false;
  }
  const common = pathIn(files, join(dir, "commondir"));
  const base = common === undefined ? dir : resolve(dir, common);
  return files.stat(join(base, "objects")) === "directory" && files.stat(join(base, "refs")) === "directory";
}

/** The checkout `cwd` is in: the nearest directory that is a checkout's root, its `.git` passing git's checks (`checkoutRoot` for the real files), else `cwd`. */
export function checkoutOf(cwd: string, holdsGit: (dir: string) => boolean): string {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (holdsGit(dir)) {
      return dir;
    }
    if (dirname(dir) === dir) {
      return cwd;
    }
  }
}

/** What a run is charged to: the settings' `SESSION` variable when set, else its checkout. */
export function sessionOf(env: Readonly<Record<string, string | undefined>>, checkout: string, settings: Pick<Settings, "prefix">): string {
  const named = env[prefixed(settings, "SESSION")];
  return named === undefined || named === "" ? checkout : named;
}

/**
 * A ticket id: the host made a file name (64 characters at most), the pid and 12 characters of a token,
 * so always one the store accepts (`validId`: those characters, at most 64 + 1 + 16 + 1 + 12 of them).
 */
export function ticketId(host: string, pid: number, token: string): string {
  return `${host.replace(/[^A-Za-z0-9.-]/gu, "_").slice(0, 64)}-${String(pid)}-${token.replace(/[^A-Za-z0-9]/gu, "").slice(0, 12)}`;
}

/** The class flags. */
const CLASS_FLAGS = ["--light", "--heavy", "--measure"] as const;

/** The range of a declaration of cores, as its refusal says it. */
const CORES_RANGE = `a whole number of cores from 1 to ${String(MOST_CORES)}, without a leading zero`;

/** The range of a declaration of peak memory, as its refusal says it. */
const MEMORY_RANGE = `a whole number of MiB from 0 to ${String(MOST_MEMORY_MIB)}, without a leading zero`;

/**
 * The parsed command line: the class, the grant asked for (the grants hook's option and its id, right after `--heavy`,
 * with the hooks that claim it), whether the run takes the GPU slot (`--gpu`, before or after the class) and the
 * command, or the usage error. One class flag and one `--gpu` at most, each refused twice with one line;
 * the hooks' own options are unknown options unless `hooks` take them (only their command and their grants are read).
 * Each error is said under the settings' name `tool`.
 */
export function parse(
  tool: string,
  entry: string,
  args: readonly string[],
  variable: string | undefined,
  hooks: Pick<Hooks, "keep" | "grants"> = INERT_HOOKS,
): { readonly runClass: RunClass; readonly first?: { readonly id: string; readonly grants: GrantHooks }; readonly gpu?: true; readonly declared?: Declaration; readonly name: string; readonly args: readonly string[] } | { readonly error: string } {
  // The hints name the entry as one shell word, escaped; the keep hook quotes its own.
  const script = scriptShown(entry);
  let flag: (typeof CLASS_FLAGS)[number] | undefined;
  let gpu = false;
  let cores: number | undefined;
  let memoryMiB: number | undefined;
  let first: string | undefined;
  /** The hooks that claim a grant, once their option is given. */
  let grants: GrantHooks | undefined;
  // The word before the grant's option: `undefined` when it opens the line.
  let beforeFirst: string | undefined;
  let at = 0;
  for (;;) {
    const word = args[at];
    const classFlag = CLASS_FLAGS.find((option) => option === word);
    if (classFlag !== undefined) {
      if (flag !== undefined) {
        return { error: usageError(tool, `two classes given (${flag} and ${classFlag}); give one`, script) };
      }
      flag = classFlag;
      at += 1;
    } else if (word === "--gpu") {
      if (gpu) {
        return { error: usageError(tool, "--gpu given twice; give it once", script) };
      }
      gpu = true;
      at += 1;
    } else if (word === "--cores" || word === "--memory") {
      const isCores = word === "--cores";
      if ((isCores ? cores : memoryMiB) !== undefined) {
        return { error: usageError(tool, `${word} given twice; give it once`, script) };
      }
      const value = args[at + 1];
      if (value === undefined) {
        return { error: usageError(tool, `${word} needs a number of ${isCores ? "cores" : "MiB"}`, script) };
      }
      const amount = isCores ? coresOf(value) : memoryOf(value);
      if (amount === undefined) {
        return { error: usageError(tool, `${word} takes ${isCores ? CORES_RANGE : MEMORY_RANGE} (given: '${wordShown(value)}')`, script) };
      }
      if (isCores) {
        cores = amount;
      } else {
        memoryMiB = amount;
      }
      at += 2;
    } else if (word === "--keep") {
      // A change of the keep file is the whole command line, alone, as a reservation is.
      const form = hooks.keep?.form(entry);
      return { error: form === undefined ? unknownOption(tool, word, script) : `error: ${tool}: ${form.why} (see: ${commandShown(form.help)})` };
    } else if (word === "--reserve") {
      // A reservation is the whole command line, alone: among the flags, its form is refused at once,
      // before the class is judged; never run as a command.
      return { error: reserveForm(tool, script) };
    } else if (word === "--first") {
      if (hooks.grants === undefined) {
        return { error: unknownOption(tool, word, script) };
      }
      if (grants !== undefined) {
        return { error: `error: ${tool}: --first given twice; give it once (see: ${commandShown(grants.help)})` };
      }
      grants = hooks.grants;
      beforeFirst = args[at - 1];
      first = args[at + 1];
      at += 2;
    } else if (word === "--") {
      // The end of the flags: what follows is the command, whatever it opens with.
      at += 1;
      break;
    } else if (word === "--help") {
      // Among other words: the usage takes none.
      return { error: usageError(tool, `--help takes no other word`, script) };
    } else if (word?.startsWith("-") === true) {
      // A single dash too (`-h`): never taken for the command, which `--` lets open with one.
      return { error: unknownOption(tool, word, script) };
    } else {
      break;
    }
  }
  const given = flag === undefined ? (variable ?? "heavy") : flag.slice(2);
  const [name, ...rest] = args.slice(at);
  const runClass = (["light", "heavy", "measure"] as const).find((known) => known === given);
  if (runClass === undefined) {
    return { error: usageError(tool, `unknown class '${wordShown(given)}' (light, heavy or measure)`, script) };
  }
  if (grants !== undefined && (first === undefined || first === "")) {
    return { error: `error: ${tool}: --first needs a grant's id (see: ${commandShown(grants.help)})` };
  }
  // A grant is deliberate, and so is its class: its option comes right after `--heavy`, never after
  // another flag or with the class left to the `CLASS` variable or the default.
  if (grants !== undefined && beforeFirst !== "--heavy") {
    const where = beforeFirst === undefined ? (flag === undefined ? "with no class flag" : "before the class") : `after ${beforeFirst}`;
    return { error: `error: ${tool}: --first goes right after --heavy, here ${where} (see: ${commandShown(grants.help)})` };
  }
  if (name === undefined) {
    return { error: usageError(tool, `no command given`, script) };
  }
  // Never started, so refused before any wait: no program has an empty name.
  if (name === "") {
    return { error: usageError(tool, `the command is empty`, script) };
  }
  // `first` is a grant's id here: one missing or empty was refused above; `String` only types it.
  const declared = { ...(cores === undefined ? {} : { cores }), ...(memoryMiB === undefined ? {} : { memoryMiB }) };
  return { runClass, ...(grants === undefined ? {} : { first: { id: String(first), grants } }), ...(gpu ? { gpu } : {}), ...(cores === undefined && memoryMiB === undefined ? {} : { declared }), name, args: rest };
}

/** A variable of the run's environment as a shell's `${VAR:-default}` reads it: empty is unset, so that `VAR= cmd` unsets it. */
function setting(env: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  const value = env[name];
  return value === "" ? undefined : value;
}

/**
 * The usage error of a run's environment, or `undefined`: a poll (`POLL`, after the settings' prefix) that is no number
 * of seconds, which would otherwise poll with no pause at all; a lock (`LOCK`) that is no absolute path ending in a
 * name, which would give each directory a lock of its own; a store (`STATE_DIR`) set beside the settings' own lock, which
 * would let two locks share one queue, or one lock keep two (each lock keeps one store: the settings', or one beside a
 * lock the variable names elsewhere).
 */
export function settingUsage(env: Readonly<Record<string, string | undefined>>, settings: Pick<Settings, "prefix" | "name" | "lock">, script: string): string | undefined {
  const poll = setting(env, prefixed(settings, "POLL"));
  if (poll !== undefined && !pollSeconds(poll)) {
    return usageError(settings.name, `${prefixed(settings, "POLL")} must be a number of seconds from ${String(POLL_LEAST_MS / 1000)} to ${String(POLL_MOST_S)}, as 5 or 0.1 (given: '${escaped(poll, 40)}')`, script);
  }
  // A ceiling the variable gives that is no number is refused, never passed over for the settings' looser one.
  const ceiling = setting(env, prefixed(settings, "LOAD_CEILING"));
  if (ceiling !== undefined && !ceilingWell(ceiling)) {
    return usageError(settings.name, `${prefixed(settings, "LOAD_CEILING")} must be a load: digits, then at most one point and two digits, as 8 or 7.5, or ${NO_CEILING} for no load bound (given: '${escaped(ceiling, 40)}')`, script);
  }
  // Written as its own resolved form, so that one lock never goes under two names (`/tmp//l`, `/tmp/./l`), each with
  // its own store and queue.
  const lock = setting(env, prefixed(settings, "LOCK"));
  // `resolve` makes any relative or dotted path differ from itself, and "/" (no name) ends in a slash.
  if (lock !== undefined && (lock.endsWith("/") || resolve(lock) !== lock)) {
    return usageError(settings.name, `${prefixed(settings, "LOCK")} must be an absolute path to the lock, written without . or .. or a doubled /, its last part a name (given: '${escaped(lock, 40)}')`, script);
  }
  if (setting(env, prefixed(settings, "STATE_DIR")) !== undefined && (lock === undefined || lock === settings.lock)) {
    return usageError(settings.name, `${prefixed(settings, "STATE_DIR")} is read only beside a lock ${prefixed(settings, "LOCK")} names in place of the settings' (${settings.lock}), so that each lock keeps one store`, script);
  }
  // A declaration a hook gives that is no number is refused, as the flag's is, never read as none.
  const cores = setting(env, prefixed(settings, "CORES"));
  if (cores !== undefined && coresOf(cores) === undefined) {
    return usageError(settings.name, `${prefixed(settings, "CORES")} must be ${CORES_RANGE} (given: '${escaped(cores, 40)}')`, script);
  }
  const memory = setting(env, prefixed(settings, "MEMORY"));
  if (memory !== undefined && memoryOf(memory) === undefined) {
    return usageError(settings.name, `${prefixed(settings, "MEMORY")} must be ${MEMORY_RANGE} (given: '${escaped(memory, 40)}')`, script);
  }
  return undefined;
}

/**
 * The settings a run reads: the settings file's (`settings.ts`), each overridden by its variable of the environment,
 * named with the file's prefix, an empty variable read as unset. A lock the environment sets is a plain override of
 * the settings' lock: its store is beside it, and the settings' disturbers file still guards its measures.
 */
export function settingsOf(
  env: Readonly<Record<string, string | undefined>>,
  settings: Settings,
): {
  readonly lock: string;
  readonly pollMs: number;
  readonly calm: { readonly name: string; readonly from: string } | undefined;
  readonly disturbersFile: string | undefined;
  readonly disturbersRequired: boolean;
  readonly ceilingFile: string | undefined;
  readonly floorFile: string | undefined;
  readonly diskFile: string | undefined;
  readonly slotsFile: string | undefined;
  /** The heavy slots' file, if any. */
  readonly heavyFile: string | undefined;
  readonly stateDir: string;
  readonly sharedPollMs: number;
  readonly readTimeoutMs: number;
} {
  const read = (name: Variable): string | undefined => setting(env, prefixed(settings, name));
  const lock = read("LOCK") ?? settings.lock;
  // The variable's poll, its form checked by `settingUsage`, parsed here once.
  const poll = read("POLL");
  const calmGiven = read("CALM_PROCESS");
  const calmSet = settings.calmProcess;
  const disturbersFile = read("DISTURBERS_FILE") ?? settings.disturbersFile;
  return {
    lock,
    pollMs: poll === undefined ? settings.pollMs : millisecondsOf(poll),
    // The calm process, one more disturber, said by where it was given.
    calm: calmGiven === undefined ? (calmSet === undefined ? undefined : { name: calmSet, from: "calm_process" }) : { name: calmGiven, from: prefixed(settings, "CALM_PROCESS") },
    disturbersFile,
    // The settings' own file must exist: one that went missing would otherwise watch nothing, and say nothing.
    disturbersRequired: disturbersFile !== undefined && read("DISTURBERS_FILE") === undefined,
    ceilingFile: read("LOAD_CEILING_FILE") ?? settings.loadCeilingFile,
    floorFile: read("MEMORY_FLOOR_FILE") ?? settings.memoryFloorFile,
    diskFile: read("DISK_FLOOR_FILE") ?? settings.diskFloorFile,
    slotsFile: read("LIGHT_SLOTS_FILE") ?? settings.lightSlotsFile,
    heavyFile: read("HEAVY_SLOTS_FILE") ?? settings.heavySlotsFile,
    // One store per lock: the settings' beside the settings' lock, else beside the lock the variable names, unless set (`settingUsage`).
    stateDir: read("STATE_DIR") ?? (lock === settings.lock ? (settings.stateDir ?? `${lock}.state`) : `${lock}.state`),
    sharedPollMs: settings.sharedPollMs,
    readTimeoutMs: settings.readTimeoutMs,
  };
}

/**
 * The disturbers the file `file` names, none when it is absent unless it is `required`; the one line refusing it
 * unreadable, malformed, or required and absent, said under the settings' name `tool`.
 */
function fileDisturbers(tool: string, file: string, required: boolean): ReturnType<typeof disturbersOf> {
  let text: string | undefined;
  try {
    text = unlessAbsent(() => new TextDecoder().decode(readFileSync(file)));
  } catch (error) {
    return { error: `error: ${tool}: the disturbers file '${escaped(file, 300)}' cannot be read: ${escaped(String(error), 200)}; the command was not run` };
  }
  if (text === undefined && required) {
    return { error: `error: ${tool}: the lock's disturbers file '${escaped(file, 300)}' is missing: the guard would watch nothing; the command was not run` };
  }
  return disturbersOf(tool, text ?? "", file);
}

/**
 * The disturbers of a measure: those the file `file` names (none when it is absent, unless it is `required`, the lock's
 * own default, or none is given), then `calm` when given; the one line
 * refusing a file that cannot be read or is malformed (`disturbersOf`), or a calm process that is no name the file
 * would take (`wrongWith`), said under the settings' name `tool`.
 */
export function disturbersIn(tool: string, file: string | undefined, calm: { readonly name: string; readonly from: string } | undefined, required: boolean): { readonly names: readonly string[] } | { readonly error: string } {
  const read = file === undefined ? { names: [] } : fileDisturbers(tool, file, required);
  if ("error" in read || calm === undefined) {
    return read;
  }
  // Checked as a line of the file is: a path or a padded name, which `pgrep -x` would take, would never match here.
  const why = wrongWith(calm.name, new Set(read.names));
  return why === undefined ? { names: [...read.names, calm.name] } : { error: `error: ${tool}: ${calm.from}: ${why}: '${escaped(calm.name, 80)}'; the command was not run` };
}

/** A promise a signal settles, to wake a waiting run from its sleep, and how to settle it. */
function alarm(): { readonly wake: Wake; readonly ring: () => void } {
  const rings: (() => void)[] = [];
  const promise = new Promise<undefined>((done) => {
    rings.push(() => {
      done(undefined);
    });
  });
  return {
    wake: wakeOf(promise),
    ring: () => {
      for (const ring of rings) {
        ring();
      }
    },
  };
}

/**
 * Runs `args` (the script's name, then its arguments), with the policy `hooks` give, under the settings
 * file `settingsFile` names, the entry's (`loadSettings`: the variable `SETTINGS_VARIABLE` first); its exit code.
 * @throws {Error} when this process's own start time cannot be read, and what the file system throws setting up or
 * leaving the store and the places (an entry turns either into one line and exit 2, or 1 once the command ran).
 */
export async function run(args: readonly string[], io: RunIo, hooks: Hooks = INERT_HOOKS, settingsFile?: string): Promise<number> {
  const [entry = KEYS.name.fallback, ...rest] = args;
  // Every hint names the entry as one shell word, escaped (`scriptShown`); the keep hook takes it as it was run.
  const script = scriptShown(entry);
  /**
   * Refuses the run with `line` under the settings `under`, exit 2; `--help` alone still prints the usage, so that the
   * hint every refusal gives answers whatever is refused.
   */
  const refused = (line: string, under: Settings): number => {
    io.err(`${line}\n`);
    if (rest.length === 1 && rest[0] === "--help") {
      io.out(usageOf(script, prefixed(under, "CLASS"), hooks));
    }
    return 2;
  };
  const settingsRead = loadSettings(io.env, io.home, settingsFile);
  if ("error" in settingsRead) {
    return refused(settingsRead.error, defaults(io.home));
  }
  const { settings } = settingsRead;
  if (io.platform !== "darwin") {
    return refused(`error: ${settings.name} runs on macOS only (this is ${escaped(io.platform, 40)})`, settings);
  }
  /** A variable of the run's environment by its name after the settings' prefix, empty read as unset. */
  const given = (suffix: Variable): string | undefined => setting(io.env, prefixed(settings, suffix));
  const usage = settingUsage(io.env, settings, script);
  if (usage !== undefined) {
    return refused(usage, settings);
  }
  if (rest[0] === "--reserve") {
    const reserving = settingsOf(io.env, settings);
    const reservingProblem = lockParentProblem(reserving.lock, io.uid, hooks.sharedParents);
    if (reservingProblem !== undefined) {
      io.err(`${usageError(settings.name, `the lock ${escaped(reserving.lock, 300)} cannot be kept there: ${reservingProblem}; no reservation made`, script)}\n`);
      return 2;
    }
    return reserve(settings.name, script, rest, reserving.lock, io.pid, reserving.pollMs, { now: io.now, identify: (pid) => io.identify(pid, reserving.readTimeoutMs), keep: (keeper) => { io.keep({ ...keeper, readTimeoutMs: reserving.readTimeoutMs }); }, err: io.err, uid: io.uid });
  }
  if (rest[0] === "--mode") {
    return modeCommand(rest.slice(1), script, io, settingsOf(io.env, settings), settings);
  }
  if (rest[0] === "--help") {
    if (rest.length > 1) {
      io.err(`${usageError(settings.name, `--help takes no other word`, script)}\n`);
      return 2;
    }
    io.out(usageOf(script, prefixed(settings, "CLASS"), hooks));
    return 0;
  }
  if (rest[0] === "--keep" && hooks.keep !== undefined) {
    return hooks.keep.run(rest, entry, io, { stateDir: settingsOf(io.env, settings).stateDir, settings });
  }
  const parsed = parse(settings.name, entry, rest, given("CLASS"), hooks);
  if ("error" in parsed) {
    io.err(`${parsed.error}\n`);
    return 2;
  }
  // `granted` holds `first` when the command line gave one, and nothing otherwise, as the ticket takes it.
  const { runClass, name, args: commandArgs, gpu = false, first, declared } = parsed;
  // What it declares: the flag's, else the variable's (its form checked by `settingUsage`, so read as the number it
  // writes), each only when given, so that a need left undeclared is told apart from one declared as zero.
  const coresGiven = declared?.cores ?? given("CORES");
  const memoryGiven = declared?.memoryMiB ?? given("MEMORY");
  const declaredNow: Declaration = { ...(coresGiven === undefined ? {} : { cores: Number(coresGiven) }), ...(memoryGiven === undefined ? {} : { memoryMiB: Number(memoryGiven) }) };
  // The ticket's, in the queue's shared format, which requires both: today's one core and no memory where none is given.
  const needs = { cores: declaredNow.cores ?? 1, memoryMiB: declaredNow.memoryMiB ?? 0 };
  const command = [name, ...commandArgs];
  const { lock, pollMs, calm, disturbersFile, disturbersRequired, ceilingFile, floorFile, diskFile, slotsFile, heavyFile, stateDir, sharedPollMs, readTimeoutMs } = settingsOf(io.env, settings);
  // The settings refuse their own heavy slots file without a most age; one the variable names is held to the same.
  if (heavyFile !== undefined && settings.heavySlotsMaxAgeMs === undefined) {
    io.err(`${usageError(settings.name, `${prefixed(settings, "HEAVY_SLOTS_FILE")} is read only beside heavy_slots_max_age in the settings, so that a file its writer stopped writing goes stale`, script)}\n`);
    return 2;
  }
  /**
   * How a tolerated app is judged idle: the one detector, under the active mode's share, read at each admission poll
   * only, so that a measure's guard keeps the mode it was admitted under.
   */
  let idleness: Idleness;
  /** The disturbers the active mode tolerates beside a measure while each is idle, read at each poll; never the calm process. */
  let tolerated: readonly string[];
  /** Why the mode file left the base at the last poll, said once while it stays so. */
  let saidMode: string | undefined;
  // Only a measure reads the disturbers: a file it cannot read never refuses another run.
  const read = runClass === "measure" ? disturbersIn(settings.name, disturbersFile, calm, disturbersRequired) : NO_DISTURBERS;
  if ("error" in read) {
    io.err(`${read.error}\n`);
    return 2;
  }
  const disturbers = read.names;
  // One reading before anything is written: a disturber the reading names as this run's own process would hold every
  // measure for ever on itself. Processes that cannot be seen are said by the loop, which waits on them.
  const own = disturbers.length === 0 ? undefined : ownDisturber(seen(io.query(...PS_QUERY, readTimeoutMs), io.pid), io.pid, disturbers);
  if (own !== undefined) {
    io.err(`${usageError(settings.name, `a disturber is named as this lock's own process ('${escaped(own, 80)}'), which every run of the lock carries, so a measure would wait on itself for ever; the command was not run`, script)}\n`);
    return 2;
  }
  // The default lock lies in the store's directory, made first; any other lock's directory must exist already.
  if (dirname(lock) === stateDir) {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  }
  const parentProblem = lockParentProblem(lock, io.uid, hooks.sharedParents);
  if (parentProblem !== undefined) {
    io.err(`${usageError(settings.name, `the lock ${escaped(lock, 300)} cannot be kept there: ${parentProblem}; the command was not run`, script)}\n`);
    return 2;
  }
  // For this user alone: the store holds every run's command line and checkout.
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const storeProblem = ownDirectoryProblem(stateDir, io.uid);
  if (storeProblem !== undefined) {
    io.err(`${usageError(settings.name, `the store ${escaped(stateDir, 300)} cannot be used: ${escaped(storeProblem, 400)}; the command was not run`, script)}\n`);
    return 2;
  }
  // Made again, its directories with it, when a poll finds it gone (once: `remade`).
  let store = directoryState(stateDir, io.now, MUTEX_MS, io.write);
  let wake = alarm();
  // A signal ends a waiting run at its next poll; one while the command runs changes nothing (the place is
  // held until the command ends, since the machine is still loaded by it), since the run then returns the command's code.
  let interrupted: number | undefined;
  /** The signal's code once one came, read through a call so that it is read again after an await. */
  const signalled = (): number | undefined => interrupted;
  io.onSignal((code) => {
    interrupted = code;
    wake.ring();
  });

  /** The code of a signal that ended the run while it waited, said once, the command not run. */
  const endedWaiting = (code: number): number => {
    io.err(`${settings.name}: ended by a signal while it waited; the command was not run\n`);
    return code;
  };

  /** Why the log could not be written, said once while it stays so; `undefined` while it can be. */
  let logRefused: string | undefined;
  /**
   * Appends `event` to the log, outside the store's mutex, so that a busy store never drops it. A run is never refused
   * for its log: a failure is said once, with its cause, and said again only when the cause changes.
   */
  const log = (event: Readonly<Record<string, unknown>>): void => {
    try {
      store.append({ host: io.host, pid: io.pid, ...event });
      logRefused = undefined;
    } catch (error: unknown) {
      const why = escaped(wordsOf(error), 200);
      if (why !== logRefused) {
        logRefused = why;
        io.err(`${settings.name}: its log cannot be written (${why}): its events are not recorded\n`);
      }
    }
  };
  const reading = io.identify(io.pid, readTimeoutMs);
  if (reading.kind !== "found") {
    throw new Error(`cannot read this process's start time (pid ${String(io.pid)})${reading.kind === "unread" ? `: ${reading.why}` : ""}`);
  }
  const me = reading.child;
  const at = places(lock, {
    uid: io.uid,
    self: me,
    now: io.now,
    alive: io.alive,
    lives: (child) => livesBy(io.identify(child.pid, readTimeoutMs), child),
    pause: () => io.pause(io.racePauseMs),
    orphaned: (place, child) => {
      log({ event: "orphaned child of a crashed supervisor", place, child: child.pid });
    },
  });

  // `<lock> <pid>`, as `hold` sets it; String() of an unset variable matches no pid. A call is inside its
  // holder's place while that place names it and is not stale, its holder alive or crashed with its command
  // still running (the orphan rule keeps the place then): waiting would wait on its own parent for good.
  const held = /(.+) ([0-9]+)$/u.exec(String(io.env[prefixed(settings, "HELD")]));
  const holder = Number(held?.[2]);
  if (held?.[1] === lock && at.holds(holder)) {
    io.err(`error: ${settings.name}: already inside a held lock (pid ${String(holder)}); run the command itself (see: ${rerunShown([name, ...commandArgs], script)})\n`);
    return 2;
  }

  const checkout = checkoutOf(io.cwd, checkoutRoot);
  const asked = sessionOf(io.env, checkout, settings);
  /** The priorities file's reader, when the settings name one: it wins over the hooks'. */
  const filePriorities = settings.prioritiesFile === undefined ? undefined : prioritiesReader(settings.prioritiesFile);
  /** The priorities as they read now: the settings' file's, else the hook's, read again at every call, else all equal. */
  const prioritiesNow = (): Priorities => filePriorities?.() ?? hooks.priorities?.(stateDir) ?? EQUAL;
  const charged = prioritiesNow().charge(asked)?.prefix;
  // Said only where priorities are kept: without them, every run is of the same priority.
  if ((filePriorities !== undefined || hooks.priorities !== undefined) && charged === undefined) {
    log({ event: "no priority for this checkout: the lowest", session: asked });
  }
  const ticket: Ticket = {
    id: ticketId(io.host, io.pid, io.token()),
    // As asked, never charged: each poll charges it by the priorities as they then read (`rank`).
    session: asked,
    runClass,
    enqueuedAt: io.now(),
    waiter: { host: io.host, pid: io.pid, started: me.started },
    ...(first === undefined ? {} : { first: first.id }),
    ...(gpu ? { gpu } : {}),
  };
  const ceiling = overridden(settings.name, ceilingFile, (path) => ceilingReader(settings.name, path));
  // The variable's ceiling, parsed once (its form was checked by `settingUsage`); the file wins over it at each poll.
  const ceilingVariable = ceilingGiven(io.env[prefixed(settings, "LOAD_CEILING")]);
  const floor = overridden(settings.name, floorFile, (path) => floorReader(settings.name, path));
  const diskFloor = overridden(settings.name, diskFile, (path) => diskFloorReader(settings.name, path));
  const lightSlots = overridden(settings.name, slotsFile, (path) => lightSlotsReader(settings.name, path));
  const heavySlots = overridden(settings.name, heavyFile, (path) => heavySlotsReader(settings.name, path));
  /** Whether the waiting line's reason changed since it was last said (`saidKey`): said once, and again at each change, never per poll. */
  const sayWait = onChange();
  /** Whether the second heavy place's verdict at admission changed since it was last logged: logged once per change, never per poll. */
  const logSecond = onChange();
  /** Whether the heavy slots file's staleness changed since it was last said: said once while it stays stale. */
  const sayStale = onChange();
  /**
   * Why the heavy slots file is stale now, `undefined` while it counts or while there is none (`slotsStale`): its age
   * the only thing read besides its text, the reason a governor wrote 2 being its own; one whose age cannot be read is stale.
   */
  const heavyStale = (file: string, mostMs: number): string | undefined => {
    let changed: number | undefined;
    try {
      changed = statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    } catch (error: unknown) {
      return `cannot be read (${escaped(String(Reflect.get(Object(error), "code")), 40)})`;
    }
    return changed === undefined ? undefined : slotsStale(changed, io.now(), mostMs);
  };
  /**
   * Why the second heavy place refuses this run now, `undefined` when it fits (`secondHeavyRefusal`): the machine's
   * size read here alone, the first run's declaration from the lock's file, the free memory `free` read at `stage`,
   * admission or just before the start, a reading that failed refused with its cause; each verdict logged, the
   * admission's once per change.
   */
  const secondRefusal = (stage: "admission" | "start", free: Read<number>, floorPercent: number, lightsAllowed: number): string | undefined => {
    const size = readOf("sysctl", io.query(...SIZE_QUERY, readTimeoutMs), machineSize, "cores and memory size");
    const freePercent = readValue(free);
    const verdict =
      size.kind === "unread"
        ? `the machine's cores and memory cannot be read: ${size.why}`
        : free.kind === "unread"
          ? `the free memory cannot be read again: ${free.why}`
          : secondHeavyRefusal({ own: declaredNow, first: declarationOf(readOptional(join(lock, "declared"))), cores: size.value.cores, memoryBytes: size.value.memoryBytes, freePercent: free.value, floorPercent, lightSlots: lightsAllowed });
    const said = verdict ?? "fits";
    if (stage === "start" || logSecond(said)) {
      log({ event: "second-heavy", id: ticket.id, stage, free: freePercent ?? null, verdict: said });
    }
    return verdict;
  };
  /**
   * Whether the wait's kind, the machine's bound or the guard's reason for its kinds (`calm`, `unseen`) changed since
   * it was last logged (`kind/bound/reason`), so that a wait is logged once per change of any of them, never per poll:
   * a queue that waits on the load and one that waits within every bound read apart, and so do a disturber running and
   * ps failing.
   */
  const logWait = onChange();
  /** The most runs queued ahead of this one at a poll, and at its last poll; `undefined` before its first reading. */
  let ahead: { readonly most: number; readonly last: number } | undefined;
  let saidPriorities: string | undefined;
  /** Whether a change of the store enqueued this run's ticket: only then does it leave the queue (`dequeue`). */
  let enqueued = false;
  // Whether the store was made again once this run found it gone: once only, so that a store removed at every poll ends it.
  let remade = false;
  let saidRefused: string | undefined;
  /** The hold list's reader, for a heavy run when the settings name one; none for any other run, which it never holds. */
  const holdNow = runClass === "heavy" && settings.holdHeavyFile !== undefined ? holdReader(settings.holdHeavyFile) : undefined;
  /** What was last said of the hold list, so that a refused list is said once while it stays so. */
  let saidHold: string | undefined;
  /** Whether the heartbeat was stale at the last poll, so that its staleness is logged once each time it turns stale. */
  let wasStale = false;
  /** Whether the hold list held this run out of the queue at the last poll, so that each turn is logged once. */
  let wasHeldOut = false;
  const roomEntry = join(at.room, String(io.pid));
  /**
   * The disturbers a measure was admitted beside, at its last check, by pid and name: the start the guard compares
   * with.
   */
  let admitted: readonly Process[];
  /** When the last reading that saw the processes and no disturber starting was made, in ms: a sighting's `clean`. */
  let cleanAt = io.now();

  /** What a reading of the processes (`PS_QUERY`) saw: its processes, or why not (`seen`). */
  const readProcesses = (): ReturnType<typeof seen> => seen(io.query(...PS_QUERY, readTimeoutMs), io.pid);

  /**
   * Why a measure may not start beside the disturbers now, or `undefined`: one runs that the active mode does not
   * tolerate, or one it tolerates is not idle (its bundle's share at the idle share or above, or no process of its
   * bundle listed), each of kind `calm`; or the processes, or a tolerated one's share, cannot be seen (`seen`,
   * `shareOf`), of kind `unseen`. The shares are read only when the mode tolerates every disturber found. Those it is
   * admitted beside go to `admitted`. With no disturber, nothing is read.
   */
  const disturbing = (): { readonly kind: "calm" | "unseen"; readonly why: string } | undefined => {
    if (disturbers.length === 0) {
      return undefined;
    }
    const observed = readProcesses();
    if ("unseen" in observed) {
      return { kind: "unseen", why: `the processes cannot be seen: ${observed.unseen}` };
    }
    const found = running(observed.processes, disturbers);
    admitted = found;
    cleanAt = io.now();
    if (found.length === 0) {
      return undefined;
    }
    const untolerated = found.find((one) => !tolerated.includes(one.name));
    if (untolerated !== undefined) {
      return { kind: "calm", why: `${escaped(untolerated.name, 80)} is running` };
    }
    const shares = io.query(...SHARES_QUERY, readTimeoutMs);
    for (const one of found) {
      const share = shareOf(shares, one.name, idleness.detector);
      if (share !== undefined && "unread" in share) {
        return { kind: "unseen", why: `the share of ${escaped(one.name, 80)} cannot be read: ${share.unread}` };
      }
      if (share === undefined) {
        return { kind: "calm", why: `${escaped(one.name, 80)} is running outside any ${escaped(one.name, 80)}.app bundle, so never idle` };
      }
      if (!idleShare(share.tenths, idleness)) {
        return { kind: "calm", why: `${escaped(one.name, 80)} is running, busy (${percentOf(share.tenths)}% of one core, idle under ${percentOf(idleness.tenths)}%)` };
      }
    }
    return undefined;
  };

  /**
   * Watches a measure's run for a disturber that was not running at its start, outside the tree of `child`, the
   * measured command, or for one admitted idle that turned busy (`turnedBusy`), until `ended` settles: the processes
   * read now, every shared poll (the settings'), then once more after the end; the first sighting, or `undefined`. It only reads.
   */
  const watch = async (ended: Promise<number>, child: number | undefined): Promise<Sighting | undefined> => {
    /** The disturbers admitted idle beside the measure, each once: their share is read at every reading. */
    const idle = [...new Set(admitted.map((one) => one.name))];
    /** The command's end, which wakes the guard's sleep; one reaction to it, however many sleeps. */
    const doneWake = wakeOf(ended);
    /** Whether the command has ended, read through a call so that it is read again after an await. */
    const endedYet = (): boolean => doneWake.woken();
    /** What this reading saw that voids the measure, or `undefined`. */
    const look = (): Sighting | undefined => {
      const observed = readProcesses();
      const seenAt = new Date(io.now()).toISOString();
      const clean = new Date(cleanAt).toISOString();
      if ("unseen" in observed) {
        return { cause: "unseen", why: observed.unseen, clean, seen: seenAt };
      }
      const disturber = firstStarted(admitted, observed.processes, disturbers, child);
      if (disturber !== undefined) {
        return { cause: "started", disturber, clean, seen: seenAt };
      }
      const turned = idle.length === 0 ? undefined : turnedBusy(idle, io.query(...SHARES_QUERY, readTimeoutMs), idleness);
      return turned === undefined ? undefined : { ...turned, clean, seen: seenAt };
    };
    for (;;) {
      const sighting = look();
      if (sighting !== undefined) {
        // Said and logged at once, so that a campaign can stop: the run still ends with its command.
        log({ event: "disturbed", id: ticket.id, ...sighting });
        io.err(disturbedLine(settings.name, sighting));
        return sighting;
      }
      cleanAt = io.now();
      if (endedYet()) {
        return undefined;
      }
      // The run goes on to identify its command and record its start before the guard first waits.
      await Promise.resolve();
      await io.sleep(sharedPollMs, doneWake);
    }
  };

  /** The 1-minute load as `sysctl` gives it, `null` when it cannot be read, for the log. */
  const loadNow = (): string | null => readValue(readOf(LOAD_NAME, io.query(...LOAD_QUERY, readTimeoutMs), load, LOAD_WHAT)) ?? null;

  /**
   * How many tickets of this run's class go before it, the queue's dead waiters removed; `undefined` while
   * the store is busy. Its own ticket is written again at every poll (the same file, so a no-op after the
   * first), so that no flag can forget it.
   */
  const rank = (): number | undefined => {
    // Judged before the store's mutex is taken: judging a place may log an orphan, which changes the store, and a
    // change inside a change would be dropped.
    const gpuHeld = existsSync(at.gpu) && !at.stale(at.gpu);
    // Each other waiter is read before the mutex is taken, from the queue read without it: a reading is a `ps`, whose
    // time the mutex, which every run waits on, must never hold. Released in the change only as it was read, so that a
    // ticket written again meanwhile is kept. A waiter that cannot be read is kept: a ticket is released only on a
    // reading that shows it gone.
    const gone = new Map<string, Ticket["waiter"]>();
    for (const queued of store.queued()) {
      if (queued.id !== ticket.id && !livesBy(io.identify(queued.waiter.pid, readTimeoutMs), queued.waiter)) {
        gone.set(queued.id, queued.waiter);
      }
    }
    return store.change((snapshot, edit) => {
      edit.enqueue(ticket, needs);
      enqueued = true;
      const loaded = prioritiesNow();
      if (loaded.said !== saidPriorities) {
        saidPriorities = loaded.said;
        if (loaded.said !== undefined) {
          io.err(`${settings.name}: ${loaded.said}: ignored\n`);
        }
      }
      // Each malformed file of the store is said once, while the set of them stays the same, and left out.
      const refusedNow = JSON.stringify(snapshot.refused);
      if (refusedNow !== saidRefused) {
        saidRefused = refusedNow;
        // Left out of what the run reads: a grant whose file is one is refused when claimed (`claim`).
        for (const unparsed of snapshot.refused) {
          // Escaped: a file's name could drive the terminal or forge a line.
          io.err(`${settings.name}: ${escaped(unparsed.file, 300)}: ${unparsed.reason}: left out of the store's reading\n`);
        }
      }
      hooks.grants?.drop(snapshot, edit, { host: io.host, pid: io.pid, now: io.now() });
      const others = snapshot.queue.filter((queued) => queued.id !== ticket.id);
      const live = others.filter((queued) => {
        // One machine: its pid and start time name a waiter whatever host name the ticket was written under, a
        // name that changes with the network.
        const goneWaiter = gone.get(queued.id);
        const released = goneWaiter?.pid === queued.waiter.pid && goneWaiter.started === queued.waiter.started;
        if (released) {
          edit.release(queued.id);
        }
        return !released;
      });
      // Each ticket charged now, by the priorities as they read at this poll: a prefix added after a ticket was
      // written raises it at the next poll. A ticket written charged, before tickets were
      // written as asked, is its own prefix, and so keeps its entry.
      const chargedNow = new Map<string, number>();
      for (const queued of [...live, ticket]) {
        const found = loaded.charge(queued.session);
        if (found !== undefined) {
          chargedNow.set(queued.session, found.priority);
        }
      }
      const policy: Policy = { priorities: chargedNow, lowest: 0, ageingMs: AGEING_MS, ...(settings.urgentFloor === undefined ? {} : { urgent: settings.urgentFloor }) };
      // A GPU ticket cannot go while another run holds the GPU slot: it holds no run back meanwhile,
      // where a GPU run that finds the place held waits holding nothing. Its limit: GPU tickets are ranked within their
      // class only, so a heavy GPU ticket may wait while light GPU runs take the GPU in turn.
      return live.filter((queued) => queued.runClass === runClass && !(queued.gpu === true && gpuHeld) && ordered([queued, ticket], policy, io.now())[0] === queued).length;
    });
  };

  /**
   * Claims the grant `id` for this run's ticket through `grants`; `undefined` when granted, else why not. Retried
   * every `RETRY_MS` while the store is busy. The ticket, which carries the grant, is enqueued by the first poll,
   * the next change of the store: two changes, not one, on purpose. A run that dies between them leaves
   * its grant used and no ticket ("grant used" logged with a ticket that never queues), which fails safe:
   * no run goes first, and the operator grants again. A store busy for `BUSY_MS` refuses the claim; a signal ends it
   * with no refusal, and the poll that follows, which reads the signal first, ends the run with its code.
   */
  const claimed = async (id: string, grants: GrantHooks): Promise<string | undefined> => {
    const until = io.now() + BUSY_MS;
    do {
      // `null` when granted, so that a busy store, `undefined`, reads apart.
      const outcome = store.change((snapshot, edit) => grants.claim(id, snapshot, edit, { host: io.host, pid: io.pid, ticket: ticket.id, checkout, now: io.now() }) ?? null);
      if (outcome !== undefined) {
        return outcome ?? undefined;
      }
      if (io.now() >= until) {
        return `the store stayed busy for ${String(BUSY_MS / 1000)} s, so the turn could not be claimed`;
      }
      await io.pause(RETRY_MS);
    } while (signalled() === undefined);
    return undefined;
  };

  /**
   * Refuses to go on past `place`, which the reaper found is no place the lock made (`why`): one line, exit 2, the
   * command not run and the path left as it is, so that a lock path set on a directory of the user's never empties it.
   */
  const notAPlace = (place: string, why: string): number => {
    io.err(`${usageError(settings.name, `${escaped(place, 300)} ${why}: left alone, since the lock removes only what it made; the command was not run`, script)}\n`);
    return 2;
  };

  /**
   * Leaves the queue once a change enqueued its ticket, retried every `RETRY_MS` while the store is busy, for `BUSY_MS`
   * at most: past it the ticket is left, said, and a later run removes it once this run is gone, its waiter read gone.
   */
  const dequeue = async (): Promise<void> => {
    const until = io.now() + BUSY_MS;
    let left = !enqueued;
    while (!left) {
      left =
        store.change((_snapshot, edit) => {
          edit.release(ticket.id);
          return true;
        }) ?? false;
      if (!left) {
        if (io.now() >= until) {
          io.err(`${settings.name}: the store stayed busy for ${String(BUSY_MS / 1000)} s: this run's ticket is left, removed by a later run once this one is gone\n`);
          return;
        }
        await io.pause(RETRY_MS);
      }
    }
  };

  /**
   * Takes this run's ticket out of the queue once a change enqueued it, without waiting: a run the hold list holds
   * holds no other heavy run back. A busy store leaves it for the next poll.
   */
  const leave = (): void => {
    if (enqueued) {
      const left = store.change((_snapshot, edit) => {
        edit.release(ticket.id);
        return true;
      });
      enqueued = left !== true;
    }
  };

  const sweeper = hooks.sweep?.({ io, lock, settings, stateDir, store, at, me, runClass, checkout, readTimeoutMs, log }) ?? NO_SWEEP;

  /** Runs the command holding `place`, and the GPU slot too for a GPU run; its exit code. */
  const hold = async (place: string): Promise<number> => {
    const holding = gpu ? [place, at.gpu] : [place];
    /** The command once started: a throw after its start waits for its end before the places are given back. */
    let started: { readonly ended: Promise<number> } | undefined;
    const startedAt = io.now();
    try {
      // Inside the try: a place whose files cannot all be written is given back at once, never held until it is stale.
      for (const one of holding) {
        // Its start time first, then its pid: a place read between the two names no holder yet, judged by its age.
        writeFileSync(join(one, "holder"), JSON.stringify({ pid: io.pid, started: me.started }), { mode: 0o600 });
        writeFileSync(join(one, "pid"), `${String(io.pid)}\n`, { mode: 0o600 });
        writeFileSync(join(one, "command"), `${command.join(" ")}\n`, { mode: 0o600 });
        writeFileSync(join(one, "class"), `${runClass}\n`, { mode: 0o600 });
        writeFileSync(join(one, "declared"), `${JSON.stringify(declaredNow)}\n`, { mode: 0o600 });
      }
      sweeper.record();
      await dequeue();
      // A signal that came during an await since the loop's check (a reap's pause, the queue's retries) ends
      // the run before its command starts, the place given back.
      if (interrupted !== undefined) {
        return endedWaiting(interrupted);
      }
      // The command's environment: the holder added, and the GPU's marker only for a GPU run (never one inherited).
      const passed = Object.fromEntries(Object.entries(io.env).filter((pair): pair is [string, string] => pair[1] !== undefined && pair[0] !== prefixed(settings, "GPU")));
      const child = io.start(name, commandArgs, { ...passed, [prefixed(settings, "HELD")]: `${lock} ${String(io.pid)}`, ...(gpu ? { [prefixed(settings, "GPU")]: `${at.gpu} ${String(io.pid)}` } : {}) }, settings.name);
      started = child;
      const from = io.now();
      // Only a measure has disturbers, so only a measure with some is watched; `disturbing` admitted it, so none is new
      // at its start. Watched from its start, before the reading of its start time and the log's record. The window
      // ends when the command ends: stamped by the first reaction to its end, before the guard's reading after it.
      const endedAt = child.ended.then(() => io.now());
      const watched = disturbers.length > 0 ? watch(child.ended, child.pid) : undefined;
      // Handled from the start: a throw before its await below (a write that fails) must not leave its rejection
      // unhandled, which would end this process while the command runs; the await still sees the same rejection.
      void watched?.catch((_seenAtTheAwait: unknown) => undefined);
      // The child's start time keeps its place if this run dies (the orphan rule). A reading `ps` could not make is made
      // again; a child gone already has no place to keep.
      let known = io.identify(child.pid, readTimeoutMs);
      for (let tries = 1; known.kind === "unread" && tries < IDENTIFY_TRIES; tries += 1) {
        await io.pause(RETRY_MS);
        known = io.identify(child.pid, readTimeoutMs);
      }
      if (known.kind === "found") {
        try {
          for (const one of holding) {
            writeFileSync(join(one, "child"), JSON.stringify(known.child), { mode: 0o600 });
          }
        } catch (error: unknown) {
          // The command runs already: its place is held to its end all the same, only not kept past this run's death.
          const why = escaped(wordsOf(error), 300);
          io.err(`${settings.name}: cannot write the start time of its command (pid ${String(child.pid)}): ${why}; its place is not kept if this run is killed\n`);
          log({ event: "child unwritten", child: child.pid, why });
        }
      } else if (known.kind === "unread") {
        io.err(`${settings.name}: cannot read the start time of its command (pid ${String(child.pid)}): ${known.why}; its place is not kept if this run is killed\n`);
        log({ event: "child unread", child: child.pid, why: known.why });
      }
      if (runClass === "measure" && watched === undefined) {
        io.err(`${settings.name}: this measure runs unguarded: no disturber is named, so nothing is watched while it runs\n`);
      }
      log({ event: "started", id: ticket.id, session: charged ?? ticket.session, runClass, ...(gpu ? { gpu } : {}), ...(runClass === "measure" ? { guarded: watched !== undefined } : {}), place, child: child.pid, waitedMs: startedAt - ticket.enqueuedAt, ...(ahead === undefined ? {} : { aheadMost: ahead.most, aheadLast: ahead.last }), load: loadNow() });
      const code = await child.ended;
      const until = await endedAt;
      const sighting = await watched;
      // A valid run's `invalidated` is undefined, which JSON leaves out of its record.
      const invalidated: Invalidated | undefined = sighting === undefined ? undefined : { ...sighting, window: { start: new Date(from).toISOString(), end: new Date(until).toISOString() } };
      log({ event: "ended", id: ticket.id, code, ms: io.now() - startedAt, load: loadNow(), invalidated });
      if (invalidated !== undefined) {
        io.err(invalidatedLine(settings.name, invalidated, code, rerunShown([entry, "--measure", ...(gpu ? ["--gpu"] : []), "--", name, ...commandArgs], script)));
        return INVALIDATED_EXIT;
      }
      return code;
    } finally {
      // A throw after the command started never frees its places while it runs: they are given back at its end, and
      // the throw then passes on.
      if (started !== undefined) {
        await started.ended;
      }
      // The room's entry, a measure's, is removed by the run's own cleanup, which follows.
      for (const one of holding) {
        remove(one);
      }
    }
  };

  try {
    if (first !== undefined) {
      const refusal = await claimed(first.id, first.grants);
      if (refusal !== undefined) {
        io.err(`error: ${settings.name}: ${refusal}; the command was not run (see: ${commandShown(first.grants.help)})\n`);
        return 2;
      }
    }
    for (;;) {
      if (interrupted !== undefined) {
        return endedWaiting(interrupted);
      }
      // Each place checked before it is used: in a shared sticky directory, one replaced since is never followed.
      const unowned = at.unowned();
      if (unowned !== undefined) {
        return notAPlace(unowned.place, unowned.refused);
      }
      // The active mode, chosen at each poll by the override, else the rules, over the base: its thresholds, its idle share and what it tolerates.
      const now = active(settings, readMode(stateDir), factsOf(io, readTimeoutMs));
      if (now.note !== saidMode) {
        if (now.note !== undefined) {
          io.err(`${settings.name}: ${now.note}\n`);
        }
        saidMode = now.note;
      }
      const current = now.settings;
      idleness = { detector: MACOS_BUNDLE, tenths: current.idleTenths };
      tolerated = namesOf(current.tolerate).filter((one) => one !== calm?.name);
      const free = readOf("memory_pressure", io.query(...MEMORY_QUERY, readTimeoutMs), freeMemory, "free percentage from 0 to 100");
      const loaded = readOf(LOAD_NAME, io.query(...LOAD_QUERY, readTimeoutMs), load, LOAD_WHAT);
      const kib = readOf("df", io.query(...DISK_QUERY, readTimeoutMs), freeDiskKiB, "free space of /");
      await sweeper.ifLow(readValue(kib));
      // A signal that came while it swept ends the run here, before it goes on to the slots.
      const code = signalled();
      if (code !== undefined) {
        return endedWaiting(code);
      }
      const most = ceiling(ceilingVariable ?? current.loadCeiling);
      // A stale heartbeat closes the memory floor its writer keeps, at 100%, and holds every start (the wait below): the
      // light slots' file is read as usual, since no run takes a slot while every start is held.
      const beat = settings.heartbeatFile === undefined || settings.heartbeatMaxAgeMs === undefined || settings.staleFloor === "ignore" ? undefined : heartbeat(settings.heartbeatFile, settings.heartbeatMaxAgeMs, io.now());
      const stale = beat?.stale === true ? beat : undefined;
      if (stale !== undefined && !wasStale) {
        log({ event: "stale", id: ticket.id, heartbeat: settings.heartbeatFile, ageMs: stale.ageMs, why: stale.why });
      }
      wasStale = stale !== undefined;
      const least = stale === undefined ? floor(current.memoryFloorPercent) : { value: 100, said: undefined };
      const room = diskFloor(current.diskFloorHundredths);
      const count = lightSlots(current.lightSlots);
      // The light slots a run may take now: the first ones the slots file allows.
      const allowed = at.slots.slice(0, count.value);
      // The heavy places a heavy run may take now: the lock, and a second one only while the heavy slots' file says 2,
      // and never for a GPU run, which the one GPU slot holds to one at a time beside a heavy run that uses no GPU.
      const heavies = heavySlots(settings.heavySlots);
      // A file its writer stopped writing reads as one heavy slot, whatever it says; a run already going is never touched.
      const slotsOld = heavyFile === undefined || settings.heavySlotsMaxAgeMs === undefined ? undefined : heavyStale(heavyFile, settings.heavySlotsMaxAgeMs);
      // Said once while it stays stale for the same cause: its age, which grows at each poll, is no new cause.
      if (sayStale(slotsOld?.replace(/[0-9]/gu, "")) && slotsOld !== undefined) {
        io.err(`${settings.name}: ${escaped(String(heavyFile), PATH_SHOWN)} ${slotsOld}: read as one heavy slot\n`);
      }
      const heavyAllowed = at.heavy.slice(0, gpu || slotsOld !== undefined ? 1 : heavies.value);
      for (const bound of [most, least, room, count, heavies]) {
        if (bound.said !== undefined) {
          io.err(`${bound.said}\n`);
        }
      }
      /** Why it waits, as the loop's checks find it: its kind and its words. */
      let wait: { readonly kind: WaitKind; readonly why: string } | undefined;
      if (runClass === "measure") {
        const blocking = disturbing();
        if (blocking !== undefined) {
          remove(roomEntry);
          wait = blocking;
        } else {
          mkdirSync(at.room, { recursive: true, mode: 0o700 });
          // Checked after it is made, so that a room another account made first in a sticky directory, or a link
          // planted there, is refused before this run writes into it: a room of this user's alone, no one else can
          // plant a link inside it. The entry is written again at each poll that is not held back.
          const roomProblem = ownDirectoryProblem(at.room, io.uid);
          if (roomProblem !== undefined) {
            io.err(`${usageError(settings.name, `the waiting room cannot be used: ${escaped(roomProblem, 400)}; the command was not run`, script)}\n`);
            return 2;
          }
          writeFileSync(roomEntry, `${me.started}\n`, { mode: 0o600 });
          const lights = await at.lightsRun();
          if (typeof lights === "object") {
            return notAPlace(lights.place, lights.refused);
          }
          if (lights) {
            wait = { kind: "lights", why: "a light run is going" };
          } else {
            // A heavy run on a second place holds a measure back as the lock's holder does: its room is the whole machine.
            const others = await at.othersHeavyRun();
            if (typeof others === "object") {
              return notAPlace(others.place, others.refused);
            }
            if (others) {
              wait = { kind: "held", why: "a heavy run is going" };
            }
          }
        }
      } else {
        const door = at.measureWaits(io.pid);
        if (door !== undefined) {
          wait = DOOR_SAID[door];
        }
      }
      if (stale !== undefined) {
        wait ??= { kind: "memory", why: `${stale.why}: the memory floor reads as 100%` };
      }
      const holdRead = holdNow?.();
      const refusedHold = holdRead !== undefined && "said" in holdRead ? holdRead.said : undefined;
      if (refusedHold !== saidHold) {
        saidHold = refusedHold;
        if (refusedHold !== undefined) {
          io.err(`${settings.name}: ${refusedHold}: every heavy run is held\n`);
        }
      }
      // A heavy run the list does not admit waits out of the queue, whatever else it waits for, so that it holds no other back.
      const heldOut = holdRead === undefined || settings.holdHeavyFile === undefined ? undefined : holdWhy(settings.holdHeavyFile, io.cwd, holdRead);
      if (heldOut !== undefined) {
        wait = { kind: "held", why: heldOut };
      }
      // Each turn out of the queue and back is logged once, so that the log shows a run waiting alone; its arrival is
      // kept, so that a run held past the ageing goes first once the list admits it.
      if ((heldOut !== undefined) !== wasHeldOut) {
        log(heldOut === undefined ? { event: "rejoined", id: ticket.id } : { event: "held", id: ticket.id, why: heldOut });
      }
      wasHeldOut = heldOut !== undefined;
      let position: number | undefined;
      try {
        if (heldOut === undefined) {
          position = rank();
        } else {
          leave();
        }
      } catch (error: unknown) {
        const fault: unknown = Reflect.get(Object(error), "code");
        const full = storeFull(error);
        if (full !== undefined) {
          wait ??= { kind: "store", why: `the store cannot be written (${full})` };
        } else if (fault === "ENOENT" && !remade && !existsSync(stateDir)) {
          remade = true;
          store = directoryState(stateDir, io.now, MUTEX_MS, io.write);
          wait ??= { kind: "store", why: "the store was gone and is made again" };
        } else {
          io.err(`${usageError(settings.name, `the store ${escaped(stateDir, 300)} cannot be written: ${escaped(wordsOf(error), 400)}; the command was not run`, script)}\n`);
          return 2;
        }
      }
      if (position !== undefined) {
        ahead = { most: Math.max(ahead?.most ?? 0, position), last: position };
      }
      // A measure is never ranked: it takes the room whenever it is free, so two waiting measures race at their next
      // poll and the later one may win (the README says so; the queue's order is for light and heavy runs).
      if (wait === undefined && runClass !== "measure") {
        // The runs ahead of this one take the free places first: a light run goes when fewer runs are ahead of it than slots are free.
        const open = runClass === "light" ? allowed.filter((slot) => !existsSync(slot)).length : 0;
        if (position === undefined) {
          wait = { kind: "changing", why: "the queue is being changed" };
        } else if (position >= Math.max(open, 1)) {
          wait = { kind: "queue", why: `${String(position)} queued ahead` };
        }
      }
      const bounds = { least: least.value, most: most.value, room: room.value };
      const machine = outside({ free: readValue(free), load: readValue(loaded), kib: readValue(kib) }, bounds);
      if (wait === undefined && machine === undefined) {
        if (runClass === "light") {
          for (const slot of allowed) {
            if (made(slot)) {
              const door = at.measureWaits(io.pid);
              if (door !== undefined) {
                remove(slot);
                wait = DOOR_SAID[door];
                break;
              }
              if (gpu && !made(at.gpu)) {
                remove(slot);
                const gpuRefused = await at.reap(at.gpu);
                if (gpuRefused !== undefined) {
                  return notAPlace(at.gpu, gpuRefused);
                }
                wait = { kind: "gpu", why: "a GPU run is going" };
                break;
              }
              return await hold(slot);
            }
            const slotRefused = await at.reap(slot);
            if (slotRefused !== undefined) {
              return notAPlace(slot, slotRefused);
            }
          }
          // Every slot it may take is held: said as such, since the lock's holder is not what it waits for.
          wait ??= { kind: "held", why: `${String(allowed.length)} of ${String(allowed.length)} light slots are taken` };
        } else {
          // A measure takes the lock alone; a heavy run the first heavy place free of those the file allows now.
          for (const place of runClass === "measure" ? [lock] : heavyAllowed) {
            const second = place === lock ? undefined : secondRefusal("admission", free, least.value, count.value);
            if (second !== undefined) {
              wait = { kind: "held", why: `the lock is held, and the second heavy place refused: ${second}` };
              break;
            }
            if (made(place)) {
              // A second heavy place is made beside the lock's holder, so a measure that came meanwhile is seen here, as a light slot's is.
              const door = place === lock ? undefined : at.measureWaits(io.pid);
              if (door !== undefined) {
                remove(place);
                wait = DOOR_SAID[door];
                break;
              }
              // The free memory read again just before the start: what freed since the poll's reading is not trusted.
              const again = place === lock ? undefined : secondRefusal("start", readOf("memory_pressure", io.query(...MEMORY_QUERY, readTimeoutMs), freeMemory, "free percentage from 0 to 100"), least.value, count.value);
              if (again !== undefined) {
                remove(place);
                wait = { kind: "held", why: `the lock is held, and the second heavy place refused: ${again}` };
                break;
              }
              if (gpu && !made(at.gpu)) {
                remove(place);
                const gpuHeldRefused = await at.reap(at.gpu);
                if (gpuHeldRefused !== undefined) {
                  return notAPlace(at.gpu, gpuHeldRefused);
                }
                wait = { kind: "gpu", why: "a GPU run is going" };
                break;
              }
              return await hold(place);
            }
            const placeRefused = await at.reap(place);
            if (placeRefused !== undefined) {
              return notAPlace(place, placeRefused);
            }
          }
        }
      }
      // What it waits for: a reason found above, else the first bound the machine is outside of (or whose reading is
      // unread), else its places held. Said again when its words change, a bound read again or lost.
      const readings = { memory: free, load: loaded, disk: kib };
      const machineWait = machine === undefined ? undefined : { kind: machine, why: waitWords(machine, readings[machine]) };
      const waiting = wait ?? machineWait ?? { kind: "held", why: WAIT_SAID.held };
      // The log also records each move between the machine's bounds and its readings' words, which the line leaves unsaid.
      const boundWords = waiting === machineWait ? waiting.why : NO_BOUND_WORDS;
      if (logWait(`${saidKey(wait)}/${String(machine)}/${boundWords}`)) {
        // The bound too, whatever kind won: a queue held by the load counts against the load's ceiling. A position
        // never read is left out, as JSON leaves out what is undefined.
        log({ event: "waiting", id: ticket.id, kind: waiting.kind, why: waiting.why, bound: machine ?? null, free: readValue(free) ?? null, load: readValue(loaded) ?? null, kib: readValue(kib) ?? null, ...unreadOf(readings), ...boundsShown(bounds), ahead: position });
      }
      if (sayWait(saidKey(wait))) {
        const holderCommand = commandOf(lock);
        const gpuHolder = gpu ? `, GPU held by: ${commandOf(at.gpu)}` : "";
        io.err(
          `${settings.name}: waiting, ${runClass}${gpu ? " on the GPU" : ""} (${wait === undefined ? "" : `${wait.why}, `}free memory ${free.kind === "read" ? String(free.value) : "?"}% of at least ${String(least.value)}%${unreadSaid(free)}, free disk ${kib.kind === "read" ? diskShown(kib.value) : "?"} GiB of at least ${hundredthsShown(room.value)}${unreadSaid(kib)}, ${loadShown(loaded, most.value, prefixed(settings, "LOAD_CEILING"))}, lock held by: ${holderCommand}${gpuHolder})\n`,
        );
      }
      // The POLL variable wins over the mode's poll, as over the base's.
      await io.sleep(given("POLL") === undefined ? current.pollMs : pollMs, wake.wake);
      wake = alarm();
    }
  } finally {
    remove(roomEntry);
    try {
      await dequeue();
    } catch {
      // Cleanup never replaces the error that ended the run; a ticket left is removed by the next run, its waiter gone.
    }
  }
}

/**
 * The bounds of a poll as the log writes them, each as the settings file would write it (`hundredthsShown`), so that
 * a log line says `"most": "15"` for a ceiling of 15, never its count of hundredths.
 */
export function boundsShown(bounds: MachineBounds): { readonly least: string; readonly most: string; readonly room: string } {
  return { least: String(bounds.least), most: bounds.most === NO_CEILING ? NO_CEILING : hundredthsShown(bounds.most), room: hundredthsShown(bounds.room) };
}

/**
 * The waiting line's load: the reading against its ceiling; under `NO_CEILING`, the reading and no bound; unread under a
 * ceiling, what the run does and how to set the bound off, by its key and by `variable`, so that a machine that cannot
 * read its load is told why every run waits.
 */
export function loadShown(loaded: Read<string>, ceiling: Ceiling, variable: string): string {
  if (ceiling === NO_CEILING) {
    return `load ${readValue(loaded) ?? "?"} (no load bound)`;
  }
  return loaded.kind === "unread"
    ? `load ? of at most ${hundredthsShown(ceiling)} (it cannot be read: ${loaded.why}; every run waits until it can, unless the load bound is off: load_ceiling = ${NO_CEILING} in the settings, or ${variable}=${NO_CEILING})`
    : `load ${loaded.value} of at most ${hundredthsShown(ceiling)}`;
}
