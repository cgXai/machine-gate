import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Reading } from "../src/lock/child.ts";
import { MAX_RESERVATION_S, reserveForm, instant, parseReserve, reservationLine, reserve, reservedBy, type ReserveIo } from "../src/lock/reservation.ts";
import { systemError } from "./system-error.ts";

/** The name an invented project's settings give the lock, which every message carries. */
const TOOL = "orchard-gate";

/** The directories made by the tests, removed after each: opened again first, since a test may close one. */
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A fresh lock path in a fresh directory. */
function lockPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "lock-reservation-"));
  dirs.push(dir);
  return join(dir, "lock");
}

/** 2026-12-07T01:30:00Z, in seconds. */
const FROM = 1_796_607_000;

/** The start time of the campaign's process. */
const STARTED = "Mon Dec 7 01:17:29 2026";

describe("the command line of a reservation", () => {
  it("is 4 hours at most", () => {
    expect(MAX_RESERVATION_S).toBe(14_400);
  });

  it("takes a pid and a duration in seconds, minutes or hours, up to 4 hours", () => {
    expect([["7", "1s"], ["7", "90s"], ["42", "1m"], ["42", "90m"], ["3", "1h"], ["3", "4h"], ["3", "240m"], ["3", "14400s"]].map(([pid = "", given = ""]) => parseReserve(TOOL, "p", ["--reserve", pid, "--for", given]))).toStrictEqual([
      { kind: "asked", pid: 7, seconds: 1 },
      { kind: "asked", pid: 7, seconds: 90 },
      { kind: "asked", pid: 42, seconds: 60 },
      { kind: "asked", pid: 42, seconds: 5400 },
      { kind: "asked", pid: 3, seconds: 3600 },
      { kind: "asked", pid: 3, seconds: 14_400 },
      { kind: "asked", pid: 3, seconds: 14_400 },
      { kind: "asked", pid: 3, seconds: 14_400 },
    ]);
  });

  it("refuses any other form, naming the one form", () => {
    for (const args of [[], ["--reserve"], ["--reserve", "7"], ["--reserve", "7", "--for"], ["--reserve", "7", "1h", "--for"], ["--reserve", "7", "--for", "1h", "true"], ["--light", "7", "--for", "1h"], ["--reserve", "7", "--fro", "1h"]]) {
      expect(parseReserve(TOOL, "p", args)).toStrictEqual({ kind: "refused", error: reserveForm(TOOL, "p") });
    }
    expect(reserveForm(TOOL, "p")).toBe("error: orchard-gate: --reserve takes a pid and a duration, as --reserve <pid> --for <duration> (see: p --help)");
  });

  it("refuses a pid that is not a positive whole number, quoted and escaped", () => {
    expect(["abc", "0", "-5", "07", "7a", "a7", "", "7\n8"].map((pid) => parseReserve(TOOL, "p", ["--reserve", pid, "--for", "1h"]))).toStrictEqual(
      ["abc", "0", "-5", "07", "7a", "a7", "", "7\\u000a8"].map((said) => ({ kind: "refused", error: `error: ${TOOL}: --reserve takes a process id, a positive whole number (given: '${said}') (see: p --help)` })),
    );
  });

  it("refuses a duration that is not a whole number of seconds, minutes or hours, quoted and escaped", () => {
    expect(["4x", "4", "0m", "1.5h", "h", "04h", " 4h", "4h ", "4H", "x4h", "4\th"].map((given) => parseReserve(TOOL, "p", ["--reserve", "7", "--for", given]))).toStrictEqual(
      ["4x", "4", "0m", "1.5h", "h", "04h", " 4h", "4h ", "4H", "x4h", "4\\u0009h"].map((said) => ({ kind: "refused", error: `error: ${TOOL}: --for takes a whole number of seconds, minutes or hours, as 90m or 4h (given: '${said}') (see: p --help)` })),
    );
  });

  it("refuses a duration past 4 hours, at one past the bound in each unit", () => {
    expect(["14401s", "241m", "5h", "99999999999999999999h"].map((given) => parseReserve(TOOL, "p", ["--reserve", "7", "--for", given]))).toStrictEqual(
      ["14401s", "241m", "5h", "99999999999999999999h"].map((given) => ({ kind: "refused", error: `error: ${TOOL}: a reservation lasts at most 4h (given: ${given}) (see: p --help)` })),
    );
  });
});

describe("the reservation's line", () => {
  it("writes its instants in UTC, ISO 8601, to the second", () => {
    expect([instant(FROM), instant(FROM + 14_400), instant(0)]).toStrictEqual(["2026-12-07T01:30:00Z", "2026-12-07T05:30:00Z", "1970-01-01T00:00:00Z"]);
    expect(reservationLine(FROM, FROM + 60, STARTED)).toBe("reserved from 2026-12-07T01:30:00Z until 2026-12-07T01:31:00Z by Mon Dec 7 01:17:29 2026");
  });

  it("is read back: its end and its pid's start time", () => {
    expect(reservedBy(reservationLine(FROM, FROM + 60, STARTED))).toStrictEqual({ until: FROM + 60, started: STARTED });
    expect(reservedBy("reserved from a until 2026-12-07T01:31:00Z by s")).toStrictEqual({ until: FROM + 60, started: "s" });
  });

  it("is no reservation for a measure's entry, or any line not in its form", () => {
    const end = "2026-12-07T01:31:00Z";
    for (const text of [
      undefined,
      "",
      STARTED,
      "reserved",
      `Reserved from x until ${end} by ${STARTED}`,
      `x reserved from x until ${end} by ${STARTED}`,
      `reserved from x until ${end}`,
      `reserved from x until ${end} by `,
      `reserved from x until ${end} by  ${STARTED}`,
      `reserved from  until ${end} by ${STARTED}`,
      `reserved from x until  by ${STARTED}`,
      `reserved from x until ${end} for ${STARTED}`,
      `reserved since x until ${end} by ${STARTED}`,
      `reserved from x till ${end} by ${STARTED}`,
      `reserved from x until ${end} by ${STARTED}\nmore`,
    ]) {
      expect(reservedBy(text)).toBeUndefined();
    }
  });

  it("ends at no instant when its end is none, so that it never holds", () => {
    expect([reservedBy(`reserved from x until tomorrow by ${STARTED}`)?.until, reservedBy(`reserved from x until 2026-13-45T01:31:00Z by ${STARTED}`)?.until]).toStrictEqual([Number.NaN, Number.NaN]);
  });
});

/** A reservation's io: the clock at `FROM` and some ms, the pids and their start times, what it kept and said. */
function machine(processes: ReadonlyMap<number, Reading>) {
  const said: string[] = [];
  const kept: Parameters<ReserveIo["keep"]>[0][] = [];
  const io: ReserveIo = {
    now: () => FROM * 1000 + 999,
    identify: (pid) => processes.get(pid) ?? { kind: "none" },
    keep: (keeper) => {
      kept.push(keeper);
    },
    err: (text) => {
      said.push(text);
    },
    uid: process.getuid?.() ?? -1,
  };
  return { said, kept, io };
}

describe("a reservation made", () => {
  it("writes the campaign's entry, leaves its keeper and says so, exit 0", () => {
    const lock = lockPath();
    const fake = machine(new Map([[42, { kind: "found", child: { pid: 42, started: STARTED } }]]));
    expect(reserve(TOOL, "p", ["--reserve", "42", "--for", "2h"], lock, 100, 5000, fake.io)).toBe(0);
    const line = `reserved from 2026-12-07T01:30:00Z until 2026-12-07T03:30:00Z by ${STARTED}`;
    expect(readFileSync(join(`${lock}.measure`, "42"), "utf8")).toBe(`${line}\n`);
    expect(readdirSync(`${lock}.measure`)).toStrictEqual(["42"]);
    expect(existsSync(`${lock}.reserving.100`)).toBe(false);
    expect(fake.kept).toStrictEqual([{ entry: join(`${lock}.measure`, "42"), line, pid: 42, started: STARTED, until: FROM + 7200, pollMs: 5000 }]);
    expect(fake.said).toStrictEqual(["orchard-gate: reserved for pid 42 from 2026-12-07T01:30:00Z until 2026-12-07T03:30:00Z\n"]);
  });

  it("refuses a room that is a link or a file and a link planted where it writes, exit 2, each target kept and nothing written", () => {
    const fake = machine(new Map([[42, { kind: "found", child: { pid: 42, started: STARTED } }]]));
    const roomLink = lockPath();
    const elsewhere = lockPath();
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, `${roomLink}.measure`);
    const roomFile = lockPath();
    writeFileSync(`${roomFile}.measure`, "notes");
    const planted = lockPath();
    const victim = lockPath();
    writeFileSync(victim, "mine");
    symlinkSync(victim, `${planted}.reserving.100`);
    const asked = ["--reserve", "42", "--for", "2h"];
    expect([reserve(TOOL, "p", asked, roomLink, 100, 5000, fake.io), reserve(TOOL, "p", asked, roomFile, 100, 5000, fake.io), reserve(TOOL, "p", asked, planted, 100, 5000, fake.io)]).toStrictEqual([2, 2, 2]);
    expect(fake.said).toStrictEqual([
      `error: orchard-gate: ${roomLink}.measure is no directory the lock made: left alone; no reservation made\n`,
      `error: orchard-gate: ${roomFile}.measure is no directory the lock made: left alone; no reservation made\n`,
      `error: orchard-gate: ${planted}.reserving.100 is already there: left alone; no reservation made\n`,
    ]);
    expect([readdirSync(elsewhere), readFileSync(`${roomFile}.measure`, "utf8"), readFileSync(victim, "utf8"), readdirSync(`${planted}.measure`), fake.kept]).toStrictEqual([[], "notes", "mine", [], []]);
  });

  it("refuses a room another user owns, exit 2, nothing written", () => {
    const lock = lockPath();
    mkdirSync(`${lock}.measure`, { mode: 0o700 });
    const fake = machine(new Map([[42, { kind: "found", child: { pid: 42, started: STARTED } }]]));
    // The room is this test's; the run believes it is another user, so the room is one the lock did not make for it.
    const io: ReserveIo = { ...fake.io, uid: statSync(`${lock}.measure`).uid + 1 };
    expect(reserve(TOOL, "p", ["--reserve", "42", "--for", "1h"], lock, 100, 5000, io)).toBe(2);
    expect([fake.said, readdirSync(`${lock}.measure`), existsSync(`${lock}.reserving.100`), fake.kept]).toStrictEqual([
      [`error: orchard-gate: ${lock}.measure is no directory the lock made: left alone; no reservation made\n`],
      [],
      false,
      [],
    ]);
  });

  it("makes its room for this user alone, and says a write it cannot make for another reason in one line, exit 1, nothing made", () => {
    const fake = machine(new Map([[42, { kind: "found", child: { pid: 42, started: STARTED } }]]));
    const lock = lockPath();
    expect([reserve(TOOL, "p", ["--reserve", "42", "--for", "2h"], lock, 100, 5000, fake.io), statSync(`${lock}.measure`).mode & 0o777, statSync(join(`${lock}.measure`, "42")).mode & 0o777]).toStrictEqual([0, 0o700, 0o600]);
    const closed = lockPath();
    mkdirSync(`${closed}.measure`, { mode: 0o700 });
    // Opened again after the test, whatever it asserts, by the cleanup above.
    chmodSync(dirname(closed), 0o500);
    const unmade = lockPath();
    // The room cannot be made: its directory is closed too.
    mkdirSync(dirname(unmade), { recursive: true });
    chmodSync(dirname(unmade), 0o500);
    expect([reserve(TOOL, "p", ["--reserve", "42", "--for", "2h"], closed, 100, 5000, fake.io), reserve(TOOL, "p", ["--reserve", "42", "--for", "2h"], unmade, 100, 5000, fake.io)]).toStrictEqual([1, 1]);
    expect(fake.said.slice(1)).toStrictEqual([
      `error: orchard-gate: the reservation cannot be written in ${closed}.measure: ${systemError("EACCES", "open", `${closed}.reserving.100`).message}; no reservation made\n`,
      `error: orchard-gate: the reservation cannot be written in ${unmade}.measure: ${systemError("EACCES", "mkdir", `${unmade}.measure`).message}; no reservation made\n`,
    ]);
    expect([readdirSync(`${closed}.measure`), existsSync(`${unmade}.measure`), fake.kept.length]).toStrictEqual([[], false, 1]);
  });

  it("made again replaces the entry, in a room that exists", () => {
    const lock = lockPath();
    mkdirSync(`${lock}.measure`, { recursive: true });
    const fake = machine(new Map([[42, { kind: "found", child: { pid: 42, started: STARTED } }]]));
    expect(reserve(TOOL, "p", ["--reserve", "42", "--for", "1s"], lock, 100, 5000, fake.io)).toBe(0);
    expect(reserve(TOOL, "p", ["--reserve", "42", "--for", "1h"], lock, 100, 5000, fake.io)).toBe(0);
    expect(readFileSync(join(`${lock}.measure`, "42"), "utf8")).toBe(`reserved from 2026-12-07T01:30:00Z until 2026-12-07T02:30:00Z by ${STARTED}\n`);
  });

  it("refuses a usage error, exit 2, and a pid of no process or one ps cannot read, exit 1, writing nothing", () => {
    const lock = lockPath();
    const fake = machine(new Map([[43, { kind: "unread", why: "spawnSync ps EAGAIN" }]]));
    expect([
      reserve(TOOL, "p", ["--reserve", "42", "--for", "5h"], lock, 100, 5000, fake.io),
      reserve(TOOL, "p", ["--reserve", "42", "--for", "1h"], lock, 100, 5000, fake.io),
      reserve(TOOL, "p", ["--reserve", "43", "--for", "1h"], lock, 100, 5000, fake.io),
    ]).toStrictEqual([2, 1, 1]);
    expect(fake.said).toStrictEqual([
      "error: orchard-gate: a reservation lasts at most 4h (given: 5h) (see: p --help)\n",
      "error: orchard-gate: no process 42 to reserve for\n",
      "error: orchard-gate: cannot read the start time of pid 43: spawnSync ps EAGAIN\n",
    ]);
    expect([existsSync(`${lock}.measure`), fake.kept]).toStrictEqual([false, []]);
  });
});
