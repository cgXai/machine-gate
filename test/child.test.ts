import { spawn, spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { identify, listingOf, lives, PID_MOST, pidMost, ps, psCall, type Listing } from "../src/lock/child.ts";
import { READ_TIMEOUT_MS } from "../src/lock/query.ts";

/** A `ps` stand-in that lists `answers[pid]`, nothing for any other pid. */
function listing(answers: Readonly<Record<number, string>>): (pid: number, timeoutMs: number) => Listing {
  return (pid) => ({ kind: "listed", out: answers[pid] ?? "" });
}

/** A `ps` that cannot run, as when the system refuses a new process. */
const unread = (): Listing => ({ kind: "unread", why: "spawnSync ps EAGAIN" });

describe("identify and lives", () => {
  it("name a process by its pid and its start time, the spaces of ps's columns collapsed", () => {
    const list = listing({ 41: "Sun Nov 29  9:05:01 2026\n" });
    expect(identify(41, 2500, list)).toStrictEqual({ kind: "found", child: { pid: 41, started: "Sun Nov 29 9:05:01 2026" } });
    expect(lives({ pid: 41, started: "Sun Nov 29 9:05:01 2026" }, 2500, list)).toBe(true);
  });

  it("tell a reused pid, a gone process and an empty answer from the child", () => {
    const list = listing({ 41: "Sun Nov 29 15:00:00 2026\n", 42: "  \n" });
    expect(lives({ pid: 41, started: "Sun Nov 29 9:05:01 2026" }, 2500, list)).toBe(false);
    expect(lives({ pid: 43, started: "Sun Nov 29 9:05:01 2026" }, 2500, list)).toBe(false);
    expect(identify(42, 2500, list)).toStrictEqual({ kind: "none" });
    expect(identify(43, 2500, list)).toStrictEqual({ kind: "none" });
  });

  it("give ps the time they are passed, each call", () => {
    const asked: (readonly [number, number])[] = [];
    const recording = (pid: number, timeoutMs: number): Listing => {
      asked.push([pid, timeoutMs]);
      return { kind: "listed", out: "Sun Nov 29 9:05:01 2026\n" };
    };
    identify(41, 2500, recording);
    lives({ pid: 42, started: "Sun Nov 29 9:05:01 2026" }, 30_000, recording);
    expect(asked).toStrictEqual([[41, 2500], [42, 30_000]]);
  });

  it("count a process as living when ps cannot run, so that no place is freed on a reading not made", () => {
    expect(identify(41, 2500, unread)).toStrictEqual({ kind: "unread", why: "spawnSync ps EAGAIN" });
    expect(lives({ pid: 41, started: "Sun Nov 29 9:05:01 2026" }, 2500, unread)).toBe(true);
  });

  it("read a finished ps: its start time at status 0, none listed at 1, unread at any other end", () => {
    expect(listingOf({ status: 0, stdout: "Sun Nov 29 9:05:01 2026\n", stderr: "" }, 2500)).toStrictEqual({ kind: "listed", out: "Sun Nov 29 9:05:01 2026\n" });
    expect(listingOf({ status: 1, stdout: "", stderr: "" }, 2500)).toStrictEqual({ kind: "listed", out: "" });
    expect(listingOf({ status: 1, stdout: "Sun Nov 29 9:05:01 2026\n", stderr: "" }, 2500)).toStrictEqual({ kind: "listed", out: "" });
    expect(listingOf({ error: new Error("spawnSync ps EAGAIN"), status: null, stdout: "", stderr: "" }, 2500)).toStrictEqual({ kind: "unread", why: "spawnSync ps EAGAIN" });
    expect(listingOf({ status: null, signal: "SIGKILL", stdout: "", stderr: "" }, 2500)).toStrictEqual({ kind: "unread", why: "ps ended by SIGKILL" });
    expect(listingOf({ status: 2, stdout: "", stderr: "" }, 2500)).toStrictEqual({ kind: "unread", why: "ps exited 2" });
  });

  it("read a ps that did not answer in its time as unread, said so apart from one that could not start", () => {
    const timedOut = Object.assign(new Error("spawnSync /bin/ps ETIMEDOUT"), { code: "ETIMEDOUT" });
    const refused = Object.assign(new Error("spawnSync /bin/ps EAGAIN"), { code: "EAGAIN" });
    expect([listingOf({ error: timedOut, status: null, signal: "SIGKILL", stdout: "", stderr: "" }, 2500), listingOf({ error: refused, status: null, stdout: "", stderr: "" }, 2500)]).toStrictEqual([
      { kind: "unread", why: "ps did not answer in 2.5 s" },
      { kind: "unread", why: "spawnSync /bin/ps EAGAIN" },
    ]);
  });

  it("read ps's own error as unread, though it exits 1 as for none listed", () => {
    expect(listingOf({ status: 1, stdout: "", stderr: "" }, 2500)).toStrictEqual({ kind: "listed", out: "" });
    expect(listingOf({ status: 1, stdout: "", stderr: "ps: Invalid process id: abc\n" }, 2500)).toStrictEqual({ kind: "unread", why: "ps exited 1: ps: Invalid process id: abc" });
    expect(listingOf({ status: 1, stdout: "", stderr: `ps: sysctl failed\nsecond line ${"x".repeat(300)}` }, 2500)).toStrictEqual({ kind: "unread", why: `ps exited 1: ps: sysctl failed\\u000asecond line ${"x".repeat(170)}…` });
    expect(listingOf({ status: 1, stdout: "", stderr: `ps: ${"y".repeat(300)}` }, 2500)).toStrictEqual({ kind: "unread", why: `ps exited 1: ps: ${"y".repeat(196)}…` });
    // An error whose first line is empty, or that drives the terminal, is still an error, said escaped.
    expect(listingOf({ status: 1, stdout: "", stderr: "\nps: \u001b[2Jwiped\rforged\n" }, 2500)).toStrictEqual({ kind: "unread", why: "ps exited 1: \\u000aps: \\u001b[2Jwiped\\u000dforged" });
    expect(listingOf({ status: 0, stdout: "Sun Nov 29 9:05:01 2026\n", stderr: "ps: a warning\n" }, 2500)).toStrictEqual({ kind: "listed", out: "Sun Nov 29 9:05:01 2026\n" });
  });

  it("read the real ps's own error as unread, not as no process", () => {
    const failing = spawnSync("ps", ["-o", "lstart=", "-p", "not-a-pid"], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
    expect(failing.status).toBe(1);
    // Asserted whole: the error as this test's own run of ps gave it, trailing newline dropped.
    expect(failing.stderr).not.toBe("");
    expect(listingOf(failing, 2500)).toStrictEqual({ kind: "unread", why: `ps exited 1: ${failing.stderr.trimEnd().slice(0, 200).replaceAll("\n", "\\u000a")}` });
  });

  it("refuse a pid that names no single process, without asking ps", () => {
    const asked: number[] = [];
    const list = (pid: number): Listing => {
      asked.push(pid);
      return { kind: "listed", out: "Sun Nov 29 15:00:00 2026" };
    };
    const none = { kind: "none" };
    // Above macOS's largest pid too, which its ps refuses with an error line (read unread, so alive): never asked.
    expect([0, -1, 1.5, Number.NaN, 100_000, 2 ** 31 - 1, 2 ** 31, 2 ** 53].map((pid) => identify(pid, 2500, list))).toStrictEqual([none, none, none, none, none, none, none, none]);
    expect(asked).toStrictEqual([]);
    expect(identify(1, 2500, list)).toStrictEqual({ kind: "found", child: { pid: 1, started: "Sun Nov 29 15:00:00 2026" } });
    expect(identify(99_999, 2500, list)).toStrictEqual({ kind: "found", child: { pid: 99_999, started: "Sun Nov 29 15:00:00 2026" } });
    expect([asked, PID_MOST]).toStrictEqual([[1, 99_999], 99_999]);
  });

  it("bound the pid by each system's largest: macOS's 99999, Linux's 4194303, else pid_t's", () => {
    expect([pidMost("darwin"), pidMost("linux"), pidMost("freebsd")]).toStrictEqual([99_999, 4_194_303, 2 ** 31 - 1]);
    const asked: number[] = [];
    const list = (pid: number): Listing => {
      asked.push(pid);
      return { kind: "listed", out: "Sun Nov 29 15:00:00 2026" };
    };
    // On Linux a pid above macOS's largest is a live waiter's, asked; one past the kernel's limit is none, never asked.
    const linux = pidMost("linux");
    expect([100_000, 4_194_303, 4_194_304].map((pid) => identify(pid, 2500, list, linux).kind)).toStrictEqual(["found", "found", "none"]);
    expect(asked).toStrictEqual([100_000, 4_194_303]);
  });
});

describe("ps", () => {
  it("runs /bin/ps by its absolute path, in the C locale and UTC, given the time it is passed and killed past it", () => {
    expect(psCall(41, 2500)).toStrictEqual(["/bin/ps", ["-o", "lstart=", "-o", "stat=", "-p", "41"], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, timeout: 2500, killSignal: "SIGKILL" }]);
  });

  it("reads a process stopped by its state's T, its start time apart, and no other state or none as stopped", () => {
    const list = (out: string) => (): Listing => ({ kind: "listed", out });
    const start = "Thu Dec 31 08:50:12 2026";
    const read = (out: string): ReturnType<typeof identify> => identify(41, 2500, list(out));
    const found = { kind: "found", child: { pid: 41, started: start } } as const;
    expect([`${start}     TN  \n`, `${start} T+\n`, `${start} T\n`].map(read)).toStrictEqual([0, 1, 2].map(() => ({ ...found, stopped: true })));
    // Running, sleeping, waiting, a state it does not know, and none at all: not stopped.
    expect([`${start}     SN  \n`, `${start} Ss\n`, `${start} R\n`, `${start} U\n`, `${start} ?\n`, `${start} tN\n`, `${start}\n`].map(read)).toStrictEqual([0, 1, 2, 3, 4, 5, 6].map(() => found));
  });

  it("reads a real process stopped while it is, and running again once continued", async () => {
    const child = spawn("sleep", ["30"]);
    const ended = new Promise((done) => child.once("exit", done));
    const pid = child.pid ?? 0;
    /**
     * The readings until one shows `stopped` as wanted, at most 2000: a signal lands within a few readings. A reading
     * that is not this child's (none, unread, or a start time not of `ps`'s `lstart` form) ends them at once with 0, so
     * that a listing gone wrong fails the test at its first reading, never after 2000 slow ones.
     */
    const until = (wanted: boolean): number => {
      for (let tries = 1; tries <= 2000; tries += 1) {
        const seen = identify(pid, READ_TIMEOUT_MS);
        if (seen.kind !== "found" || !/^[A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d{1,2}:\d{2}:\d{2} \d{4}$/u.test(seen.child.started)) {
          return 0;
        }
        if ((seen.stopped === true) === wanted) {
          return tries;
        }
      }
      return 0;
    };
    let stopped: number;
    let running: number;
    try {
      process.kill(pid, "SIGSTOP");
      stopped = until(true);
      process.kill(pid, "SIGCONT");
      running = until(false);
    } finally {
      child.kill("SIGKILL");
      await ended;
    }
    expect([stopped > 0, running > 0]).toStrictEqual([true, true]);
  });

  it("reads a live process's start time, and nothing once it has ended", async () => {
    const child = spawn("sleep", ["30"]);
    const ended = new Promise((done) => child.once("exit", done));
    const pid = child.pid ?? 0;
    // Assigned in the try alone: a throw there ends the test after the child is killed.
    let seen: ReturnType<typeof identify>;
    let livedThen: boolean;
    try {
      seen = identify(pid, READ_TIMEOUT_MS);
      livedThen = seen.kind === "found" && lives(seen.child, READ_TIMEOUT_MS);
    } finally {
      // Killed whatever the reading did, so that no failing test or mutant leaves it running.
      child.kill("SIGKILL");
      await ended;
    }
    const found = seen.kind === "found" ? seen.child : undefined;
    expect(found?.pid).toBe(pid);
    expect(found?.started).toMatch(/^[A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d{1,2}:\d{2}:\d{2} \d{4}$/u);
    expect(livedThen).toBe(true);
    expect(ps(pid, READ_TIMEOUT_MS)).toStrictEqual({ kind: "listed", out: "" });
    expect(found !== undefined && lives(found, READ_TIMEOUT_MS)).toBe(false);
  });

  it("reads the same start time whatever the caller's time zone alone, the locale kept", () => {
    const plain = (env: NodeJS.ProcessEnv): string => spawnSync("ps", ["-o", "lstart=", "-p", String(process.pid)], { encoding: "utf8", env }).stdout.trim().replace(/\s+/gu, " ");
    const reference = plain({ ...process.env, LC_ALL: "C", TZ: "UTC" });
    try {
      vi.stubEnv("LC_ALL", "C");
      vi.stubEnv("LANG", "C");
      vi.stubEnv("TZ", "Asia/Tokyo");
      // The emulation is in force: a plain ps of this environment says the time otherwise.
      expect(plain(process.env)).not.toBe(reference);
      expect(identify(process.pid, READ_TIMEOUT_MS)).toStrictEqual({ kind: "found", child: { pid: process.pid, started: reference } });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reads the same start time whatever the caller's locale alone, the time zone kept", () => {
    const plain = (env: NodeJS.ProcessEnv): string => spawnSync("ps", ["-o", "lstart=", "-p", String(process.pid)], { encoding: "utf8", env }).stdout.trim().replace(/\s+/gu, " ");
    const reference = plain({ ...process.env, LC_ALL: "C", TZ: "UTC" });
    try {
      vi.stubEnv("LC_ALL", "fr_FR.UTF-8");
      vi.stubEnv("LANG", "fr_FR.UTF-8");
      vi.stubEnv("TZ", "UTC");
      // The locale is in force on its own: a plain ps of this environment names the day and month in French
      // (macOS ships fr_FR; a host without it would fail here rather than pass without proving the locale). Its
      // spelling varies with the system's locale data, `jeu.` on macOS 26 and `Jeu` on macOS 10.15.4 (seen
      // 2026-12-31), so the day is compared as a word, lower case and without its point; the C locale's `Thu` is no
      // such word.
      const french: Readonly<Record<string, string>> = { Mon: "lun", Tue: "mar", Wed: "mer", Thu: "jeu", Fri: "ven", Sat: "sam", Sun: "dim" };
      expect(plain(process.env).split(" ")[0]?.toLowerCase().replace(/\.$/u, "")).toBe(french[String(reference.split(" ")[0])]);
      expect(identify(process.pid, READ_TIMEOUT_MS)).toStrictEqual({ kind: "found", child: { pid: process.pid, started: reference } });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
