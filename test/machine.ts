/**
 * The fake machine the lock's run tests share: its readings, processes and clock, which a test changes, its effects
 * recorded, and the helpers that read its store and log. Each directory it makes is removed after each test.
 */

import { chmodSync, mkdirSync, mkdtempSync, existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach } from "vitest";
import type { Ticket } from "../src/lock/admission.ts";
import { INERT_HOOKS, run, type Hooks, type Query, type RunIo, type Started } from "../src/lock/run.ts";
import { KEYS } from "../src/lock/settings.ts";
import { ESCAPED_RANGES } from "../src/escaped.ts";

/**
 * `text` without its final newline, after checking it is what every message of the run is: one line ending in a
 * newline, holding no code point `escaped` writes as an escape; throws otherwise, so that a site that forgot to escape
 * fails whichever test reaches it.
 * @throws {Error} `text` not one line ending in a newline, or holding a code point `escaped` writes as an escape.
 */
export function oneSafeLine(text: string): string {
  const line = text.endsWith("\n") ? text.slice(0, -1) : undefined;
  const unsafe = Array.from(line ?? "").find((character) => ESCAPED_RANGES.some(([first, last]) => (character.codePointAt(0) ?? 0) >= first && (character.codePointAt(0) ?? 0) <= last));
  if (line === undefined || unsafe !== undefined) {
    throw new Error(`not one safe line: ${JSON.stringify(text)}`);
  }
  return line;
}

/** The settings of an invented project, the lock's own values under names of its own, which every fake machine runs under. */
export const KILN_SETTINGS = fileURLToPath(new URL("fixtures/settings/kiln.settings", import.meta.url));

/** The settings a fake machine runs under: their file, and the prefix of the variables it names. */
export interface Under {
  /** The settings file. */
  readonly file: string;
  /** The prefix of its variables. */
  readonly prefix: string;
  /** The path the run is called by, as its usage hints name it. */
  readonly script: string;
}

/** The invented project's settings, which a fake machine runs under unless told otherwise. */
export const KILN: Under = { file: KILN_SETTINGS, prefix: "KILN_", script: "kiln-gate.sh" };


/** What a reading gives that could not start: the fakes' answer for a command that gives no status. */
export const NOT_STARTED = { failed: "not started", code: "ENOENT" } as const;

/** The directories made by the tests, removed after each. */
export const dirs: string[] = [];

/** The paths a test shut with `shut`, and the mode each had, given back after each test, a failing one included. */
const shutPaths: (readonly [string, number])[] = [];

/**
 * Sets `path`'s mode to `mode` (a test's emulation of a file it cannot read), its own mode given back after the test
 * whatever it does: before its directories are removed, which a shut directory would refuse.
 */
export function shut(path: string, mode: number): void {
  shutPaths.push([path, statSync(path).mode & 0o7777]);
  chmodSync(path, mode);
}

/**
 * The real locks no test may touch, under the user's real home: the tool's default store, as the settings' default
 * names it, which holds the default lock and its places (the scratch test holds the lock's default under it).
 */
export const REAL_LOCKS: readonly string[] = [join(homedir(), KEYS.state_dir.fallback.replace(/^~\//u, ""))];

/** What the cleanup after a test does to the files: the real file system's calls, or a test's fake of them. */
export interface TidyIo {
  /** Whether `path` exists. */
  readonly exists: (path: string) => boolean;
  /** Sets `path`'s mode to `mode`. */
  readonly chmod: (path: string, mode: number) => void;
  /** Removes the directory `dir` and all it holds. */
  readonly remove: (dir: string) => void;
}

/**
 * Gives back each shut path's mode, last shut first, then removes each directory, going on past any that fails: every
 * failure is returned, in order, so that one directory that cannot be removed never leaves the next one behind.
 */
export function tidy(shutList: readonly (readonly [string, number])[], dirList: readonly string[], io: TidyIo): string[] {
  const problems: string[] = [];
  const attempt = (what: string, act: () => void): void => {
    try {
      act();
    } catch (error) {
      problems.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  for (const [path, mode] of [...shutList].reverse()) {
    attempt(`mode of ${path}`, () => {
      if (io.exists(path)) {
        io.chmod(path, mode);
      }
    });
  }
  for (const dir of dirList) {
    attempt(`removal of ${dir}`, () => {
      io.remove(dir);
    });
  }
  return problems;
}

/** Which of `paths` exist now that did not in `before`: what a test left outside its scratch directory. */
export function leaked(paths: readonly string[], before: ReadonlySet<string>): string[] {
  return paths.filter((path) => !before.has(path) && existsSync(path));
}

/** The real locks that existed before the tests, which a test cannot be blamed for. */
const BEFORE: ReadonlySet<string> = new Set(REAL_LOCKS.filter((path) => existsSync(path)));

afterEach(() => {
  const problems = tidy(shutPaths.splice(0), dirs.splice(0), {
    exists: (path) => existsSync(path),
    chmod: (path, mode) => {
      chmodSync(path, mode);
    },
    remove: (dir) => {
      rmSync(dir, { recursive: true, force: true });
    },
  });
  const left = leaked(REAL_LOCKS, BEFORE);
  if (left.length > 0) {
    problems.push(`a test reached the real lock: ${left.join(", ")}`);
  }
  if (problems.length > 0) {
    throw new Error(problems.join("; "));
  }
});

/** A `.git` directory at `git` that passes git's checks: `HEAD` naming a branch, `objects` and `refs` directories. */
export function cloned(git: string): void {
  mkdirSync(join(git, "objects"), { recursive: true });
  mkdirSync(join(git, "refs"), { recursive: true });
  writeFileSync(join(git, "HEAD"), "ref: refs/heads/main\n");
}

/** This run's pid in the fake machine. */
export const SELF = 100;

/** Its child's pid. */
export const CHILD = 900;

/**
 * The guard's listing of the processes, as the real `ps` must be asked for it: by absolute paths (never another `ps`
 * found first on PATH), the C locale, no width (`-ww`, `COLUMNS` unset), every process with its parent.
 */
export const LIST_ARGS = ["/usr/bin/env", "-u", "COLUMNS", "LC_ALL=C", "/bin/ps", "-A", "-ww", "-o", "pid=,ppid=,comm="] as const;

/** The idle rule's reading of the shares of the processes, asked the same way. */
export const SHARES_ARGS = ["/usr/bin/env", "-u", "COLUMNS", "LC_ALL=C", "/bin/ps", "-A", "-ww", "-o", "%cpu=,comm="] as const;

/** The calm process's pid, in the fake's listing of the processes. */
export const CALM_PID = 555;

/** The fake machine a run sees: readings, processes and a clock the test changes, its effects recorded. */
export interface Machine {
  /** The lock's path, in a fresh directory. */
  readonly lock: string;
  /** The store's directory. */
  readonly state: string;
  /** The environment the run gets. */
  readonly env: Record<string, string | undefined>;
  /** This user's home as the system's user database gives it, in the test's own directory; none where a test sets none. */
  home: string | undefined;
  /** The prefix of the variables its settings name. */
  readonly prefix: string;
  /** The path its runs are called by (`runs`). */
  readonly script: string;
  /**
   * Free memory in percent, load, free KiB, whether the calm process runs (pid `CALM_PID` in the listing), `ps`'s
   * shares (`%cpu=,comm=`) and its status, and the listing of `ps -A -o pid=,ppid=,comm=`: its lines beside the calm
   * process's, whether it runs at all and its status, and which of launchd (pid 1) and this run (`SELF`) it lists first,
   * as a real listing always does, this run under the name `self` (Node's, `node`, unless a test renames it).
   */
  readonly readings: { free: string; load: string; kib: number; calm: boolean; ps: string | undefined; psStatus: number; processes: string[]; listed: boolean; listStatus: number; controls: readonly number[]; self: string; size: string | undefined };
  /** The errors the store's writes of its mutex time throw, one per write, in order; a write with none left writes (a disk that fills, then frees). */
  readonly writeRefusals: Error[];
  /** Every query the run made, its command and arguments joined by spaces, in order. */
  readonly queries: string[];
  /** Every query the run made with the time it gave it to answer, `<query> @ <ms>`, or `@ none`, in order. */
  readonly timeouts: string[];
  /** The time each identify of the run was given to answer, in order. */
  readonly identifyTimeouts: number[];
  /** The live pids, and the start time each process has. */
  readonly started: Map<number, string>;
  /** What the run wrote to standard error, line by line. */
  readonly err: string[];
  /** What the run wrote to standard output, as written. */
  readonly out: string[];
  /** The commands started, with their environment's `HELD` variable, after the settings' prefix. */
  readonly commands: { readonly command: readonly string[]; readonly held: string | undefined }[];
  /** The tool each start was told to name, in a failure to start, in turn. */
  readonly tools: string[];
  /** Runs at each sleep, in turn; the last stays. */
  readonly steps: (() => void)[];
  /** The pids whose start time ps cannot read: it could not run for them. */
  readonly unread: Set<number>;
  /** Runs at each identify of `pid`. */
  readonly onIdentify: Map<number, () => void>;
  /** The pauses the run made, in ms. */
  readonly pauses: number[];
  /** The sleeps the run made, in ms. */
  readonly sleeps: number[];
  /** Whether the sleep's timer is withheld, so that only its wake ends it: a fake of a timer that never fires. */
  timerless: boolean;
  /** The signal handler the run set. */
  signal: ((code: number) => void) | undefined;
  /** Ends the running command with `code`. */
  end: (code: number) => void;
  /** What the command's start gives: a pid or none. */
  childPid: number | undefined;
  /** The reservations' keepers the run left behind. */
  readonly kept: Parameters<RunIo["keep"]>[0][];
  /** The io. */
  readonly io: RunIo;
  /** Answers to the commands the machine does not know (the sweep's `ps` and `lsof`), and each such command asked. */
  more: Query | undefined;
  /** The commands asked of `more`. */
  readonly asked: string[];
  /** The hooks its runs are given (`runs`). */
  readonly hooks: Hooks;
}

/**
 * A fake machine on a fresh lock: memory, load and disk all within the settings' bounds, nothing else running; its runs
 * given `hooks` (`runs`), none by default, under the settings `under`, the invented project's by default.
 */
export function machine(hooks: Hooks = INERT_HOOKS, under: Under = KILN): Machine {
  const { prefix } = under;
  const dir = mkdtempSync(join(tmpdir(), "lock-run-"));
  dirs.push(dir);
  const lock = join(dir, "lock");
  let clock = 5_000_000;
  let sleeps = 0;
  const fake: Machine = {
    lock,
    home: join(dir, "home"),
    state: `${lock}.state`,
    // The invented project's settings file, whose prefix is the variables' below.
    env: { MACHINE_GATE_SETTINGS: under.file, [`${prefix}LOCK`]: lock, [`${prefix}POLL`]: "5", [`${prefix}LOAD_CEILING_FILE`]: join(dir, "maxload"), [`${prefix}MEMORY_FLOOR_FILE`]: join(dir, "minmem"), [`${prefix}DISK_FLOOR_FILE`]: join(dir, "mindisk"), [`${prefix}LIGHT_SLOTS_FILE`]: join(dir, "lightslots"), [`${prefix}HEAVY_SLOTS_FILE`]: join(dir, "heavyslots"), KEPT: "yes", DROPPED: undefined },
    prefix,
    script: under.script,
    writeRefusals: [],
    readings: { free: "50", load: "1.0", kib: 50 * 1_048_576, calm: false, ps: undefined, psStatus: 0, processes: [], listed: true, listStatus: 0, controls: [1, SELF], self: "node", size: "10\n17179869184\n" },
    queries: [],
    timeouts: [],
    identifyTimeouts: [],
    started: new Map([
      [SELF, "Sun Nov 29 9:00:00 2026"],
      [CHILD, "Sun Nov 29 9:00:05 2026"],
    ]),
    err: [],
    out: [],
    commands: [],
    tools: [],
    steps: [],
    unread: new Set(),
    onIdentify: new Map(),
    pauses: [],
    sleeps: [],
    timerless: false,
    signal: undefined,
    end: () => undefined,
    childPid: CHILD,
    kept: [],
    more: undefined,
    asked: [],
    hooks,
    io: {
      get env() {
        return fake.env;
      },
      pid: SELF,
      // This user, the owner of the test's real directories.
      uid: process.getuid?.() ?? -1,
      get home() {
        return fake.home;
      },
      // No race pause but where a test sets one.
      racePauseMs: 0,
      platform: "darwin",
      host: "host one",
      cwd: dir,
      now: () => clock,
      sleep: (ms, wake) => {
        if (fake.timerless) {
          // A timer that never fires: the sleep ends at its wake alone, or never.
          fake.sleeps.push(ms);
          return wake.woken() ? Promise.resolve() : new Promise<void>((done) => {
            wake.listen(done);
          });
        }
        fake.sleeps.push(ms);
        clock += ms;
        const step = fake.steps[Math.min(sleeps, fake.steps.length - 1)];
        sleeps += 1;
        if (sleeps > 200) {
          return Promise.reject(new Error("the run never ended"));
        }
        step?.();
        return Promise.resolve();
      },
      query: (command, args, timeoutMs) => {
        // Each command answers only to the exact arguments the lock gives it.
        const asked = JSON.stringify([command, ...args]);
        fake.queries.push([command, ...args].join(" "));
        fake.timeouts.push(`${[command, ...args].join(" ")} @ ${timeoutMs === undefined ? "none" : String(timeoutMs)}`);
        if (asked === JSON.stringify(["/usr/bin/env", "LC_ALL=C", "/usr/bin/memory_pressure"])) {
          return { status: 0, stdout: `System-wide memory free percentage: ${fake.readings.free}%\n`, stderr: "" };
        }
        if (asked === JSON.stringify(["/usr/bin/env", "LC_ALL=C", "/usr/sbin/sysctl", "-n", "vm.loadavg"])) {
          return { status: 0, stdout: `{ ${fake.readings.load} 1.00 1.00 }\n`, stderr: "" };
        }
        if (asked === JSON.stringify(["/usr/bin/env", "LC_ALL=C", "/bin/df", "-k", "/"])) {
          return { status: 0, stdout: `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s1 100000000 1 ${String(fake.readings.kib)} 1% /\n`, stderr: "" };
        }
        if (asked === JSON.stringify(["/usr/bin/env", "LC_ALL=C", "/usr/sbin/sysctl", "-n", "hw.ncpu", "hw.memsize"])) {
          return fake.readings.size === undefined ? NOT_STARTED : { status: 0, stdout: fake.readings.size, stderr: "" };
        }
        if (asked === JSON.stringify(LIST_ARGS)) {
          const controls = fake.readings.controls.map((pid) => (pid === 1 ? "    1     0 /sbin/launchd" : `${String(pid).padStart(5)}     1 ${fake.readings.self}`));
          const lines = [...controls, ...(fake.readings.calm ? [`${String(CALM_PID).padStart(5)}     1 /Applications/calmtest.app/Contents/MacOS/calmtest`] : []), ...fake.readings.processes];
          return fake.readings.listed ? { status: fake.readings.listStatus, stdout: lines.map((one) => `${one}\n`).join(""), stderr: "" } : NOT_STARTED;
        }
        if (asked === JSON.stringify(SHARES_ARGS)) {
          return fake.readings.ps === undefined ? NOT_STARTED : { status: fake.readings.psStatus, stdout: fake.readings.ps, stderr: "" };
        }
        fake.asked.push([command, ...args].join(" "));
        return fake.more?.(command, args) ?? NOT_STARTED;
      },
      alive: (pid) => fake.started.has(pid),
      identify: (pid, timeoutMs) => {
        fake.identifyTimeouts.push(timeoutMs);
        if (pid === undefined) {
          return { kind: "none" };
        }
        fake.onIdentify.get(pid)?.();
        if (fake.unread.has(pid)) {
          return { kind: "unread", why: "spawnSync ps EAGAIN" };
        }
        const started = fake.started.get(pid);
        return started === undefined ? { kind: "none" } : { kind: "found", child: { pid, started } };
      },
      // A pause takes a step too, as a sleep does: the machine changes while the run waits.
      pause: (ms) => {
        fake.pauses.push(ms);
        clock += ms;
        const step = fake.steps[Math.min(sleeps, fake.steps.length - 1)];
        sleeps += 1;
        if (sleeps > 200) {
          return Promise.reject(new Error("the run never ended"));
        }
        step?.();
        return Promise.resolve();
      },
      start: (command, args, env, tool): Started => {
        fake.commands.push({ command: [command, ...args], held: env[`${prefix}HELD`] });
        fake.tools.push(tool);
        if (fake.childPid === undefined) {
          return { pid: undefined, ended: Promise.resolve(127) };
        }
        return {
          pid: fake.childPid,
          ended: new Promise((done) => {
            fake.end = done;
          }),
        };
      },
      onSignal: (handler) => {
        fake.signal = handler;
      },
      token: () => "tok-en-1",
      write: (fd, text) => {
        const refusal = fake.writeRefusals.shift();
        if (refusal !== undefined) {
          throw refusal;
        }
        writeSync(fd, text);
      },
      keep: (keeper) => {
        fake.kept.push(keeper);
      },
      err: (text) => {
        fake.err.push(oneSafeLine(text));
      },
      out: (text) => {
        fake.out.push(text);
      },
    },
  };
  return fake;
}

/** A fake machine whose lock waits on the calm process, `calmtest`. */
export function calmed(): Machine {
  const fake = machine();
  fake.env[`${fake.prefix}CALM_PROCESS`] = "calmtest";
  return fake;
}

/**
 * Runs `args` on `m` with its hooks, ending its command with `code` as soon as it starts; the run's clock `ahead` ms past
 * the fake machine's (a ticket's arrival must be a time the store accepts, at least 0).
 */
export async function runs(fake: Machine, args: readonly string[], code = 0, ahead = 0): Promise<number> {
  const start = fake.io.start;
  const io: RunIo = {
    ...fake.io,
    env: fake.env,
    now: () => fake.io.now() + ahead,
    start: (command, rest, env, tool) => {
      const started = start(command, rest, env, tool);
      fake.end(code);
      return started;
    },
  };
  return run([fake.script, ...args], io, fake.hooks);
}

/** The log's events, by name. */
export function events(fake: Machine): string[] {
  return existsSync(join(fake.state, "log.jsonl"))
    ? readFileSync(join(fake.state, "log.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => {
          const value: unknown = JSON.parse(line);
          return typeof value === "object" && value !== null && "event" in value ? String(value.event) : "no event";
        })
    : [];
}

/** The kinds and words of the waits the log of `fake` holds, in order. */
export function waits(fake: Machine): (readonly [unknown, unknown])[] {
  return readFileSync(join(fake.state, "log.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line): unknown => JSON.parse(line))
    .filter((record): record is Record<string, unknown> => typeof record === "object" && record !== null && "event" in record && record.event === "waiting")
    .map((record) => [record["kind"], record["why"]] as const);
}

/** A waiting ticket of another process on this host. */
export function foreign(id: string, pid: number, runClass: Ticket["runClass"], fields: Partial<Ticket> = {}): Ticket {
  return { id, session: "other", runClass, enqueuedAt: 4_000_000, waiter: { host: "host one", pid, started: `start ${String(pid)}` }, ...fields };
}

/** Puts `ticket` in the store's queue. */
export function queued(fake: Machine, ticket: Ticket): void {
  mkdirSync(join(fake.state, "queue"), { recursive: true });
  writeFileSync(join(fake.state, "queue", `${ticket.id}.json`), JSON.stringify(ticket));
}
/** The clock a fresh fake machine starts at, in ms. */
export const START = 5_000_000;

/** A fresh directory by its real path (macOS's temporary directory is behind a link, and a sweep compares real paths). */
export function realDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** The lock log's events, whole. */
export function logged(fake: Machine): Record<string, unknown>[] {
  return events(fake).length === 0
    ? []
    : readFileSync(join(fake.state, "log.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => {
          const value: unknown = JSON.parse(line);
          return typeof value === "object" && value !== null ? { ...value } : {};
        });
}
