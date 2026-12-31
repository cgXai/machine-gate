/**
 * The real query of the lock's readings (`run.ts`'s `Query`): a command run to its end, its status and its output, with
 * a bound on how long it may take: a command over its time is killed (SIGKILL) and read as one that did not answer, so
 * that a reading that hangs (a `ps` stuck on a process's arguments) holds the lock, its signals and the queue behind it
 * no longer than that bound. Review only: a command in an uninterruptible kernel wait, which SIGKILL cannot end, still
 * holds the call until the kernel releases it, since the call returns once its command has exited; no test can put a
 * command in such a wait. Every way a command gives no status is its own cause (`Failure`), said in its own words
 * (`failureSaid`), and a reading made of its answer keeps its cause too (`readOf`).
 */

import { escaped } from "../escaped.ts";
import { spawnSync } from "node:child_process";

/**
 * How long a reading the lock makes while a run may hold a place (the queries of `readings.ts` and of `disturbers.ts`) may
 * take, in ms. One guard reading took 0.03 to 0.05 s of wall time on one Mac under load (2026-12-20, the
 * README's measure guard section), so the bound leaves a margin of about 200 times; a poll makes its readings one after
 * another, so a hung command delays the poll, and the signals it answers, by at most this bound per reading, unless the
 * command cannot be killed (an uninterruptible kernel wait, above).
 */
export const READ_TIMEOUT_MS = 10_000;

/** The most output a reading may print, in bytes: Node's own default for `spawnSync`, named. */
export const OUTPUT_LIMIT = 1_048_576;

/**
 * Why a command gave no status: it could not start (the system's code, `ENOENT`, `EAGAIN`), it outlived its time (then
 * it was killed), a signal ended it, or it printed more than `OUTPUT_LIMIT`.
 */
export type Failure =
  | { readonly failed: "not started"; readonly code: string }
  | { readonly failed: "timed out"; readonly ms: number }
  | { readonly failed: "signalled"; readonly signal: string }
  | { readonly failed: "overflowed" };

/** What a command run for a reading gave: its status, output and error output when it exited, or why it did not (`Failure`). */
export type Answer = { readonly status: number; readonly stdout: string; readonly stderr: string } | Failure;

/** The code of a system error, `ENOENT`, or its message when it carries none as text. */
export function codeOf(error: Error): string {
  return "code" in error && typeof error.code === "string" ? error.code : error.message;
}

/**
 * Runs `command` with `args` and gives its status and output, or why it gave none (`Failure`). With no `timeoutMs`, it
 * may take as long as it takes; with one, a command over it is killed (SIGKILL: a hung reading holds nothing to clean
 * up, and one that ignores SIGTERM must still end).
 */
export function query(command: string, args: readonly string[], timeoutMs?: number): Answer {
  // A timeout of 0 is Node's "none".
  const limit = timeoutMs ?? 0;
  const result = spawnSync(command, [...args], { encoding: "utf8", timeout: limit, killSignal: "SIGKILL", maxBuffer: OUTPUT_LIMIT });
  if (result.error !== undefined) {
    const code = codeOf(result.error);
    if (code === "ETIMEDOUT") {
      return { failed: "timed out", ms: limit };
    }
    return code === "ENOBUFS" ? { failed: "overflowed" } : { failed: "not started", code };
  }
  return result.status === null ? { failed: "signalled", signal: String(result.signal) } : { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** What `failure` of the command `name` says, in its own words. */
export function failureSaid(name: string, failure: Failure): string {
  switch (failure.failed) {
    case "not started":
      return `${name} could not start (${failure.code})`;
    case "timed out":
      return `${name} did not answer in ${String(failure.ms / 1000)} s`;
    case "signalled":
      return `${name} was ended by ${failure.signal}`;
    case "overflowed":
      return `${name} printed over ${String(OUTPUT_LIMIT / 1_048_576)} MiB`;
  }
}

/** A value read from a command's answer, or why none was: one cause per absence, said in words. */
export type Read<T> = { readonly kind: "read"; readonly value: T } | { readonly kind: "unread"; readonly why: string };

/** What reads a value of type `T` in a command's output: the value, or `undefined` when the output holds none. */
export type Parser<T> = (output: string) => T | undefined;

/** How much of a command's own words a reading's cause shows, in characters: our choice, one line's worth. */
export const SAID_SHOWN = 200;

/** How much of an output a reading could not parse its cause shows, in characters: our choice, a line and its neighbours. */
export const OUTPUT_SHOWN = 80;

/**
 * The value `parse` reads in the output of `answer`, the command `name`'s; unread when the command gave no status
 * (`failureSaid`), exited with another status than 0 (said with its first error line, escaped and bounded), or printed
 * no `what` (said with its output, escaped and bounded), so that every unread reading says why.
 */
export function readOf<T>(name: string, answer: Answer, parse: Parser<T>, what: string): Read<T> {
  if (!("status" in answer)) {
    return { kind: "unread", why: failureSaid(name, answer) };
  }
  if (answer.status !== 0) {
    const line = answer.stderr.split("\n").find((one) => one.trim() !== "");
    return { kind: "unread", why: `${name} exited ${String(answer.status)}${line === undefined ? "" : `: ${escaped(line, SAID_SHOWN)}`}` };
  }
  const value = parse(answer.stdout);
  return value === undefined ? { kind: "unread", why: `${name} printed no ${what} ('${escaped(answer.stdout.trimEnd(), OUTPUT_SHOWN)}')` } : { kind: "read", value };
}

/** The value of `read`, `undefined` when it is unread. */
export function readValue<T>(read: Read<T>): T | undefined {
  return read.kind === "read" ? read.value : undefined;
}
