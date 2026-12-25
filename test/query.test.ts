import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { codeOf, failureSaid, OUTPUT_LIMIT, OUTPUT_SHOWN, query, READ_TIMEOUT_MS, readOf, SAID_SHOWN, readValue } from "../src/lock/query.ts";

/** What signalling `pid` with 0 gives: `alive`, or the system's code of its refusal (`ESRCH` once it is gone). */
function signalled(pid: number): unknown {
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error: unknown) {
    return error instanceof Error && "code" in error ? error.code : error;
  }
}

describe("query", () => {
  it("gives a reading 10 seconds by default, and at most 1 MiB of output", () => {
    expect([READ_TIMEOUT_MS, OUTPUT_LIMIT]).toStrictEqual([10_000, 1_048_576]);
  });

  it("gives a command's status, output and error output, whatever its status", () => {
    expect([query("/bin/sh", ["-c", "printf 'a b\\n'"]), query("/bin/sh", ["-c", "printf x; echo e >&2; exit 3"])]).toStrictEqual([
      { status: 0, stdout: "a b\n", stderr: "" },
      { status: 3, stdout: "x", stderr: "e\n" },
    ]);
  });

  it("names each way a command gives no status apart: not started, timed out, ended by a signal, too much output", () => {
    expect([
      query("/nonexistent/kiln-test-command", []),
      query("/bin/sleep", ["5"], 200),
      query("/bin/sh", ["-c", "kill -9 $$"]),
      query("/bin/sh", ["-c", `head -c ${String(OUTPUT_LIMIT + 1)} /dev/zero`]),
    ]).toStrictEqual([{ failed: "not started", code: "ENOENT" }, { failed: "timed out", ms: 200 }, { failed: "signalled", signal: "SIGKILL" }, { failed: "overflowed" }]);
  });

  it("kills a command that outlives its time, even one that ignores SIGTERM", () => {
    const dir = mkdtempSync(join(tmpdir(), "lock-query-"));
    try {
      const file = join(dir, "pid");
      expect(query("/bin/sh", ["-c", `trap '' TERM; echo $$ > '${file}'; while :; do sleep 0.05; done`], 300)).toStrictEqual({ failed: "timed out", ms: 300 });
      const pid = Number(readFileSync(file, "utf8").trim());
      expect(signalled(pid)).toBe("ESRCH");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("names a system error by its code, and an error that carries none by its message", () => {
    expect([codeOf(Object.assign(new Error("spawnSync x EAGAIN"), { code: "EAGAIN" })), codeOf(new Error("no code here")), codeOf(Object.assign(new Error("a number"), { code: 5 }))]).toStrictEqual(["EAGAIN", "no code here", "a number"]);
  });

  it("lets a command given no time take as long as it takes", () => {
    expect(query("/bin/sh", ["-c", "sleep 0.3; printf done"])).toStrictEqual({ status: 0, stdout: "done", stderr: "" });
  });

  it("says each failure in its own words, naming the command", () => {
    expect([
      failureSaid("ps", { failed: "not started", code: "EAGAIN" }),
      failureSaid("ps", { failed: "timed out", ms: 10_000 }),
      failureSaid("ps", { failed: "timed out", ms: 250 }),
      failureSaid("df", { failed: "signalled", signal: "SIGSEGV" }),
      failureSaid("ps", { failed: "overflowed" }),
    ]).toStrictEqual(["ps could not start (EAGAIN)", "ps did not answer in 10 s", "ps did not answer in 0.25 s", "df was ended by SIGSEGV", "ps printed over 1 MiB"]);
  });

  it("reads a value from a command that exited 0, and says why for every other answer", () => {
    /** A number as the whole output, or none. */
    const whole = (output: string): number | undefined => (/^[0-9]+\n$/u.test(output) ? Number(output) : undefined);
    expect([
      readOf("df", { status: 0, stdout: "42\n", stderr: "a warning\n" }, whole, "count"),
      readOf("df", { failed: "not started", code: "ENOENT" }, whole, "count"),
      readOf("df", { failed: "timed out", ms: 2500 }, whole, "count"),
      readOf("df", { failed: "signalled", signal: "SIGSEGV" }, whole, "count"),
      readOf("df", { failed: "overflowed" }, whole, "count"),
      readOf("df", { status: 1, stdout: "42\n", stderr: "" }, whole, "count"),
      readOf("df", { status: 2, stdout: "", stderr: "\n  \ndf: /: no such file\nsecond\n" }, whole, "count"),
      readOf("df", { status: 0, stdout: "", stderr: "" }, whole, "count"),
      readOf("df", { status: 0, stdout: "lots\n\n", stderr: "" }, whole, "count"),
    ]).toStrictEqual([
      { kind: "read", value: 42 },
      { kind: "unread", why: "df could not start (ENOENT)" },
      { kind: "unread", why: "df did not answer in 2.5 s" },
      { kind: "unread", why: "df was ended by SIGSEGV" },
      { kind: "unread", why: "df printed over 1 MiB" },
      { kind: "unread", why: "df exited 1" },
      { kind: "unread", why: "df exited 2: df: /: no such file" },
      { kind: "unread", why: "df printed no count ('')" },
      { kind: "unread", why: "df printed no count ('lots')" },
    ]);
  });

  it("says another program's words escaped and bounded, so that its cause stays one line", () => {
    const never = (): undefined => undefined;
    expect([
      readOf("df", { status: 3, stdout: "", stderr: `\u001b[2J${"e".repeat(300)}\n` }, never, "count"),
      readOf("df", { status: 0, stdout: `a\rb\n${"o".repeat(300)}`, stderr: "" }, never, "count"),
    ]).toStrictEqual([
      { kind: "unread", why: `df exited 3: \\u001b[2J${"e".repeat(SAID_SHOWN - 4)}…` },
      { kind: "unread", why: `df printed no count ('a\\u000db\\u000a${"o".repeat(OUTPUT_SHOWN - 4)}…')` },
    ]);
    expect([SAID_SHOWN, OUTPUT_SHOWN]).toStrictEqual([200, 80]);
  });

  it("gives a read value, and none for an unread one", () => {
    expect([readValue({ kind: "read", value: 0 }), readValue({ kind: "unread", why: "x" })]).toStrictEqual([0, undefined]);
  });
});
