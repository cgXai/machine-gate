import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { describe, expect, it } from "vitest";
import { escaped } from "../src/escaped.ts";
import { disturbedLine, disturbersOf, firstStarted, inTree, ownDisturber, invalidatedLine, processesOf, running, seen, SHARED_POLL_MS, turnedBusy, type Process } from "../src/lock/disturbers.ts";
import { INVALIDATED_EXIT } from "../src/lock/exits.ts";
import { MACOS_BUNDLE, type Idleness } from "../src/lock/idle-app.ts";
import { DISK_QUERY, LOAD_QUERY, MEMORY_QUERY } from "../src/lock/readings.ts";

/** A name no real process has. */
const APP = "orchard-test-app-1";

/** A second one, with a space in it. */
const SPACED = "orchard test app 2";

/** The name an invented project's settings give the lock, which every message carries. */
const TOOL = "orchard-gate";

/**
 * A line of `ps -A -o pid=,ppid=,comm=` as macOS prints it: the pid and the parent's pid right-aligned on five columns,
 * each followed by one space, then the command's path or argv0; the parent is launchd, 1, by default.
 */
function line(pid: number, comm: string, ppid = 1): string {
  return `${String(pid).padStart(5)} ${String(ppid).padStart(5)} ${comm}`;
}

describe("the guard's constants", () => {
  it("polls every 2 seconds and exits 75, sysexits' EX_TEMPFAIL", () => {
    expect([SHARED_POLL_MS, INVALIDATED_EXIT]).toStrictEqual([2000, 75]);
  });
});

describe("disturbersOf", () => {
  it("reads one exact name per line, blank lines and comments left out, spaces inside a name kept", () => {
    expect(disturbersOf(TOOL, `# what disturbs a measure\n${APP}\n\n   \n${SPACED}\n#${APP}x\n`, "/s/d")).toStrictEqual({ names: [APP, SPACED] });
  });

  it("reads a last line with no newline, and an empty file or one of comments as no disturber", () => {
    expect([disturbersOf(TOOL, APP, "/s/d"), disturbersOf(TOOL, "", "/s/d"), disturbersOf(TOOL, "# none\n\n", "/s/d")]).toStrictEqual([{ names: [APP] }, { names: [] }, { names: [] }]);
  });

  it("reads a name that holds an idle mark past its start as a name: only a line's start is a mark", () => {
    expect(disturbersOf(TOOL, `${APP} idle: x\n${SPACED} Idle:y\n`, "/s/d")).toStrictEqual({ names: [`${APP} idle: x`, `${SPACED} Idle:y`] });
  });

  it("refuses an idle mark in every form it may be written: a mode of the settings tolerates an app instead", () => {
    const cases: readonly (readonly [string, string])[] = [
      [`idle: ${APP}\n`, `line 1: an idle mark, which this file does not read: a mode of the settings tolerates an app (tolerate = <name>): 'idle: ${APP}'`],
      [`idle:${APP}\n`, `line 1: an idle mark, which this file does not read: a mode of the settings tolerates an app (tolerate = <name>): 'idle:${APP}'`],
      [`Idle: ${APP}\n`, `line 1: an idle mark, which this file does not read: a mode of the settings tolerates an app (tolerate = <name>): 'Idle: ${APP}'`],
      [`IDLE: ${APP}\n`, `line 1: an idle mark, which this file does not read: a mode of the settings tolerates an app (tolerate = <name>): 'IDLE: ${APP}'`],
      [`idle : ${APP}\n`, `line 1: an idle mark, which this file does not read: a mode of the settings tolerates an app (tolerate = <name>): 'idle : ${APP}'`],
      [`idle:\t${APP}\n`, `line 1: a control character: 'idle:\\u0009${APP}'`],
      [`idle:  ${APP}\n`, `line 1: an idle mark, which this file does not read: a mode of the settings tolerates an app (tolerate = <name>): 'idle:  ${APP}'`],
      [`idle: \n`, `line 1: blanks around the name: 'idle: '`],
      [`idle: idle: ${APP}\n`, `line 1: an idle mark, which this file does not read: a mode of the settings tolerates an app (tolerate = <name>): 'idle: idle: ${APP}'`],
      [`${APP}\nidle: ${APP}\n`, `line 2: an idle mark, which this file does not read: a mode of the settings tolerates an app (tolerate = <name>): 'idle: ${APP}'`],
    ];
    expect(cases.map(([text]) => disturbersOf(TOOL, text, "/s/d"))).toStrictEqual(cases.map(([, why]) => ({ error: `error: ${TOOL}: the disturbers file '/s/d', ${why}; the command was not run` })));
  });

  it("refuses the lock's own processes and the guard's, which every measure would wait on, and a blank then # after a name", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["node\n", "line 1: a process the lock itself runs while a measure waits (its Node and launcher, the waiting runs' readings, a reservation's keeper): 'node'"],
      ["ps\n", "line 1: a process the guard itself starts at each reading: 'ps'"],
      ["env\n", "line 1: a process the guard itself starts at each reading: 'env'"],
      [`${APP} # nightly\n`, `line 1: a blank then #, which starts no comment after a name: '${APP} # nightly'`],
      [`${APP} #\n`, `line 1: a blank then #, which starts no comment after a name: '${APP} #'`],
    ];
    expect(cases.map(([text]) => disturbersOf(TOOL, text, "/s/d"))).toStrictEqual(cases.map(([, why]) => ({ error: `error: ${TOOL}: the disturbers file '/s/d', ${why}; the command was not run` })));
    // Their neighbours are names: a # inside a word, names that only start like the lock's own, and the shell and
    // sleep a keeper written in the shell would run, which the lock runs no more.
    expect(disturbersOf(TOOL, "C#\nnodes\nzsh\nsleep\n", "/s/d")).toStrictEqual({ names: ["C#", "nodes", "zsh", "sleep"] });
  });

  it("refuses the programs the launcher runs and the readings each waiting run makes, and says in the README that work under those names goes unseen", () => {
    // The launcher's programs, read from the launcher itself: its shebang's interpreter, and each word a command
    // substitution or a pipe starts, after the variables it sets for that command (`LC_ALL=C awk`), but the shell's
    // own builtins (review: the builtins the launcher calls so).
    const launcher = readFileSync(new URL("../machine-gate", import.meta.url), "utf8");
    const builtins = new Set(["cd", "command", "printf"]);
    const started = Array.from(launcher.matchAll(/(?:\$\(|\| *)(?:[A-Z_][A-Z0-9_]*=\S* +)*([a-z][a-z0-9_-]*)/gu), (match) => match[1] ?? "");
    const programs = [basename(/^#!(\S+)/u.exec(launcher)?.[1] ?? ""), ...new Set(started.filter((word) => !builtins.has(word)))];
    // The control: the search finds the pipe's awk past its locale, and a builtin it leaves out, so that a program it
    // misses is not read as absent.
    expect([started.includes("awk"), started.includes("printf"), programs.includes("printf")]).toStrictEqual([true, true, false]);
    // The readings, as `env` starts each: the program after its locale.
    const readings = [MEMORY_QUERY, LOAD_QUERY, DISK_QUERY].map(([, args]) => basename(args[1]));
    const why = "a process the lock itself runs while a measure waits (its Node and launcher, the waiting runs' readings, a reservation's keeper)";
    expect([...programs, ...readings].map((name) => disturbersOf(TOOL, `${name}\n`, "/s/d"))).toStrictEqual(
      [...programs, ...readings].map((name) => ({ error: `error: ${TOOL}: the disturbers file '/s/d', line 1: ${why}: '${name}'; the command was not run` })),
    );
    // Their neighbours are names: a program's name with more to it.
    expect(disturbersOf(TOOL, "dfx\nsysctl2\nawkward\nshell\n", "/s/d")).toStrictEqual({ names: ["dfx", "sysctl2", "awkward", "shell"] });
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8").replace(/\n */gu, " ");
    const quoted = (names: readonly string[]): string => names.map((name) => `\`${name}\``).join(", ");
    expect(readme.includes(
      `- the lock's own processes are told apart by their names alone: \`node\`, the launcher's programs (${quoted(programs)}) and the waiting runs' readings (${quoted(readings)}) are never disturbers, so work outside the lock under one of those names is never seen, Node's test runners, type checkers and bundlers included; to hold such work back from a measure, run it through the lock;`,
    )).toBe(true);
  });

  it("reads idle: inside a name as a part of it: only a line that starts so is an idle mark", () => {
    expect(disturbersOf(TOOL, `Media idle: ${APP}\n`, "/s/d")).toStrictEqual({ names: [`Media idle: ${APP}`] });
  });

  it("keeps the characters around the control ones, the edges of printable ASCII accepted", () => {
    expect(disturbersOf(TOOL, "a\u0020b\na~b\n", "/f")).toStrictEqual({ names: ["a b", "a~b"] });
  });

  it("refuses a name outside printable ASCII, which ps in the C locale prints escaped and never as written, and the names of the guard's own queries", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["caf\u00e9\n", "line 1: a character ps does not print as is, outside printable ASCII: 'caf\u00e9'"],
      ["a\u00a1b\n", "line 1: a character ps does not print as is, outside printable ASCII: 'a\u00a1b'"],
      ["a\u2028b\n", "line 1: a character ps does not print as is, outside printable ASCII: 'a\\u2028b'"],
      ["idle: caf\u00e9\n", "line 1: a character ps does not print as is, outside printable ASCII: 'idle: caf\u00e9'"],
      ["env\n", "line 1: a process the guard itself starts at each reading: 'env'"],
      ["# x\nps\n", "line 2: a process the guard itself starts at each reading: 'ps'"],
      ["idle: ps\n", "line 1: an idle mark, which this file does not read: a mode of the settings tolerates an app (tolerate = <name>): 'idle: ps'"],
    ];
    expect(cases.map(([text]) => disturbersOf(TOOL, text, "/s/d"))).toStrictEqual(cases.map(([, why]) => ({ error: `error: ${TOOL}: the disturbers file '/s/d', ${why}; the command was not run` })));
  });

  it("refuses a name with blanks around it, a slash, a control character or given twice, naming the file, the line and its text, escaped", () => {
    const cases: readonly (readonly [string, string])[] = [
      [` ${APP}\n`, `line 1: blanks around the name: ' ${APP}'`],
      [`# x\n${APP} \n`, `line 2: blanks around the name: '${APP} '`],
      [`${APP}\u00a0\n`, `line 1: blanks around the name: '${APP}\u00a0'`],
      [`/usr/bin/${APP}\n`, `line 1: a slash, where a name is a basename: '/usr/bin/${APP}'`],
      [`${APP}\r\n`, `line 1: a control character: '${APP}\\u000d'`],
      [`a\tb\n`, `line 1: a control character: 'a\\u0009b'`],
      [`a\u007fb\n`, `line 1: a control character: 'a\\u007fb'`],
      [`a\u009bb\n`, `line 1: a control character: 'a\\u009bb'`],
      [`a\u001fb\n`, `line 1: a control character: 'a\\u001fb'`],
      [`a\u009fb\n`, `line 1: a control character: 'a\\u009fb'`],
      [`${APP}\n\n${APP}\n`, `line 3: given twice: '${APP}'`],
    ];
    expect(cases.map(([text]) => disturbersOf(TOOL, text, "/s/my\nfile"))).toStrictEqual(
      cases.map(([, why]) => ({ error: `error: ${TOOL}: the disturbers file '/s/my\\u000afile', ${why}; the command was not run` })),
    );
  });

  it("bounds the line it quotes", () => {
    const long = `/${"x".repeat(200)}`;
    expect(disturbersOf(TOOL, long, "/f")).toStrictEqual({ error: `error: ${TOOL}: the disturbers file '/f', line 1: a slash, where a name is a basename: '${long.slice(0, 80)}…'; the command was not run` });
  });
});

describe("processesOf", () => {
  it("reads each pid, its parent's and the basename of its command, spaces and parentheses kept", () => {
    const output = [line(1, "/sbin/launchd", 0), line(347, "/Library/PrivilegedHelperTools/x.y"), line(13006, APP, 347), line(13012, `./${SPACED}`, 13006), line(7, "(sh)"), line(123456, `/Applications/${SPACED}.app/Contents/MacOS/${SPACED}`, 654321), ""].join("\n");
    expect(processesOf(output)).toStrictEqual({ processes: [
      { pid: 1, ppid: 0, name: "launchd" },
      { pid: 347, ppid: 1, name: "x.y" },
      { pid: 13006, ppid: 347, name: APP },
      { pid: 13012, ppid: 13006, name: SPACED },
      { pid: 7, ppid: 1, name: "(sh)" },
      { pid: 123456, ppid: 654321, name: SPACED },
    ] });
  });

  it("reads a pid or a parent with no blank before it, as ps writes one wider than its column", () => {
    expect(processesOf(`1234567 7654321 ${APP}\n`)).toStrictEqual({ processes: [{ pid: 1_234_567, ppid: 7_654_321, name: APP }] });
  });

  it("reads a command to the end of its line, a carriage return or a line or paragraph separator kept in its name", () => {
    expect(processesOf([line(5, "/x/a\rb"), line(6, "/x/a\u2028b"), line(7, "a\u2029b"), ""].join("\n"))).toStrictEqual({ processes: [{ pid: 5, ppid: 1, name: "a\rb" }, { pid: 6, ppid: 1, name: "a\u2028b" }, { pid: 7, ppid: 1, name: "a\u2029b" }] });
  });

  it("reads a command left empty as an empty name, and an empty output as no process", () => {
    expect([processesOf(`${line(5, "")}\n`), processesOf(""), processesOf("\n")]).toStrictEqual([{ processes: [{ pid: 5, ppid: 1, name: "" }] }, { processes: [] }, { processes: [] }]);
  });

  it("refuses an output with a line it cannot read, naming the first such line and its text: no pid or no parent, no space after them, a sign, or text before them", () => {
    for (const bad of ["garbled", "  12", "  12     1", "   12 x", "12\t1 x", "12 1\tx", "-1 1 x", "+1 1 x", "1 -1 x", "x 12 1 y", " 1.5 1 x"]) {
      expect([bad, processesOf(bad)]).toStrictEqual([bad, { unreadable: 1, text: bad }]);
    }
    expect(processesOf(`${line(1, "a")}\n\nnope\nno\n`)).toStrictEqual({ unreadable: 3, text: "nope" });
  });
});

describe("inTree", () => {
  /** A process `pid`, a child of `ppid`. */
  function member(pid: number, ppid: number): { readonly pid: number; readonly ppid: number; readonly name: string } {
    return { pid, ppid, name: "x" };
  }

  it("holds the root itself, its children and their children, as the one reading gives them", () => {
    const processes = [member(1, 0), member(900, 100), member(901, 900), member(902, 901), member(903, 1)];
    expect([900, 901, 902, 903, 1].map((pid) => inTree(processes, pid, 900))).toStrictEqual([true, true, true, false, false]);
  });

  it("ends at a cycle, a self-parent, a parent missing from the reading, or pid 0, holding none of them", () => {
    const processes = [member(10, 11), member(11, 10), member(12, 12), member(13, 4242), member(14, 0)];
    expect([10, 11, 12, 13, 14, 4242].map((pid) => inTree(processes, pid, 900))).toStrictEqual([false, false, false, false, false, false]);
  });

  it("holds nothing when there is no root, as before a command starts", () => {
    expect(inTree([member(900, 1)], 900, undefined)).toBe(false);
  });
});

describe("running", () => {
  it("keeps the processes whose basename is a disturber exactly: no look-alike, helper, prefix or case", () => {
    const processes = [
      { pid: 10, ppid: 1, name: APP },
      { pid: 11, ppid: 1, name: `${APP} Helper` },
      { pid: 12, ppid: 1, name: `X-${APP}` },
      { pid: 13, ppid: 1, name: APP.toUpperCase() },
      { pid: 14, ppid: 1, name: APP.slice(0, 16) },
      { pid: 15, ppid: 1, name: SPACED },
      { pid: 16, ppid: 1, name: `${SPACED} ` },
      { pid: 17, ppid: 1, name: APP },
    ];
    expect(running(processes, [APP, SPACED])).toStrictEqual([
      { pid: 10, ppid: 1, name: APP },
      { pid: 15, ppid: 1, name: SPACED },
      { pid: 17, ppid: 1, name: APP },
    ]);
    expect(running(processes, [])).toStrictEqual([]);
  });
});

describe("firstStarted", () => {
  /** The pid of the measured command in these readings. */
  const child = 900;

  /** The lock's own pid, which every reading lists, as it lists launchd. */
  const lockPid = 800;

  /** The processes of a reading of `lines`, beside launchd's and the lock's own, which every real reading holds. */
  function reading(...lines: readonly string[]): readonly Process[] {
    const read = processesOf([line(1, "/sbin/launchd", 0), line(lockPid, "node"), ...lines, ""].join("\n"));
    return "processes" in read ? read.processes : [];
  }

  const output = reading(line(10, APP), line(20, `/opt/${SPACED}`), line(30, "/usr/bin/other"));

  it("names the first disturber whose pid and name the start did not see", () => {
    expect(firstStarted([{ pid: 10, name: APP }], output, [APP, SPACED], child)).toBe(SPACED);
    expect(firstStarted([], output, [SPACED, APP], child)).toBe(APP);
  });

  it("names none when every disturber running was seen at the start under its pid and name, or none runs", () => {
    expect(firstStarted([{ pid: 10, name: APP }, { pid: 20, name: SPACED }], output, [APP, SPACED], child)).toBeUndefined();
    expect(firstStarted([], reading(line(30, "/usr/bin/other")), [APP, SPACED], child)).toBeUndefined();
  });

  it("names a disturber under a new pid, and another disturber under a pid the start saw for one: a pid and a name are what was seen", () => {
    expect(firstStarted([{ pid: 10, name: APP }], reading(line(11, APP)), [APP], child)).toBe(APP);
    expect(firstStarted([{ pid: 10, name: APP }], reading(line(10, SPACED)), [APP, SPACED], child)).toBe(SPACED);
  });

  it("does not tell apart the same disturber started again under the pid the start saw for it: a stated limit", () => {
    expect(firstStarted([{ pid: 10, name: APP }], reading(line(10, `/elsewhere/${APP}`)), [APP], child)).toBeUndefined();
  });

  it("leaves out the command's descendants, and names the same name outside its tree", () => {
    const tree = [line(child, "/bin/sh", lockPid), line(31, APP, child), line(32, SPACED, 31)];
    expect([firstStarted([], reading(...tree), [APP, SPACED], child), firstStarted([], reading(...tree, line(33, APP)), [APP, SPACED], child), firstStarted([], reading(...tree), [APP, SPACED], undefined)]).toStrictEqual([undefined, APP, APP]);
  });
});

describe("seen", () => {
  /** The lock's own pid. */
  const lockPid = 800;

  /** The lines of launchd and of the lock every real reading holds, then `lines`. */
  const listing = (...lines: readonly string[]): string => [line(1, "/sbin/launchd", 0), line(lockPid, "node"), ...lines, ""].join("\n");

  it("gives the processes of a reading that ran, exited 0 and lists launchd and the lock", () => {
    expect(seen({ status: 0, stdout: listing(line(30, APP)), stderr: "" }, lockPid)).toStrictEqual({ processes: [{ pid: 1, ppid: 0, name: "launchd" }, { pid: lockPid, ppid: 1, name: "node" }, { pid: 30, ppid: 1, name: APP }] });
  });

  it("names each cause of not seeing apart: ps could not start, did not answer in time, was ended by a signal or printed too much, its exit status, its first unreadable line, escaped and bounded, launchd or the lock missing", () => {
    const long = `x${"\u0007".repeat(100)}`;
    const cases: readonly (readonly [Parameters<typeof seen>[0], string])[] = [
      [{ failed: "not started", code: "EAGAIN" }, "ps could not start (EAGAIN)"],
      [{ failed: "timed out", ms: 10_000 }, "ps did not answer in 10 s"],
      [{ failed: "signalled", signal: "SIGSEGV" }, "ps was ended by SIGSEGV"],
      [{ failed: "overflowed" }, "ps printed over 1 MiB"],
      [{ status: 1, stdout: listing(), stderr: "" }, "ps exited 1"],
      [{ status: 137, stdout: "", stderr: "" }, "ps exited 137"],
      [{ status: 0, stdout: listing("garbled"), stderr: "" }, "ps line 3 unreadable: 'garbled'"],
      [{ status: 0, stdout: listing(long), stderr: "" }, `ps line 3 unreadable: '${escaped(long, 80)}'`],
      [{ status: 0, stdout: "", stderr: "" }, "ps listed no launchd (pid 1)"],
      [{ status: 0, stdout: `${line(lockPid, "node")}\n`, stderr: "" }, "ps listed no launchd (pid 1)"],
      [{ status: 0, stdout: `${line(1, "/sbin/launchd", 0)}\n${line(30, APP)}\n`, stderr: "" }, `ps listed not this lock (pid ${String(lockPid)})`],
    ];
    expect(cases.map(([result]) => seen(result, lockPid))).toStrictEqual(cases.map(([, unseen]) => ({ unseen })));
  });
});

describe("turnedBusy", () => {
  /** The lock's default idleness: the macOS bundle detector under 2% of one core. */
  const IDLE: Idleness = { detector: MACOS_BUNDLE, tenths: 20 };

  /** A shares reading that exited 0 with `lines`. */
  const shares = (...lines: readonly string[]): { readonly status: number; readonly stdout: string; readonly stderr: string } => ({ status: 0, stdout: lines.map((one) => `${one}\n`).join(""), stderr: "" });

  it("gives nothing while every disturber admitted idle stays under the share, and nothing for none admitted", () => {
    expect([turnedBusy(["A", "B"], shares(" 1.9 /Applications/A.app/A", " 0.0 /Applications/B.app/B"), IDLE), turnedBusy([], { failed: "overflowed" }, IDLE)]).toStrictEqual([undefined, undefined]);
  });

  it("finds an app admitted idle busy at the share it is given exactly, and idle just under it", () => {
    const given: Idleness = { detector: MACOS_BUNDLE, tenths: 75 };
    expect([turnedBusy(["A"], shares(" 7.5 /Applications/A.app/A"), given), turnedBusy(["A"], shares(" 7.4 /Applications/A.app/A"), given)]).toStrictEqual([{ cause: "turned busy", disturber: "A", share: 7.5 }, undefined]);
  });

  it("names a disturber admitted idle whose share reaches exactly the idle share, after one that stays under it", () => {
    expect([turnedBusy(["A", "B"], shares(" 1.9 /Applications/A.app/A", " 2.0 /Applications/B.app/B"), IDLE), turnedBusy(["A", "B"], shares(" 1.9 /Applications/A.app/A", " 1.9 /Applications/B.app/B"), IDLE)]).toStrictEqual([{ cause: "turned busy", disturber: "B", share: 2 }, undefined]);
  });

  it("names the disturber that turned busy, one no longer listed, or a share it cannot read, with why", () => {
    expect([
      turnedBusy(["A", "B"], shares(" 0.0 /Applications/A.app/A", " 5.0 /Applications/B.app/B"), IDLE),
      turnedBusy(["A", "B"], shares(" 0.0 /Applications/A.app/A"), IDLE),
      turnedBusy(["A"], { status: 1, stdout: "", stderr: "" }, IDLE),
      turnedBusy(["A"], { failed: "timed out", ms: 10_000 }, IDLE),
      turnedBusy(["A"], shares(" 0.0 /Applications/A.app/A", "garbled"), IDLE),
    ]).toStrictEqual([
      { cause: "turned busy", disturber: "B", share: 5 },
      { cause: "gone", disturber: "B" },
      { cause: "share unseen", disturber: "A", why: "ps exited 1" },
      { cause: "share unseen", disturber: "A", why: "ps did not answer in 10 s" },
      { cause: "share unseen", disturber: "A", why: "ps line 2 unreadable: 'garbled'" },
    ]);
  });
});

describe("the lines of a sighting", () => {
  /** The times of the tests' sightings: the last clean reading, the sighting, and the run's window. */
  const CLEAN = "2026-12-20T10:00:00.500Z";
  const SEEN = "2026-12-20T10:00:02.000Z";
  const runWindow = { start: "2026-12-20T10:00:00.000Z", end: "2026-12-20T10:00:09.000Z" };
  const DURING = "during 2026-12-20T10:00:00.000Z..2026-12-20T10:00:09.000Z";

  it("says a disturber started between the last reading without it and the one that saw it, the window and the command's own code, and asks for a rerun", () => {
    expect(invalidatedLine(TOOL, { cause: "started", disturber: APP, clean: CLEAN, seen: SEEN, window: runWindow }, 3, "p --measure -- x")).toBe(`${TOOL}: measure invalidated: ${APP} started between ${CLEAN} and ${SEEN} ${DURING}; its command exited 3: rerun it (see: p --measure -- x)\n`);
  });

  it("says a disturber that turned busy with its share, one that no longer runs, and one whose share could not be read, with why", () => {
    expect([
      invalidatedLine(TOOL, { cause: "turned busy", disturber: APP, share: 2, clean: CLEAN, seen: SEEN, window: runWindow }, 0, "p --measure -- x"),
      invalidatedLine(TOOL, { cause: "gone", disturber: APP, clean: CLEAN, seen: SEEN, window: runWindow }, 1, "p --measure -- x"),
      invalidatedLine(TOOL, { cause: "share unseen", disturber: APP, why: "ps exited 1", clean: CLEAN, seen: SEEN, window: runWindow }, 2, "p --measure -- x"),
    ]).toStrictEqual([
      `${TOOL}: measure invalidated: ${APP} turned busy between ${CLEAN} and ${SEEN} (2% of one core) ${DURING}; its command exited 0: rerun it (see: p --measure -- x)\n`,
      `${TOOL}: measure invalidated: ${APP} no longer runs between ${CLEAN} and ${SEEN} (no process of its bundle listed) ${DURING}; its command exited 1: rerun it (see: p --measure -- x)\n`,
      `${TOOL}: measure invalidated: the share of ${APP} could not be read between ${CLEAN} and ${SEEN} (ps exited 1) ${DURING}; its command exited 2: rerun it (see: p --measure -- x)\n`,
    ]);
  });

  it("says processes that could not be seen, with the cause, and no disturber started", () => {
    expect(invalidatedLine(TOOL, { cause: "unseen", why: "ps exited 1", clean: CLEAN, seen: SEEN, window: runWindow }, 3, "p --measure -- x")).toBe(`${TOOL}: measure invalidated: the processes could not be seen at ${SEEN} (ps exited 1) ${DURING}; its command exited 3: rerun it (see: p --measure -- x)\n`);
  });

  it("escapes and bounds the disturber it names", () => {
    const name = `a\u001b[2J${"b".repeat(100)}`;
    expect([
      invalidatedLine(TOOL, { cause: "started", disturber: name, clean: CLEAN, seen: SEEN, window: runWindow }, 0, "p --measure -- x"),
      disturbedLine(TOOL, { cause: "turned busy", disturber: name, share: 3, clean: CLEAN, seen: SEEN }),
      disturbedLine(TOOL, { cause: "gone", disturber: name, clean: CLEAN, seen: SEEN }),
      disturbedLine(TOOL, { cause: "share unseen", disturber: name, why: "ps exited 1", clean: CLEAN, seen: SEEN }),
    ]).toStrictEqual([
      `${TOOL}: measure invalidated: ${escaped(name, 80)} started between ${CLEAN} and ${SEEN} ${DURING}; its command exited 0: rerun it (see: p --measure -- x)\n`,
      `${TOOL}: measure disturbed: ${escaped(name, 80)} turned busy between ${CLEAN} and ${SEEN} (3% of one core); it runs to its end, then exits 75\n`,
      `${TOOL}: measure disturbed: ${escaped(name, 80)} no longer runs between ${CLEAN} and ${SEEN} (no process of its bundle listed); it runs to its end, then exits 75\n`,
      `${TOOL}: measure disturbed: the share of ${escaped(name, 80)} could not be read between ${CLEAN} and ${SEEN} (ps exited 1); it runs to its end, then exits 75\n`,
    ]);
  });

  it("says a sighting when it comes, the run going on to its end", () => {
    expect(disturbedLine(TOOL, { cause: "unseen", why: "ps did not answer in 10 s", clean: CLEAN, seen: SEEN })).toBe(`${TOOL}: measure disturbed: the processes could not be seen at ${SEEN} (ps did not answer in 10 s); it runs to its end, then exits 75\n`);
  });
});

describe("ownDisturber", () => {
  it("names the lock's own process when a reading lists it under a disturber's name, by its pid alone", () => {
    const listed = { processes: [{ pid: 1, ppid: 0, name: "launchd" }, { pid: 40, ppid: 1, name: "kilnhost" }, { pid: 41, ppid: 1, name: "kilnhost" }] };
    expect([ownDisturber(listed, 41, ["kilnhost"]), ownDisturber(listed, 41, ["other"]), ownDisturber(listed, 99, ["kilnhost"]), ownDisturber(listed, 41, []), ownDisturber({ unseen: "ps exited 1" }, 41, ["kilnhost"])]).toStrictEqual(["kilnhost", undefined, undefined, undefined, undefined]);
  });
});
