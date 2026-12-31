/**
 * A run's child as the lock knows it: its process id and its start time, read from `ps`, so that a pid
 * the system gave again to another process is never taken for the child (the orphan rule: a place whose supervisor
 * crashed stays held while its child lives, and only a dead child frees it).
 */

import { escaped } from "../escaped.ts";
import { spawnSync } from "node:child_process";

/**
 * The largest pid a process can have on `platform`, so that a pid above it is read as no process, never asked: on
 * macOS, xnu's `PID_MAX` (99999, `bsd/sys/proc_internal.h`), above which its `ps` refuses with an error line ("process
 * id too large", exit 1), which reads unread and so alive, and a ticket or a place naming one would hold the lock for
 * good (observed 2026-12-24 on macOS 26.5.2 at 100000, 2^31 - 1 and 2^31, 99999 answered as no process; the probe is
 * kept with the series); on Linux, one below the kernel's `PID_MAX_LIMIT` (4194304 on 64 bits,
 * `include/linux/threads.h`), the most `kernel.pid_max` may be set to, since the kernel gives pids below `pid_max`
 * (from its source, not measured), so that no live waiter there is ever refused; elsewhere, `pid_t`'s 2^31 - 1.
 */
export function pidMost(platform: string): number {
  return platform === "darwin" ? 99_999 : platform === "linux" ? 4_194_303 : 2 ** 31 - 1;
}

/** The largest pid a process can have on this system (`pidMost`). */
export const PID_MOST = pidMost(process.platform);

/** A process, named so that a reused pid cannot pass for it. */
export interface Child {
  /** Its process id. */
  readonly pid: number;
  /** Its start time as `ps -o lstart=` writes it in the C locale and UTC, e.g. `Sun Nov 29 15:20:01 2026`. */
  readonly started: string;
}

/** What `ps` answered for one pid: its output (empty when it lists none), or that it could not run or answer in time, and why. */
export type Listing = { readonly kind: "listed"; readonly out: string } | { readonly kind: "unread"; readonly why: string };

/** Runs `ps` for one pid, given `timeoutMs` to answer. A seam for the tests. */
export type Ps = (pid: number, timeoutMs: number) => Listing;

/**
 * What a finished `ps` run says: status 0 its output, 1 with nothing on stderr none listed; any other end unread: no
 * process made, no answer within `timeoutMs`, the time it was given (said so), a signal, another status, or 1 with an error line, since
 * macOS's `ps` exits 1 for its own errors too, said bounded and
 * escaped (a first line empty, or one driving the terminal).
 */
export function listingOf(result: { readonly error?: Error; readonly status: number | null; readonly signal?: NodeJS.Signals | null; readonly stdout: string; readonly stderr: string }, timeoutMs: number): Listing {
  if (result.error !== undefined) {
    const timedOut = "code" in result.error && result.error.code === "ETIMEDOUT";
    return { kind: "unread", why: timedOut ? `ps did not answer in ${String(timeoutMs / 1000)} s` : result.error.message };
  }
  if (result.status === 0) {
    return { kind: "listed", out: result.stdout };
  }
  if (result.status === 1) {
    const said = result.stderr.trimEnd();
    return said === "" ? { kind: "listed", out: "" } : { kind: "unread", why: `ps exited 1: ${escaped(said, 200)}` };
  }
  return { kind: "unread", why: result.status === null ? `ps ended by ${String(result.signal)}` : `ps exited ${String(result.status)}` };
}

/** The time zone `ps` reads start times in, whatever the caller's: UTC. */
// Stryker disable next-line StringLiteral: an empty TZ also reads as UTC (POSIX tzset, on macOS and glibc alike), so emptying it changes no start time; equivalent.
const IN_UTC = "UTC";

/**
 * How the real `ps` is run for `pid`: `/bin/ps` by its absolute path, so that no other `ps` first on `PATH` answers, in
 * the C locale and UTC whatever the caller's, since runs started from shells of other locales or time zones compare
 * each other's start times (`lun. 30 nov.` against `Mon Nov 30`), given
 * `timeoutMs` (the settings' `read_timeout`) and killed past it, since the lock reads it while it holds a place or the store's mutex.
 */
export function psCall(pid: number, timeoutMs: number): readonly [string, readonly string[], { readonly encoding: "utf8"; readonly env: NodeJS.ProcessEnv; readonly timeout: number; readonly killSignal: "SIGKILL" }] {
  return ["/bin/ps", ["-o", "lstart=", "-o", "stat=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: IN_UTC }, timeout: timeoutMs, killSignal: "SIGKILL" }];
}

/** The real `ps`: the start time of `pid`, then its state, run as `psCall` says. */
export const ps: Ps = (pid, timeoutMs) => {
  const [command, args, options] = psCall(pid, timeoutMs);
  return listingOf(spawnSync(command, [...args], options), timeoutMs);
};

/**
 * A process looked up by its pid: found with its start time, and `stopped` when its state reads stopped (absent for
 * any other state or none); none; or unread when `ps` could not run or answer (one cause per absence).
 */
export type Reading = { readonly kind: "found"; readonly child: Child; readonly stopped?: true } | { readonly kind: "none" } | { readonly kind: "unread"; readonly why: string };

/** How many words `ps`'s `lstart` writes in the C locale (`Thu Dec 31 08:50:12 2026`): a word after them is the state. */
const START_WORDS = 5;

/** The process `pid`, read through `list`, given `timeoutMs` to answer; none, never asked, for a pid no process can have (above `most`, this system's `PID_MOST`). */
export function identify(pid: number, timeoutMs: number, list: Ps = ps, most = PID_MOST): Reading {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > most) {
    return { kind: "none" };
  }
  const listed = list(pid, timeoutMs);
  if (listed.kind === "unread") {
    return listed;
  }
  // The start time's words, then the state's one word (`T` and its flags when stopped, by a signal or job control).
  const words = listed.out.trim().split(/\s+/gu);
  const state = words.length > START_WORDS ? words.pop() : undefined;
  const started = words.join(" ");
  if (started === "") {
    return { kind: "none" };
  }
  return state?.startsWith("T") === true ? { kind: "found", child: { pid, started }, stopped: true } : { kind: "found", child: { pid, started } };
}

/**
 * Whether `reading` shows `child` alive: a process of its pid, started when it was. An unread reading counts as alive,
 * so that the lock fails closed and never frees a place or a ticket on a reading it could not make (a `ps` refused at a process limit would otherwise read a live holder as dead).
 */
export function livesBy(reading: Reading, child: Child): boolean {
  return reading.kind === "unread" || (reading.kind === "found" && reading.child.started === child.started);
}

/** Whether `child` still lives, read through `list` given `timeoutMs`; unread counts as alive (`livesBy`). */
export function lives(child: Child, timeoutMs: number, list: Ps = ps): boolean {
  return livesBy(identify(child.pid, timeoutMs, list), child);
}
