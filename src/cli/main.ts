/**
 * The lock's entry as a tested function: `main` wires a process (`Process`, the real one in `bin.ts`, fakes in the
 * tests) to `run` under a policy, and fails closed. Any error before the command starts is one line and exit 2, the
 * command not run; one after it started, 1 (`lastResort`). A command that cannot be started gives 126, one not found
 * 127, as a shell gives them (`startRefusal`), whether the spawn throws or reports it. A closed standard output is no
 * error, and a keeper that cannot be left is said in one line, the reservation kept.
 */

import type { SpawnOptions } from "node:child_process";
import type { EventEmitter } from "node:events";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { escaped, wordsOf } from "../escaped.ts";
import { CAUSE_SHOWN, lastResort } from "./fatal.ts";
import type { Reading } from "../lock/child.ts";
import { keeperArgs } from "../lock/keeper.ts";
import { run, startRefusal, type Hooks, type Query, type RunIo } from "../lock/run.ts";
import { PAUSE_ROOM_MS } from "../lock/places.ts";
import { KEYS, loadSettings, passwdHome } from "../lock/settings.ts";
import { sleepOrWake, type After } from "../lock/sleep.ts";

/**
 * The version a package manifest's text `text` holds: its `version`, a string.
 * @throws {Error} when the text is no JSON object holding a string `version`, naming what it found.
 */
export function manifestVersion(text: string): string {
  const manifest: unknown = JSON.parse(text);
  const version: unknown = typeof manifest === "object" && manifest !== null && "version" in manifest ? manifest.version : undefined;
  if (typeof version !== "string") {
    throw new Error(`the package's manifest holds no version string (found: ${escaped(String(version), 80)})`);
  }
  return version;
}

/** The signals a run answers, each ending it as 128 plus its number. */
export const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * The signals passed on to a command while it runs: `TERM` and `HUP`, which a timeout, `kill` or a CI's cancel send to
 * one pid. Never `INT`: Ctrl-C in a terminal already signals the whole foreground job, the command included, and a
 * second copy reads to many tools as a second Ctrl-C, a forced stop.
 */
export const PASSED_ON: readonly (typeof SIGNALS)[number][] = ["SIGTERM", "SIGHUP"];

/**
 * A reservation's keeper's entry, beside this module and of its own kind (`keeper.ts` from the sources, `keeper.js`
 * from the built package, which ships no `.ts`), run by this process's own Node, detached (`keep`).
 */
export const KEEPER = fileURLToPath(new URL(`keeper${extname(fileURLToPath(import.meta.url))}`, import.meta.url));

/**
 * The keeper's whole environment: only the system's directories on its PATH and the C locale, so that nothing of the
 * caller's environment reaches it (`NODE_OPTIONS`, which would load code into it, among others); every program it runs
 * it names by its absolute path, as every reading of the lock does.
 */
export const KEEPER_ENV: Readonly<Record<string, string>> = { PATH: "/usr/bin:/bin", LC_ALL: "C" };

/**
 * The part of a started child the entry uses: its pid, its first error and its exit, and letting it go. Node's
 * `ChildProcess` is one; so is a test's `EventEmitter`, whose `once` returns itself rather than a `ChildProcess`.
 */
export interface Spawned {
  /** Its pid, absent or `undefined` when it could not be started (Node's `ChildProcess` declares it optional). */
  readonly pid?: number | undefined;
  /** Calls `listener` at its first error. */
  once(event: "error", listener: (error: Error) => void): unknown;
  /** Calls `listener` when it exits, with its code or the signal that ended it. */
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  /** Lets the entry exit without waiting for it. */
  unref(): unknown;
  /** Sends it `signal`. */
  kill(signal: NodeJS.Signals): unknown;
}

/** A stream the entry writes to: standard output or error. */
export interface Output extends Pick<EventEmitter, "on"> {
  /** Writes `text`. */
  readonly write: (text: string) => unknown;
}

/** The process the entry runs in: the real one in `bin.ts`, fakes in the tests. */
export interface Process {
  /** The command line after the program and its script: the entry's name as the launcher gives it, then the words. */
  readonly argv: readonly string[];
  /** The environment. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** This process's pid. */
  readonly pid: number;
  /** This user's id, -1 where the system gives none. */
  readonly uid: number;
  /** This user's entry in the system's user database (Node's `userInfo`), which throws where there is none: its home is every `~/` path's, never `$HOME`. */
  readonly userInfo: () => { readonly homedir: string };
  /** The platform, as Node names it. */
  readonly platform: string;
  /** The package's version (`manifestVersion` of its manifest), read only when asked; it throws when it cannot be read. */
  readonly version: () => string;
  /** The Node program this process runs in, which runs the keeper too. */
  readonly execPath: string;
  /** The host's name. */
  readonly host: string;
  /** The working directory. */
  readonly cwd: string;
  /** The clock, in ms. */
  readonly now: () => number;
  /** Calls `done` after `ms`; the function it gives cancels it. */
  readonly after: After;
  /** `kill(pid, 0)`: throws as the system refuses it. */
  readonly probe: (pid: number) => void;
  /** Starts `command` with `args`. */
  readonly spawn: (command: string, args: readonly string[], options: SpawnOptions) => Spawned;
  /** Reads a process's identity. */
  readonly identify: (pid: number, timeoutMs: number) => Reading;
  /** Runs a reading of the machine to its end. */
  readonly query: Query;
  /** Runs `handler` at each delivery of `signal`. */
  readonly on: (signal: (typeof SIGNALS)[number], handler: () => void) => void;
  /** The number of `signal`. */
  readonly signalNumber: (signal: NodeJS.Signals) => number;
  /** A fresh unique token. */
  readonly token: () => string;
  /** Standard output. */
  readonly stdout: Output;
  /** Standard error. */
  readonly stderr: Output;
}

/** The policy the entry runs under: the hooks, the settings file, and how the launcher's own variables are read. */
export interface Policy {
  /** The hooks of `run`. */
  readonly hooks: Hooks;
  /** The settings file of this entry, if any. */
  readonly settingsFile: string | undefined;
  /**
   * The environment the run sees and its race pause in ms (from 0 to `PAUSE_ROOM_MS`, the room the places leave it, `main`
   * refusing any other before the run starts), or the one line refusing a launcher's variable.
   */
  readonly wire: (env: Readonly<Record<string, string | undefined>>) => { readonly env: Readonly<Record<string, string | undefined>>; readonly racePauseMs: number } | { readonly error: string };
}

/** Whether a process of `pid` lives through `probe`: `kill -0`, a process of another user counting as alive. */
export function alive(pid: number, probe: Process["probe"]): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    probe(pid);
  } catch (error: unknown) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
  return true;
}

/** The settings' name under the entry's settings, for a fatal line: the default when they cannot be read. */
function nameOf(proc: Process, policy: Policy): string {
  try {
    const loaded = loadSettings(proc.env, passwdHome(proc.userInfo), policy.settingsFile);
    return "settings" in loaded ? loaded.settings.name : KEYS.name.fallback;
  } catch {
    return KEYS.name.fallback;
  }
}

/** Whether `error` is a write to a pipe its reader closed. */
function closedPipe(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EPIPE";
}

/**
 * The run's world on the process `proc`, the race pause `racePauseMs` and the environment `env`; `onStart` is told of a
 * command's start, and `name` gives the settings' name a line of its own says.
 */
export function ioOf(proc: Process, env: RunIo["env"], racePauseMs: number, onStart: () => void, name: () => string): RunIo {
  const signalled = (signal: NodeJS.Signals): number => 128 + proc.signalNumber(signal);
  /** The command while it runs, which `PASSED_ON` signals reach; none before its start or after its end. */
  let running: Spawned | undefined;
  return {
    env,
    racePauseMs,
    pid: proc.pid,
    uid: proc.uid,
    home: passwdHome(proc.userInfo),
    platform: proc.platform,
    version: proc.version,
    host: proc.host,
    cwd: proc.cwd,
    now: proc.now,
    sleep: (ms, wake) => sleepOrWake(proc.after, ms, wake),
    query: proc.query,
    alive: (pid) => alive(pid, proc.probe),
    identify: (pid, timeoutMs) => (pid === undefined ? { kind: "none" } : proc.identify(pid, timeoutMs)),
    pause: async (ms) => {
      await new Promise<void>((done) => {
        proc.after(ms, done);
      });
    },
    start: (command, args, given, tool) => {
      let child: ReturnType<Process["spawn"]>;
      try {
        child = proc.spawn(command, [...args], { stdio: "inherit", env: given });
      } catch (error: unknown) {
        // Never started: refused as a shell refuses it, the command not run.
        const refused = startRefusal(tool, command, error instanceof Error ? error : { message: wordsOf(error) });
        proc.stderr.write(`${refused.line}\n`);
        return { pid: undefined, ended: Promise.resolve(refused.code) };
      }
      onStart();
      running = child;
      const ended = new Promise<number>((done) => {
        child.once("error", (error) => {
          running = undefined;
          const refused = startRefusal(tool, command, error);
          proc.stderr.write(`${refused.line}\n`);
          done(refused.code);
        });
        child.once("exit", (code, signal) => {
          running = undefined;
          done(signal === null ? (code ?? 1) : signalled(signal));
        });
      });
      return { pid: child.pid, ended };
    },
    onSignal: (handler) => {
      for (const signal of SIGNALS) {
        proc.on(signal, () => {
          if (PASSED_ON.includes(signal)) {
            running?.kill(signal);
          }
          handler(signalled(signal));
        });
      }
    },
    token: proc.token,
    keep: ({ entry, line, pid, started, until, pollMs, readTimeoutMs }) => {
      // Detached, its output closed, so that the caller's pipes end with this process: it outlives it.
      const keeper = proc.spawn(proc.execPath, [KEEPER, ...keeperArgs({ entry, line, child: { pid, started }, until, pollMs, readTimeoutMs })], { detached: true, stdio: "ignore", env: KEEPER_ENV });
      keeper.once("error", (error) => {
        proc.stderr.write(`${name()}: the reservation's keeper could not be left (${escaped(error.message, CAUSE_SHOWN)}): the reservation stays until a later run finds its process gone\n`);
      });
      keeper.unref();
    },
    err: (text) => {
      proc.stderr.write(text);
    },
    out: (text) => {
      proc.stdout.write(text);
    },
  };
}

/**
 * Runs the entry on `proc` under `policy`; its exit code. A closed standard output is ignored (`EPIPE`), so that
 * `--help | head` exits 0; every failure is one line (`lastResort`), under the settings' name when they can be read.
 */
export async function main(proc: Process, policy: Policy): Promise<number> {
  proc.stdout.on("error", (error: unknown) => {
    if (!closedPipe(error)) {
      proc.stderr.write(lastResort(nameOf(proc, policy), error, false));
    }
  });
  const phase = { started: false };
  try {
    const wired = policy.wire(proc.env);
    if ("error" in wired) {
      proc.stderr.write(`${wired.error}\n`);
      return 2;
    }
    if (!(wired.racePauseMs >= 0 && wired.racePauseMs <= PAUSE_ROOM_MS)) {
      proc.stderr.write(`error: ${nameOf(proc, policy)}: the race pause ${String(wired.racePauseMs)} ms is not a number of ms from 0 to ${String(PAUSE_ROOM_MS)}, the room the places leave it; the command was not run\n`);
      return 2;
    }
    return await run(proc.argv, ioOf(
      proc,
      wired.env,
      wired.racePauseMs,
      () => {
        phase.started = true;
      },
      () => nameOf(proc, policy),
    ), policy.hooks, policy.settingsFile);
  } catch (error: unknown) {
    proc.stderr.write(lastResort(nameOf(proc, policy), error, phase.started));
    return phase.started ? 1 : 2;
  }
}
