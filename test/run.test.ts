import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { escaped } from "../src/escaped.ts";
import { PID_MOST, type Child } from "../src/lock/child.ts";
import { disturbersOf } from "../src/lock/disturbers.ts";
import { STALE_MS } from "../src/lock/places.ts";
import { reservationLine, reserveForm } from "../src/lock/reservation.ts";
import { validId } from "../src/lock/state.ts";
import type { Read } from "../src/lock/query.ts";
import { AGEING_MS, boundsShown, BUSY_MS, onChange, saidKey, type WaitKind, HOLDER_SHOWN, INERT_HOOKS, loadShown, storeFull, startRefusal, disturbersIn, MUTEX_MS, RETRY_MS, checkoutOf, checkoutRoot, parse, run, sessionOf, settingUsage, settingsOf, ticketId, realGitFiles, type GitFiles, type RunIo } from "../src/lock/run.ts";
import { byCodeUnits } from "../src/lock/admission.ts";
import { loadSettings, VARIABLES } from "../src/lock/settings.ts";
import { CHILD, cloned, calmed, dirs, shut, events, foreign, LIST_ARGS, logged, machine, NOT_STARTED, oneSafeLine, queued, realDir, runs, SELF, SHARES_ARGS, START, waits, KILN_SETTINGS, type Machine } from "./machine.ts";
import { systemError } from "./system-error.ts";

/** A reading's command as the lock runs it: an absolute program under `/usr/bin/env` with the C locale, never a name on the caller's PATH. */
const ABSOLUTE_QUERY = /^\/usr\/bin\/env (-u COLUMNS )?LC_ALL=C \/[a-z/_]+( |$)/u;

/**
 * Whether `line` is a usage refusal in the one form of the command-line contract: `error: <tool>: <reason> (see:
 * <script> --help)`, a reason that is not empty and holds no line break, nothing after the hint. Written apart from the
 * code's builder, so that the law over every usage refusal checks the form, never the builder against itself.
 */
function inUsageForm(line: string, tool: string, script: string): boolean {
  const head = `error: ${tool}: `;
  const tail = ` (see: ${script} --help)`;
  const reason = line.startsWith(head) && line.endsWith(tail) ? line.slice(head.length, line.length - tail.length) : "";
  return reason.trim() !== "" && !/[\n\r]/u.test(reason);
}

/** The name an invented project's settings give the lock, which the messages of its units carry. */
const TOOL = "orchard-gate";

/** The disturbers each fake's away mode tolerates, as its disturbers file marked them for the test (`disturbed`). */
const TOLERATED = new WeakMap<Machine, readonly string[]>();

/**
 * Puts `fake` in a mode that tolerates the disturbers its test marked (none for a fake of no disturbers file): a
 * settings file of the lock's prefix and name whose mode `away` tolerates them, set as the store's active mode.
 */
function away(fake: Machine): void {
  const file = join(dirname(fake.lock), "away.settings");
  const names = TOLERATED.get(fake) ?? [];
  writeFileSync(file, `prefix = KILN_\nname = kiln-gate\n[mode away]\n${names.length === 0 ? "" : `tolerate = ${names.join(", ")}\n`}`);
  const { env } = fake;
  env["MACHINE_GATE_SETTINGS"] = file;
  mkdirSync(fake.state, { recursive: true });
  writeFileSync(join(fake.state, "mode"), "away\n");
}

/**
 * The run's settings under the invented project's settings file (`KILN_SETTINGS`) for `env`.
 * @throws {Error} the settings' refusal, so that a test of them fails on it.
 */
function kilnSettings(env: Readonly<Record<string, string | undefined>>): ReturnType<typeof settingsOf> {
  // The environment's HOME stands for the user database's home here: these tests read the settings' paths, not where the home comes from.
  const loaded = loadSettings(env, env["HOME"], KILN_SETTINGS);
  if ("error" in loaded) {
    throw new Error(loaded.error);
  }
  return settingsOf(env, loaded.settings);
}

/** The invented project's disturbers file, beside its settings file. */
const KILN_DISTURBERS = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "settings", "kiln.disturbers");



/** The tail of a waiting line on the fake machine at rest: its readings, each within its bound, and no holder. */
const AT_REST = "free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: nobody";

describe("parse", () => {
  it("quotes the words it refuses escaped and cut, and names the entry in its hints as one shell word, escaped", () => {
    expect([
      parse(TOOL, "p", ["--x\r\u001b[2J\u202e", "a"], undefined),
      parse(TOOL, "p", [`--${"y".repeat(60)}`, "a"], undefined),
      parse(TOOL, "p", ["a"], "quick\nerror: forged"),
      parse(TOOL, "/my tools/it's\u0007", ["--quick", "a"], undefined),
      parse(TOOL, "/my tools/run", [], undefined),
    ]).toStrictEqual([
      { error: `error: ${TOOL}: unknown option --x\\u000d\\u001b[2J\\u202e (see: p --help)` },
      { error: `error: ${TOOL}: unknown option --${"y".repeat(38)}… (see: p --help)` },
      { error: `error: ${TOOL}: unknown class 'quick\\u000aerror: forged' (light, heavy or measure) (see: p --help)` },
      { error: `error: ${TOOL}: unknown option --quick (see: '/my tools/it'\\''s\\u0007' --help)` },
      { error: `error: ${TOOL}: no command given (see: '/my tools/run' --help)` },
    ]);
  });

  it("refuses a single-dash word among the flags and --help among other words, before any wait; -- still lets a command open with a dash", () => {
    expect([parse(TOOL, "p", ["-h"], undefined), parse(TOOL, "p", ["--light", "-v", "a"], undefined), parse(TOOL, "p", ["--light", "--help"], undefined), parse(TOOL, "p", ["--", "-h"], undefined)]).toStrictEqual([
      { error: `error: ${TOOL}: unknown option -h (see: p --help)` },
      { error: `error: ${TOOL}: unknown option -v (see: p --help)` },
      { error: `error: ${TOOL}: --help takes no other word (see: p --help)` },
      { runClass: "heavy", name: "-h", args: [] },
    ]);
  });

  it("takes the flag over the variable, the variable over heavy, and refuses an unknown class or no command", () => {
    expect(parse(TOOL, "p", ["--light", "a", "b"], "measure")).toStrictEqual({ runClass: "light", name: "a", args: ["b"] });
    expect(parse(TOOL, "p", ["--measure", "a"], undefined)).toStrictEqual({ runClass: "measure", name: "a", args: [] });
    expect(parse(TOOL, "p", ["a", "--light"], "measure")).toStrictEqual({ runClass: "measure", name: "a", args: ["--light"] });
    expect(parse(TOOL, "p", ["a"], undefined)).toStrictEqual({ runClass: "heavy", name: "a", args: [] });
    // A near miss of a flag is refused, never run, a single dash included; a word not opening with a dash is a command.
    expect(parse(TOOL, "p", ["--quick", "a"], undefined)).toStrictEqual({ error: `error: ${TOOL}: unknown option --quick (see: p --help)` });
    expect(["--lightx", "--light "].map((flag) => parse(TOOL, "p", [flag, "a"], "measure"))).toStrictEqual(["--lightx", "--light "].map((flag) => ({ error: `error: ${TOOL}: unknown option ${flag} (see: p --help)` })));
    expect(parse(TOOL, "p", ["-light", "a"], "measure")).toStrictEqual({ error: `error: ${TOOL}: unknown option -light (see: p --help)` });
    expect(parse(TOOL, "p", ["x--light", "a"], "measure")).toStrictEqual({ runClass: "measure", name: "x--light", args: ["a"] });
    expect(parse(TOOL, "p", [], "light")).toStrictEqual({ error: `error: ${TOOL}: no command given (see: p --help)` });
    // An empty name is refused before any wait; a name of a space is a program's name like another.
    expect([parse(TOOL, "p", ["--light", ""], undefined), parse(TOOL, "p", ["--light", " "], undefined)]).toStrictEqual([{ error: `error: ${TOOL}: the command is empty (see: p --help)` }, { runClass: "light", name: " ", args: [] }]);
    expect(parse(TOOL, "p", ["a"], "quick")).toStrictEqual({ error: "error: orchard-gate: unknown class 'quick' (light, heavy or measure) (see: p --help)" });
    expect(parse(TOOL, "./p.sh", ["--heavy"], undefined)).toStrictEqual({ error: `error: ${TOOL}: no command given (see: ./p.sh --help)` });
    // A reservation is the whole command line: after a flag, its form is refused, never run as a command.
    expect([["--light", "--reserve", "7", "--for", "1h"], ["--heavy", "--gpu", "--reserve"], ["--reserve", "7", "--for", "1h"]].map((args) => parse(TOOL, "p", args, undefined))).toStrictEqual([
      { error: reserveForm(TOOL, "p") },
      { error: reserveForm(TOOL, "p") },
      { error: reserveForm(TOOL, "p") },
    ]);
    expect(parse(TOOL, "p", ["--reserved", "7"], undefined)).toStrictEqual({ error: `error: ${TOOL}: unknown option --reserved (see: p --help)` });
    // Among the flags, before the class is judged.
    expect([["--gpu", "--reserve", "1", "--for", "1m"], ["--light", "--gpu", "--reserve"]].map((args) => parse(TOOL, "p", args, "bogus"))).toStrictEqual([{ error: reserveForm(TOOL, "p") }, { error: reserveForm(TOOL, "p") }]);
  });

  it("takes --gpu before or after the class, once, beside one class at most", () => {
    expect(parse(TOOL, "p", ["--gpu", "--light", "a"], undefined)).toStrictEqual({ runClass: "light", gpu: true, name: "a", args: [] });
    expect(parse(TOOL, "p", ["--heavy", "--gpu", "a", "--gpu"], "light")).toStrictEqual({ runClass: "heavy", gpu: true, name: "a", args: ["--gpu"] });
    expect(parse(TOOL, "p", ["--gpu", "a"], "light")).toStrictEqual({ runClass: "light", gpu: true, name: "a", args: [] });
    expect(parse(TOOL, "p", ["--measure", "--gpu", "a"], undefined)).toStrictEqual({ runClass: "measure", gpu: true, name: "a", args: [] });
    expect(parse(TOOL, "p", ["a", "--gpu"], undefined)).toStrictEqual({ runClass: "heavy", name: "a", args: ["--gpu"] });
    expect(["--gpux", "--gpu "].map((flag) => parse(TOOL, "p", [flag, "a"], "light"))).toStrictEqual(["--gpux", "--gpu "].map((flag) => ({ error: `error: ${TOOL}: unknown option ${flag} (see: p --help)` })));
    expect(parse(TOOL, "p", ["-gpu", "a"], "light")).toStrictEqual({ error: `error: ${TOOL}: unknown option -gpu (see: p --help)` });
    expect(parse(TOOL, "p", ["x--gpu", "a"], "light")).toStrictEqual({ runClass: "light", name: "x--gpu", args: ["a"] });
    expect(parse(TOOL, "p", ["--gpu"], undefined)).toStrictEqual({ error: `error: ${TOOL}: no command given (see: p --help)` });
    expect(parse(TOOL, "p", ["--light", "--gpu", "--gpu", "true"], undefined)).toStrictEqual({ error: "error: orchard-gate: --gpu given twice; give it once (see: p --help)" });
    expect(parse(TOOL, "p", ["--light", "--heavy", "true"], undefined)).toStrictEqual({ error: "error: orchard-gate: two classes given (--light and --heavy); give one (see: p --help)" });
    expect(parse(TOOL, "p", ["--gpu", "--light", "--measure", "--gpu", "true"], undefined)).toStrictEqual({ error: "error: orchard-gate: two classes given (--light and --measure); give one (see: p --help)" });
    expect(parse(TOOL, "p", ["--heavy", "--heavy", "true"], undefined)).toStrictEqual({ error: "error: orchard-gate: two classes given (--heavy and --heavy); give one (see: p --help)" });
  });

  it("takes a declaration of cores and peak memory among the flags, each once, at each edge of its range", () => {
    expect(parse(TOOL, "p", ["--heavy", "--cores", "4", "--memory", "2048", "a"], undefined)).toStrictEqual({ runClass: "heavy", declared: { cores: 4, memoryMiB: 2048 }, name: "a", args: [] });
    expect(parse(TOOL, "p", ["--memory", "0", "--cores", "1", "--light", "a", "--cores", "9"], undefined)).toStrictEqual({ runClass: "light", declared: { cores: 1, memoryMiB: 0 }, name: "a", args: ["--cores", "9"] });
    expect([["--cores", "256"], ["--memory", "1048576"], ["--cores", "10"], ["--memory", "100"]].map((flags) => parse(TOOL, "p", [...flags, "a"], undefined))).toStrictEqual([
      { runClass: "heavy", declared: { cores: 256 }, name: "a", args: [] },
      { runClass: "heavy", declared: { memoryMiB: 1_048_576 }, name: "a", args: [] },
      { runClass: "heavy", declared: { cores: 10 }, name: "a", args: [] },
      { runClass: "heavy", declared: { memoryMiB: 100 }, name: "a", args: [] },
    ]);
    // None given: no declaration, so that the ticket declares the default.
    expect(parse(TOOL, "p", ["a"], undefined)).toStrictEqual({ runClass: "heavy", name: "a", args: [] });
  });

  it("refuses a declaration of cores or memory that is no whole number in its range, a missing one and a repeated one, each said whole", () => {
    const cores = (given: string): string => `error: ${TOOL}: --cores takes a whole number of cores from 1 to 256, without a leading zero (given: '${given}') (see: p --help)`;
    const memory = (given: string): string => `error: ${TOOL}: --memory takes a whole number of MiB from 0 to 1048576, without a leading zero (given: '${given}') (see: p --help)`;
    for (const given of ["0", "257", "04", "four", "2.5", "-1", "", " 4", "1e2"]) {
      expect([given, parse(TOOL, "p", ["--cores", given, "a"], undefined)]).toStrictEqual([given, { error: cores(given) }]);
    }
    for (const given of ["1048577", "01", "00", "-1", "lots", "1.5", ""]) {
      expect([given, parse(TOOL, "p", ["--memory", given, "a"], undefined)]).toStrictEqual([given, { error: memory(given) }]);
    }
    expect([parse(TOOL, "p", ["--cores"], undefined), parse(TOOL, "p", ["--light", "--memory"], undefined)]).toStrictEqual([
      { error: `error: ${TOOL}: --cores needs a number of cores (see: p --help)` },
      { error: `error: ${TOOL}: --memory needs a number of MiB (see: p --help)` },
    ]);
    expect([parse(TOOL, "p", ["--cores", "2", "--cores", "2", "a"], undefined), parse(TOOL, "p", ["--memory", "1", "--light", "--memory", "2", "a"], undefined)]).toStrictEqual([
      { error: `error: ${TOOL}: --cores given twice; give it once (see: p --help)` },
      { error: `error: ${TOOL}: --memory given twice; give it once (see: p --help)` },
    ]);
    // A flag's word given as its value is no number, and said as such.
    expect(parse(TOOL, "p", ["--cores", "--light", "a"], undefined)).toStrictEqual({ error: cores("--light") });
    // A value that could drive the terminal is shown escaped.
    expect(parse(TOOL, "p", ["--cores", "4\u001b[2J", "a"], undefined)).toStrictEqual({ error: cores("4\\u001b[2J") });
  });

  it("refuses --keep and --first as unknown options without the hooks that take them, wherever they come among the flags", () => {
    for (const args of [["--keep", "add", "/x"], ["--light", "--keep"], ["--heavy", "--first", "g", "a"], ["--first", "g", "--heavy", "a"], ["--gpu", "--first"]]) {
      const option = args.includes("--keep") ? "--keep" : "--first";
      expect([args, parse(TOOL, "./p.sh", args, undefined)]).toStrictEqual([args, { error: `error: ${TOOL}: unknown option ${option} (see: ./p.sh --help)` }]);
    }
  });

  it("refuses any other word opening with -- among the flags, wherever it comes, as an unknown option", () => {
    const cases: readonly (readonly [readonly string[], string])[] = [
      [["--bogus", "x"], "--bogus"],
      [["--light", "--bogus", "x"], "--bogus"],
      [["--gpu", "--heavy", "--helps"], "--helps"],
      [["--measure", "--light-ish", "x"], "--light-ish"],
      [["---", "x"], "---"],
    ];
    for (const [args, option] of cases) {
      expect([args, parse(TOOL, "./p.sh", args, undefined)]).toStrictEqual([args, { error: `error: ${TOOL}: unknown option ${option} (see: ./p.sh --help)` }]);
    }
  });

  it("takes a command opening with -- after a literal --, which ends the flags", () => {
    expect([
      parse(TOOL, "p", ["--light", "--", "--x", "a"], undefined),
      parse(TOOL, "p", ["--", "--"], "measure"),
      parse(TOOL, "p", ["--gpu", "--", "--light"], undefined),
      parse(TOOL, "p", ["--"], "light"),
    ]).toStrictEqual([
      { runClass: "light", name: "--x", args: ["a"] },
      { runClass: "measure", name: "--", args: [] },
      { runClass: "heavy", gpu: true, name: "--light", args: [] },
      { error: `error: ${TOOL}: no command given (see: p --help)` },
    ]);
  });

  it("still takes every option it knows, the hooks' with their hooks", () => {
    const grants = { help: ["g", "--help"], claim: () => undefined, drop: () => undefined };
    const keep = { form: () => ({ why: "--keep comes alone", help: ["k", "--keep", "--help"] }), run: async () => Promise.resolve(0) };
    expect([
      parse(TOOL, "p", ["--light", "x"], undefined),
      parse(TOOL, "p", ["--heavy", "x"], undefined),
      parse(TOOL, "p", ["--measure", "x"], undefined),
      parse(TOOL, "p", ["--gpu", "x"], "light"),
      parse(TOOL, "p", ["--reserve", "1", "--for", "1h"], undefined),
      parse(TOOL, "p", ["--keep", "add", "/k"], undefined, { keep }),
      parse(TOOL, "p", ["--heavy", "--first", "g1", "x"], undefined, { grants }),
    ]).toStrictEqual([
      { runClass: "light", name: "x", args: [] },
      { runClass: "heavy", name: "x", args: [] },
      { runClass: "measure", name: "x", args: [] },
      { runClass: "light", gpu: true, name: "x", args: [] },
      { error: reserveForm(TOOL, "p") },
      { error: `error: ${TOOL}: --keep comes alone (see: k --keep --help)` },
      { runClass: "heavy", first: { id: "g1", grants }, name: "x", args: [] },
    ]);
  });

  it("quotes the hooks' hints as it quotes its own, each word one shell word, so that each runs as written", () => {
    const grants = { help: ["node", "/opt/a b/it's grant.ts", "--help"], claim: () => undefined, drop: () => undefined };
    const keep = { form: (script: string) => ({ why: "--keep comes alone", help: [script, "--keep", "--help"] }), run: async () => Promise.resolve(0) };
    const hint = "node '/opt/a b/it'\\''s grant.ts' --help";
    expect([
      parse(TOOL, "/x y/kiln", ["--keep", "add", "/k"], undefined, { keep }),
      parse(TOOL, "p", ["--heavy", "--first", "g1", "--first", "g2", "x"], undefined, { grants }),
      parse(TOOL, "p", ["--heavy", "--first"], undefined, { grants }),
      parse(TOOL, "p", ["--heavy", "--gpu", "--first", "g1", "x"], undefined, { grants }),
    ]).toStrictEqual([
      { error: `error: ${TOOL}: --keep comes alone (see: '/x y/kiln' --keep --help)` },
      { error: `error: ${TOOL}: --first given twice; give it once (see: ${hint})` },
      { error: `error: ${TOOL}: --first needs a grant's id (see: ${hint})` },
      { error: `error: ${TOOL}: --first goes right after --heavy, here after --gpu (see: ${hint})` },
    ]);
  });
});

describe("a command the lock cannot start", () => {
  it("is one error line under the settings' name, the command and the cause escaped, 127 when not found and 126 otherwise", () => {
    const missing = Object.assign(new Error("spawn ./x ENOENT"), { code: "ENOENT" });
    const denied = Object.assign(new Error("spawn ./y EACCES"), { code: "EACCES" });
    expect([startRefusal("kiln-gate", "./x", missing), startRefusal("kiln-gate", "./y", denied), startRefusal("kiln-gate", "a\u001bb", new Error("odd\nline"))]).toStrictEqual([
      { line: "error: kiln-gate: cannot start ./x: spawn ./x ENOENT", code: 127 },
      { line: "error: kiln-gate: cannot start ./y: spawn ./y EACCES", code: 126 },
      { line: "error: kiln-gate: cannot start a\\u001bb: odd\\u000aline", code: 126 },
    ]);
  });
});

describe("the settings", () => {
  it("are the values of the invented project's settings file, the store beside a lock the environment sets, else under HOME", () => {
    expect(kilnSettings({ HOME: "/h" })).toStrictEqual({
      lock: "/tmp/kiln.lock",
      pollMs: 5000,
      calm: undefined,
      disturbersFile: KILN_DISTURBERS,
      disturbersRequired: true,
      ceilingFile: "/tmp/kiln.maxload",
      floorFile: "/tmp/kiln.minmem",
      diskFile: "/tmp/kiln.mindisk",
      slotsFile: "/tmp/kiln.lightslots",
      heavyFile: undefined,
      stateDir: "/h/.local/state/kiln",
      sharedPollMs: 2000,
      readTimeoutMs: 10_000,
    });
    // A lock the environment sets is a plain override: it reads the settings' disturbers as any lock does, or the file it is given.
    expect([kilnSettings({ KILN_LOCK: "/l" }).disturbersFile, kilnSettings({ KILN_LOCK: "/l", KILN_DISTURBERS_FILE: "/d" }).disturbersFile, kilnSettings({ KILN_DISTURBERS_FILE: "/d" }).disturbersFile]).toStrictEqual([KILN_DISTURBERS, "/d", "/d"]);
    // Only the settings' file must exist: a file the environment names may be missing (none, then).
    expect([kilnSettings({ KILN_LOCK: "/l" }).disturbersRequired, kilnSettings({ KILN_LOCK: "/l", KILN_DISTURBERS_FILE: "/d" }).disturbersRequired, kilnSettings({ KILN_DISTURBERS_FILE: "/d" }).disturbersRequired]).toStrictEqual([true, false, false]);
    expect(kilnSettings({ KILN_CALM_PROCESS: "c" }).calm).toStrictEqual({ name: "c", from: "KILN_CALM_PROCESS" });
    // Without HOME, the store under it is unset: the lock's path with .state added.
    expect(kilnSettings({}).stateDir).toBe("/tmp/kiln.lock.state");
    expect(kilnSettings({ KILN_LOCK: "/l", KILN_POLL: "0.1" })).toMatchObject({ lock: "/l", pollMs: 100, stateDir: "/l.state" });
    expect(kilnSettings({ KILN_LOCK: "/l", KILN_STATE_DIR: "/s" }).stateDir).toBe("/s");
  });

  it("read an empty variable as unset, as a shell's ${VAR:-default} does, for every variable they read", () => {
    /** A value each variable may hold, other than empty. */
    const given = (name: string): string => new Map([["POLL", "1"], ["CALM_PROCESS", "calm2"], ["CLASS", "light"], ["LOAD_CEILING", "3"]]).get(name) ?? "/x";
    for (const name of VARIABLES.map((variable) => `KILN_${variable}`)) {
      expect([name, kilnSettings({ HOME: "/h", [name]: "" })]).toStrictEqual([name, kilnSettings({ HOME: "/h" })]);
      expect([name, kilnSettings({ HOME: "/h", KILN_LOCK: "/l", [name]: "" })]).toStrictEqual([name, kilnSettings({ HOME: "/h", KILN_LOCK: name === "KILN_LOCK" ? "" : "/l" })]);
    }
    // The control: the variables these settings read are the ones a value changes them by, so that the loop above reached each.
    const read = VARIABLES.filter((variable) => JSON.stringify(kilnSettings({ HOME: "/h", KILN_LOCK: "/l", [`KILN_${variable}`]: given(variable) })) !== JSON.stringify(kilnSettings({ HOME: "/h", KILN_LOCK: "/l" })));
    expect(read).toStrictEqual(["LOCK", "STATE_DIR", "POLL", "LOAD_CEILING_FILE", "MEMORY_FLOOR_FILE", "DISK_FLOOR_FILE", "LIGHT_SLOTS_FILE", "HEAVY_SLOTS_FILE", "DISTURBERS_FILE", "CALM_PROCESS"]);
  });

  it("read the settings' own lock, set explicitly, as the settings': its store, and another lock's store beside it", () => {
    expect(kilnSettings({ HOME: "/h", KILN_LOCK: "/tmp/kiln.lock" })).toStrictEqual(kilnSettings({ HOME: "/h" }));
    expect(kilnSettings({ HOME: "/h", KILN_LOCK: "/tmp/kiln.lock2" }).stateDir).toBe("/tmp/kiln.lock2.state");
  });

  it("name a lock that is no absolute path to a lock as a usage error, and a store set beside the settings' own lock", () => {
    const kiln = { prefix: "KILN_", name: TOOL, lock: "/tmp/kiln.lock" };
    // An alias of a path (a doubled slash, a . or a .. inside it) is refused too: one lock, one name, one store.
    for (const bad of ["x", "./x", "~/x", "/l/", "/", "/l/.", "/l/..", "\u001b[2J", "/tmp//kiln.lock", "/tmp/./kiln.lock", "/tmp/x/../kiln.lock"]) {
      expect([bad, settingUsage({ KILN_LOCK: bad }, kiln, "p")]).toStrictEqual([bad, `error: ${TOOL}: KILN_LOCK must be an absolute path to the lock, written without . or .. or a doubled /, its last part a name (given: '${escaped(bad, 40)}') (see: p --help)`]);
    }
    // A ceiling the variable gives that is no load is refused, never passed over for the settings' own.
    for (const bad of ["x", "7.125", "1e3", " 8", "-1", "8.", "OFF", "Off", "of", "offf"]) {
      expect([bad, settingUsage({ KILN_LOAD_CEILING: bad }, kiln, "p")]).toStrictEqual([bad, `error: ${TOOL}: KILN_LOAD_CEILING must be a load: digits, then at most one point and two digits, as 8 or 7.5, or off for no load bound (given: '${escaped(bad, 40)}') (see: p --help)`]);
    }
    expect(["8", "7.5", "0.25", "off", "", undefined].map((good) => settingUsage({ KILN_LOAD_CEILING: good }, kiln, "p"))).toStrictEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
    for (const good of ["/l", "/a b/lock", "/tmp/kiln.lock", "", undefined]) {
      expect([good, settingUsage({ KILN_LOCK: good }, kiln, "p")]).toStrictEqual([good, undefined]);
    }
    // One store per lock: a store set beside the settings' lock would let two locks share one queue.
    const refused = `error: ${TOOL}: KILN_STATE_DIR is read only beside a lock KILN_LOCK names in place of the settings' (/tmp/kiln.lock), so that each lock keeps one store (see: p --help)`;
    expect([settingUsage({ KILN_STATE_DIR: "/s" }, kiln, "p"), settingUsage({ KILN_STATE_DIR: "/s", KILN_LOCK: "/tmp/kiln.lock" }, kiln, "p"), settingUsage({ KILN_STATE_DIR: "/s", KILN_LOCK: "/l" }, kiln, "p"), settingUsage({ KILN_STATE_DIR: "" }, kiln, "p")]).toStrictEqual([refused, refused, undefined, undefined]);
  });

  it("name a declaration of cores or memory that is no whole number in its range as a usage error, an empty one unset", () => {
    const kiln = { prefix: "KILN_", name: TOOL, lock: "/tmp/kiln.lock" };
    for (const bad of ["0", "257", "04", "x", " 4", "2.5"]) {
      expect([bad, settingUsage({ KILN_CORES: bad }, kiln, "p")]).toStrictEqual([bad, `error: ${TOOL}: KILN_CORES must be a whole number of cores from 1 to 256, without a leading zero (given: '${escaped(bad, 40)}') (see: p --help)`]);
    }
    for (const bad of ["1048577", "01", "-1", "x"]) {
      expect([bad, settingUsage({ KILN_MEMORY: bad }, kiln, "p")]).toStrictEqual([bad, `error: ${TOOL}: KILN_MEMORY must be a whole number of MiB from 0 to 1048576, without a leading zero (given: '${escaped(bad, 40)}') (see: p --help)`]);
    }
    expect(["1", "256", "", undefined].map((good) => settingUsage({ KILN_CORES: good, KILN_MEMORY: good === "256" ? "1048576" : "0" }, kiln, "p"))).toStrictEqual([undefined, undefined, undefined, undefined]);
  });

  it("name a pause that is no number of seconds as a usage error, and accept every number sleep takes", () => {
    for (const name of ["KILN_POLL"]) {
      for (const bad of ["x", "5s", "-1", "1e3", " 5", "0x10", "1.", ".5", "NaN", "Infinity", "\u001b[2J"]) {
        expect([name, bad, settingUsage({ [name]: bad }, { prefix: "KILN_", name: TOOL, lock: "/tmp/kiln.lock" }, "p")]).toStrictEqual([name, bad, `error: ${TOOL}: ${name} must be a number of seconds from 0.1 to 86400, as 5 or 0.1 (given: '${escaped(bad, 40)}') (see: p --help)`]);
      }
      // A poll under a tenth of a second would wait all but busily (`POLL_LEAST_MS`); one past a day is past the ceiling (`POLL_MOST_S`).
      for (const bad of ["0", "0.0", "0.001", "0.099", "86400.5", "86401"]) {
        expect([name, bad, settingUsage({ [name]: bad }, { prefix: "KILN_", name: TOOL, lock: "/tmp/kiln.lock" }, "p")]).toStrictEqual([name, bad, `error: ${TOOL}: ${name} must be a number of seconds from 0.1 to 86400, as 5 or 0.1 (given: '${bad}') (see: p --help)`]);
      }
      for (const good of ["5", "0.1", "12.25", "86400", "", undefined]) {
        expect([name, good, settingUsage({ [name]: good }, { prefix: "KILN_", name: TOOL, lock: "/tmp/kiln.lock" }, "p")]).toStrictEqual([name, good, undefined]);
      }
    }
  });

  it("name the session and a ticket within the store's ids", () => {
    expect([sessionOf({ KILN_SESSION: "audio-3" }, "/c", { prefix: "KILN_" }), sessionOf({ KILN_SESSION: "" }, "/c", { prefix: "KILN_" }), sessionOf({}, "/c", { prefix: "KILN_" })]).toStrictEqual(["audio-3", "/c", "/c"]);
    const gits = new Set(["/a/clone", "/a/clone/sub/worktree"]);
    expect(["/a/clone", "/a/clone/x/y", "/a/clone/sub/worktree/z", "/b/c", "/"].map((cwd) => checkoutOf(cwd, (dir) => gits.has(dir)))).toStrictEqual(["/a/clone", "/a/clone", "/a/clone/sub/worktree", "/b/c", "/"]);
    expect(ticketId("Mac mini.local", 42, "ab-cd-ef")).toBe("Mac_mini.local-42-abcdef");
    expect(ticketId("h".repeat(200), 42, "t".repeat(40))).toBe(`${"h".repeat(64)}-42-${"t".repeat(12)}`);
    expect(ticketId("", 42, "")).toBe("-42-");
    expect(["Mac mini.local", "h".repeat(200), "", ".", "é/..", "a\nb"].map((host) => validId(ticketId(host, 2 ** 53 - 1, "z".repeat(99))))).toStrictEqual([true, true, true, true, true, true]);
    expect([AGEING_MS, MUTEX_MS, RETRY_MS]).toStrictEqual([10_800_000, 10_000, 100]);
  });
});

describe("run", () => {
  it("refuses a pause that is no number with exit 2 and one line, before it waits or runs anything, whatever it is asked", async () => {
    for (const args of [["true"], ["--light", "true"], ["--measure", "true"], ["--reserve", "1", "--for", "1h"], ["--keep", "add", "/x"]]) {
      const fake = machine();
      fake.env["KILN_POLL"] = "soon";
      expect(await runs(fake, args)).toBe(2);
      expect([args, fake.err]).toStrictEqual([args, ["error: kiln-gate: KILN_POLL must be a number of seconds from 0.1 to 86400, as 5 or 0.1 (given: 'soon') (see: kiln-gate.sh --help)"]]);
      expect(fake.commands).toStrictEqual([]);
    }
  });

  it("runs as heavy with an empty class variable", async () => {
    const fake = machine();
    fake.env["KILN_CLASS"] = "";
    let seen = "";
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        seen = readFileSync(join(fake.lock, "class"), "utf8");
        const started = fake.io.start(command, rest, env, tool);
        fake.end(0);
        return started;
      },
    };
    expect(await run(["p", "sh", "-c", "true"], io)).toBe(0);
    expect([seen, fake.err]).toStrictEqual(["heavy\n", []]);
  });

  it("prints its usage on stdout for --help, exit 0, running nothing, and refuses --help with more words, exit 2", async () => {
    const fake = machine();
    expect(await runs(fake, ["--help"])).toBe(0);
    expect([fake.out, fake.err, fake.commands]).toStrictEqual([
      [
        [
          `usage: ${fake.script} [--light | --heavy | --measure] [--gpu] [--] <command> [<argument>...]`,
          `       ${fake.script} --reserve <pid> --for <duration>`,
          `       ${fake.script} --mode show | --mode set <mode> | --mode clear`,
          `       ${fake.script} --help`,
          "Runs <command> once the machine has room for its class, heavy unless a class flag or KILN_CLASS says",
          "otherwise, and exits with its code. A command that opens with -- comes after a literal --.",
          "Among the flags, --cores <n> and --memory <MiB> declare the cores and the peak memory it needs: a claim written",
          "into its ticket and trusted, which nothing measures or enforces while it runs.",
          "",
        ].join("\n"),
      ],
      [],
      [],
    ]);
    expect(await runs(fake, ["--help", "x"])).toBe(2);
    expect([fake.err, fake.commands]).toStrictEqual([[`error: kiln-gate: --help takes no other word (see: ${fake.script} --help)`], []]);
  });

  it("names in its usage the forms its hooks add", async () => {
    const fake = machine({
      sharedParents: [],
      grants: { help: ["kiln grant", "--help"], claim: () => undefined, drop: () => undefined },
      keep: { form: () => ({ why: "--keep comes alone", help: ["k"] }), run: async () => Promise.resolve(0) },
    });
    expect(await runs(fake, ["--help"])).toBe(0);
    expect(fake.out.join("").split("\n").slice(0, 6)).toStrictEqual([
      `usage: ${fake.script} [--light | --heavy | --measure] [--gpu] [--] <command> [<argument>...]`,
      `       ${fake.script} --heavy --first <grant> [--gpu] [--] <command> [<argument>...]   (see: 'kiln grant' --help)`,
      `       ${fake.script} --reserve <pid> --for <duration>`,
      `       ${fake.script} --mode show | --mode set <mode> | --mode clear`,
      `       ${fake.script} --keep ...   (see: ${fake.script} --keep --help)`,
      `       ${fake.script} --help`,
    ]);
  });

  it("refuses an unknown option with exit 2 and its one line, the command not run", async () => {
    const fake = machine();
    expect(await runs(fake, ["--light", "--bogus", "true"])).toBe(2);
    expect([fake.err, fake.commands]).toStrictEqual([[`error: kiln-gate: unknown option --bogus (see: ${fake.script} --help)`], []]);
  });

  it("refuses a usage error with exit 2 and one line", async () => {
    const fake = machine();
    fake.env["KILN_CLASS"] = "quick";
    expect(await runs(fake, ["true"])).toBe(2);
    expect(fake.err).toStrictEqual([`error: kiln-gate: unknown class 'quick' (light, heavy or measure) (see: ${fake.script} --help)`]);
    // A home of its own: a run that went on past the refusal would make its places in this scratch, never the real lock.
    expect(await run([], { ...fake.io, env: { HOME: dirname(fake.lock) } })).toBe(2);
    expect(fake.err.at(-1)).toBe("error: machine-gate: no command given (see: machine-gate --help)");
  });

  it("gives every usage refusal exit 2, nothing run, and one line in the one form, its hint the entry's --help", async () => {
    const refusals: readonly (readonly [readonly string[], Readonly<Record<string, string>>])[] = [
      [["--bogus", "true"], {}],
      [["-h"], {}],
      [["true"], { KILN_CLASS: "quick" }],
      [["--light", "--help"], {}],
      [[], {}],
      [["--light", ""], {}],
      [["--light", "--heavy", "true"], {}],
      [["--gpu", "--gpu", "true"], {}],
      [["--light", "--reserve", "7", "--for", "1h"], {}],
      [["--reserve", "x", "--for", "1h"], {}],
      [["--reserve", "7", "--for", "5h"], {}],
      [["--reserve", "7"], {}],
      [["--mode", "bogus"], {}],
      [["--mode", "set", "nowhere"], {}],
      [["--keep", "add", "/x"], {}],
      [["--heavy", "--first", "g", "true"], {}],
    ];
    const seen = await Promise.all(
      refusals.map(async ([args, extra]) => {
        const fake = machine();
        Object.assign(fake.env, extra);
        const code = await runs(fake, args);
        return [args.join(" "), code, fake.err.length, inUsageForm(fake.err[0] ?? "", "kiln-gate", fake.script), fake.commands];
      }),
    );
    expect(seen).toStrictEqual(refusals.map(([args]) => [args.join(" "), 2, 1, true, []]));
  });

  it("builds every usage hint of the lock through its one builder: no module but words.ts writes the hint by hand", () => {
    const dir = new URL("../src/lock/", import.meta.url);
    const byHand = readdirSync(dir)
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => readFileSync(new URL(file, dir), "utf8").includes("(see: ${script} --help)"));
    // The control: the builder itself holds the form, so that the search can find it.
    expect(byHand).toStrictEqual(["words.ts"]);
  });

  it("tells a usage line from a line out of its form: the law's own refusals", () => {
    expect([
      inUsageForm("error: kiln-gate: two classes given; give one", "kiln-gate", "p"),
      inUsageForm("error: kiln-gate:  (see: p --help)", "kiln-gate", "p"),
      inUsageForm("error: kiln-gate: no command (see: q --help)", "kiln-gate", "p"),
      inUsageForm("error: other-gate: no command (see: p --help)", "kiln-gate", "p"),
      inUsageForm("error: kiln-gate: no\ncommand (see: p --help)", "kiln-gate", "p"),
      inUsageForm("error: kiln-gate: no command (see: p --help) ", "kiln-gate", "p"),
      inUsageForm("error: kiln-gate: no command (see: p --help)", "kiln-gate", "p"),
    ]).toStrictEqual([false, false, false, false, false, false, true]);
  });

  it("runs a heavy command holding the lock, its place written one file per field, its child named, and gives its exit code", async () => {
    const fake = machine();
    let seen: readonly string[] = [];
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        seen = ["pid", "command", "class", "holder"].map((name) => readFileSync(join(fake.lock, name), "utf8"));
        const started = fake.io.start(command, rest, env, tool);
        seen = [...seen, readdirSync(join(fake.state, "queue")).join(",")];
        fake.end(3);
        return started;
      },
    };
    expect(await run(["p", "sh", "-c", "exit 3"], io)).toBe(3);
    // Its own start time beside its pid, so that a pid given again never keeps the place.
    expect(seen.slice(0, 4)).toStrictEqual(["100\n", "sh -c exit 3\n", "heavy\n", '{"pid":100,"started":"Sun Nov 29 9:00:00 2026"}']);
    expect(seen[4]).toBe("");
    expect(fake.commands).toStrictEqual([{ command: ["sh", "-c", "exit 3"], held: `${fake.lock} 100` }]);
    expect([existsSync(fake.lock), readdirSync(join(fake.state, "queue")), events(fake), fake.err]).toStrictEqual([false, [], ["started", "ended"], []]);
    const ended = readFileSync(join(fake.state, "log.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line): unknown => JSON.parse(line));
    expect(ended[1]).toMatchObject({ host: "host one", pid: 100, code: 3, ms: 0 });
    expect(ended[0]).toMatchObject({ runClass: "heavy", session: fake.io.cwd, child: CHILD, place: fake.lock, waitedMs: 0 });
  });

  it("writes the child it started into its place, and none when the command could not start", async () => {
    const fake = machine();
    let child = "";
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        const started = fake.io.start(command, rest, env, tool);
        queueMicrotask(() => {
          child = readFileSync(join(fake.lock, "child"), "utf8");
          fake.end(0);
        });
        return started;
      },
    };
    expect(await run(["p", "x"], io)).toBe(0);
    expect(JSON.parse(child)).toStrictEqual({ pid: CHILD, started: "Sun Nov 29 9:00:05 2026" });
    fake.childPid = undefined;
    let none = true;
    const failing: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        const started = fake.io.start(command, rest, env, tool);
        none = !existsSync(join(fake.lock, "child"));
        return started;
      },
    };
    expect(await run(["p", "missing"], failing)).toBe(127);
    expect(none).toBe(true);
  });

  it("reads again the child ps could not read, writing it once read", async () => {
    const fake = machine();
    fake.unread.add(CHILD);
    let identified = 0;
    let child = "";
    fake.onIdentify.set(CHILD, () => {
      identified += 1;
      if (identified === 3) {
        fake.unread.delete(CHILD);
        queueMicrotask(() => {
          child = readFileSync(join(fake.lock, "child"), "utf8");
          fake.end(0);
        });
      }
    });
    expect(await run(["p", "x"], fake.io)).toBe(0);
    expect(identified).toBe(3);
    expect(fake.pauses).toStrictEqual([100, 100]);
    expect(JSON.parse(child)).toStrictEqual({ pid: CHILD, started: "Sun Nov 29 9:00:05 2026" });
    expect(fake.err).toStrictEqual([]);
  });

  it("says it cannot keep the place of a child ps never read, after ten readings a tenth of a second apart", async () => {
    const fake = machine();
    fake.unread.add(CHILD);
    let identified = 0;
    let child = true;
    fake.onIdentify.set(CHILD, () => {
      identified += 1;
    });
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        const started = fake.io.start(command, rest, env, tool);
        queueMicrotask(() => {
          fake.end(0);
        });
        return { pid: started.pid, ended: started.ended.then((code) => ((child = existsSync(join(fake.lock, "child"))), code)) };
      },
    };
    expect(await run(["p", "x"], io)).toBe(0);
    expect(identified).toBe(10);
    expect(fake.pauses).toStrictEqual([100, 100, 100, 100, 100, 100, 100, 100, 100]);
    expect(child).toBe(false);
    expect(fake.err).toStrictEqual([`kiln-gate: cannot read the start time of its command (pid ${String(CHILD)}): spawnSync ps EAGAIN; its place is not kept if this run is killed`]);
    const log = readFileSync(join(fake.state, "log.jsonl"), "utf8");
    expect(log).toContain(`"event":"child unread","child":${String(CHILD)},"why":"spawnSync ps EAGAIN"`);
  });

  it("holds its place to its command's end when its start time cannot be written, says so once, and exits with its command's code", async () => {
    const fake = machine();
    let heldWhileRunning: boolean | undefined;
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        const started = fake.io.start(command, rest, env, tool);
        // The write of the child's start time meets a directory in its place: EISDIR, as a full or failing disk would refuse it.
        mkdirSync(join(fake.lock, "child"));
        return started;
      },
      err: (text) => {
        fake.io.err(text);
        if (text.includes("cannot write the start time")) {
          heldWhileRunning = existsSync(join(fake.lock, "pid"));
          queueMicrotask(() => {
            fake.end(7);
          });
        }
      },
    };
    expect(await run(["p", "x"], io)).toBe(7);
    expect([heldWhileRunning, existsSync(fake.lock), fake.err]).toStrictEqual([
      true,
      false,
      [`kiln-gate: cannot write the start time of its command (pid ${String(CHILD)}): EISDIR: illegal operation on a directory, open '${join(fake.lock, "child")}'; its place is not kept if this run is killed`],
    ]);
    expect(events(fake)).toStrictEqual(["child unwritten", "started", "ended"]);
  });

  it("gives its place back at once when a file of the place cannot be written, its command never started", async () => {
    const fake = machine();
    let planted = false;
    const io: RunIo = {
      ...fake.io,
      now: () => {
        // Once the place is taken: a directory where its class file goes, so that the write meets EISDIR.
        if (!planted && existsSync(fake.lock)) {
          planted = true;
          mkdirSync(join(fake.lock, "class"));
        }
        return fake.io.now();
      },
    };
    const ran = await run(["p", "x"], io).then(
      (code) => ({ code }),
      (error: unknown) => ({ error }),
    );
    const path = join(fake.lock, "class");
    // The run's own error passes on, Node's for the write, and the place is gone though no command ran.
    const refused = Object.assign(new Error(`EISDIR: illegal operation on a directory, open '${path}'`), { errno: -21, code: "EISDIR", syscall: "open", path });
    expect([planted, ran, existsSync(fake.lock), fake.commands]).toStrictEqual([true, { error: refused }, false, []]);
  });

  it("reads once a child already gone: nothing to keep, nothing said", async () => {
    const fake = machine();
    fake.started.delete(CHILD);
    let identified = 0;
    fake.onIdentify.set(CHILD, () => {
      identified += 1;
    });
    expect(await runs(fake, ["p", "x"])).toBe(0);
    expect(identified).toBe(1);
    expect(fake.pauses).toStrictEqual([]);
    expect(fake.err).toStrictEqual([]);
  });

  it("passes the environment on without its unset variables, the holder added", async () => {
    const fake = machine();
    let env: Readonly<Record<string, string>> = {};
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, given, tool) => {
        env = given;
        const started = fake.io.start(command, rest, given, tool);
        fake.end(0);
        return started;
      },
    };
    await run(["p", "x"], io);
    expect([env["KEPT"], "DROPPED" in env, env["KILN_HELD"]]).toStrictEqual(["yes", false, `${fake.lock} 100`]);
  });

  it("holds the GPU slot beside its class's, written one file per field, tells its command, and releases both", async () => {
    for (const [flag, place] of [["--light", "LOCK.light.1"], ["--heavy", "LOCK"], ["--measure", "LOCK"]] as const) {
      const fake = machine();
      const gpu = `${fake.lock}.gpu`;
      const at = place.replace("LOCK", fake.lock);
      let seen: readonly string[] = [];
      let env: Readonly<Record<string, string>> = {};
      fake.env["KILN_GPU"] = `${gpu} 1`;
      const io: RunIo = {
        ...fake.io,
        start: (command, rest, given, tool) => {
          env = given;
          seen = [at, gpu].flatMap((dir) => ["pid", "command", "class", "holder"].map((name) => readFileSync(join(dir, name), "utf8")));
          const started = fake.io.start(command, rest, given, tool);
          fake.end(4);
          return started;
        },
      };
      expect(await run(["p", flag, "--gpu", "sh", "-c", "exit 4"], io)).toBe(4);
      const written = ["100\n", "sh -c exit 4\n", `${flag.slice(2)}\n`, '{"pid":100,"started":"Sun Nov 29 9:00:00 2026"}'];
      expect(seen).toStrictEqual([...written, ...written]);
      expect([env["KILN_GPU"], env["KILN_HELD"]]).toStrictEqual([`${gpu} 100`, `${fake.lock} 100`]);
      expect(JSON.parse(readFileSync(join(fake.state, "log.jsonl"), "utf8").trim().split("\n")[0] ?? "")).toMatchObject({ gpu: true, place: at });
      expect([existsSync(at), existsSync(gpu), fake.err]).toStrictEqual([false, false, []]);
    }
  });

  it("names its child in the GPU slot as in its class's, so that the orphan rule keeps both", async () => {
    const fake = machine();
    const gpu = `${fake.lock}.gpu`;
    let named: readonly string[] = [];
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        const started = fake.io.start(command, rest, env, tool);
        return {
          pid: started.pid,
          ended: new Promise<number>((done) => {
            setImmediate(() => {
              // Read without throwing, and always settled: a place without its child fails the assertion below, never hangs the run.
              named = [fake.lock, gpu].map((place) => (existsSync(join(place, "child")) ? readFileSync(join(place, "child"), "utf8") : "no child"));
              done(0);
            });
          }),
        };
      },
    };
    expect(await run(["p", "--heavy", "--gpu", "x"], io)).toBe(0);
    const child = JSON.stringify({ pid: CHILD, started: "Sun Nov 29 9:00:05 2026" });
    expect(named).toStrictEqual([child, child]);
  });

  it("keeps a GPU slot a crashed supervisor holds for its live child, logged once, and takes it once the child is gone", async () => {
    const fake = machine();
    const gpu = `${fake.lock}.gpu`;
    const orphan: Child = { pid: 901, started: "s901" };
    fake.started.set(orphan.pid, orphan.started);
    mkdirSync(gpu);
    writeFileSync(join(gpu, "pid"), "7");
    writeFileSync(join(gpu, "child"), JSON.stringify(orphan));
    fake.steps.push(() => undefined, () => {
      fake.started.delete(orphan.pid);
    });
    expect(await runs(fake, ["--light", "--gpu", "x"])).toBe(0);
    expect(events(fake)).toStrictEqual(["orphaned child of a crashed supervisor", "waiting", "started", "ended"]);
    // Held at the first two polls, its child alive; reaped at the third, once the child is gone; taken at the fourth.
    expect(fake.sleeps.length).toBe(3);
  });

  it("waits behind a GPU ticket ahead when the GPU slot is stale, since that ticket can go", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    fake.started.set(8, "s8");
    queued(fake, foreign("gpu-ahead", 55, "light", { enqueuedAt: 1, gpu: true }));
    mkdirSync(`${fake.lock}.light.1`);
    writeFileSync(join(`${fake.lock}.light.1`, "pid"), "8");
    mkdirSync(`${fake.lock}.gpu`);
    writeFileSync(join(`${fake.lock}.gpu`, "pid"), "77");
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "gpu-ahead.json"));
    });
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect(fake.err[0]).toBe(`kiln-gate: waiting, light (1 queued ahead, ${AT_REST})`);
  });

  it("makes the store first, the user's alone, when the lock lies in it, so that the lock's directory exists", async () => {
    const fake = machine();
    const store = join(dirname(fake.lock), "own-store");
    fake.env["KILN_LOCK"] = join(store, "lock");
    fake.env["KILN_STATE_DIR"] = store;
    expect(existsSync(store)).toBe(false);
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect(statSync(store).mode & 0o777).toBe(0o700);
  });

  it("makes a store nested in directories that do not exist yet, and uses one that exists, when the lock lies in it", async () => {
    const fake = machine();
    const store = join(dirname(fake.lock), "deep", "own-store");
    fake.env["KILN_LOCK"] = join(store, "lock");
    fake.env["KILN_STATE_DIR"] = store;
    expect(existsSync(dirname(store))).toBe(false);
    expect([await runs(fake, ["--light", "x"]), await runs(fake, ["--light", "x"]), statSync(store).mode & 0o777, fake.commands.length]).toStrictEqual([0, 0, 0o700, 2]);
  });

  it("passes no GPU marker on without --gpu, not even one its environment holds, and takes no GPU slot", async () => {
    const fake = machine();
    fake.env["KILN_GPU"] = `${fake.lock}.gpu 1`;
    let env: Readonly<Record<string, string>> = {};
    let gpuHeld = true;
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, given, tool) => {
        env = given;
        gpuHeld = existsSync(`${fake.lock}.gpu`);
        const started = fake.io.start(command, rest, given, tool);
        fake.end(0);
        return started;
      },
    };
    expect(await run(["p", "--light", "x"], io)).toBe(0);
    expect(["KILN_GPU" in env, gpuHeld, env["KEPT"]]).toStrictEqual([false, false, "yes"]);
  });

  it("gives its slot or the lock back and waits while another run holds the GPU, naming it, then takes both", async () => {
    for (const [flag, place] of [["--light", ".light.1"], ["--heavy", ""], ["--measure", ""]] as const) {
      const fake = machine();
      const gpu = `${fake.lock}.gpu`;
      fake.started.set(7, "s7");
      mkdirSync(gpu);
      writeFileSync(join(gpu, "pid"), "7");
      writeFileSync(join(gpu, "command"), "cargo test -p kiln-gpu\n");
      let heldWhileWaiting: boolean | undefined;
      let marks: unknown[] = [];
      fake.steps.push(() => {
        heldWhileWaiting = existsSync(`${fake.lock}${place}`);
        // Its ticket says it waits for the GPU, so that the queue tells it apart from the runs it must not hold back.
        marks = readdirSync(join(fake.state, "queue")).map((file): unknown => {
          const value: unknown = JSON.parse(readFileSync(join(fake.state, "queue", file), "utf8"));
          return typeof value === "object" && value !== null && "gpu" in value ? value.gpu : "no mark";
        });
        rmSync(gpu, { recursive: true });
        // A measure's guard sleeps once more while its command runs: that sleep reads nothing, so that what the wait saw stays.
      }, () => undefined);
      let both: readonly boolean[] = [];
      const io: RunIo = {
        ...fake.io,
        start: (command, rest, given, tool) => {
          both = [existsSync(`${fake.lock}${place}`), existsSync(gpu)];
          const started = fake.io.start(command, rest, given, tool);
          fake.end(0);
          return started;
        },
      };
      expect(await run(["p", "--gpu", flag, "x"], io)).toBe(0);
      expect([heldWhileWaiting, both, marks]).toStrictEqual([false, [true, true], [true]]);
      expect(waits(fake)).toStrictEqual([["gpu", "a GPU run is going"]]);
      expect(fake.err).toStrictEqual([`kiln-gate: waiting, ${flag.slice(2)} on the GPU (a GPU run is going, free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: nobody, GPU held by: cargo test -p kiln-gpu)`]);
    }
  });

  it("reaps a GPU slot whose holder is gone, then takes it at the next poll", async () => {
    const fake = machine();
    const gpu = `${fake.lock}.gpu`;
    mkdirSync(gpu);
    writeFileSync(join(gpu, "pid"), "77");
    expect(await runs(fake, ["--light", "--gpu", "x"])).toBe(0);
    expect([fake.commands.length, existsSync(gpu), fake.sleeps.length]).toStrictEqual([1, false, 1]);
    expect(fake.err).toStrictEqual(["kiln-gate: waiting, light on the GPU (a GPU run is going, free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: nobody, GPU held by: nobody)"]);
  });

  it("shows the holders' commands in the waiting line escaped and cut at HOLDER_SHOWN characters, one line whatever they hold", async () => {
    const fake = machine();
    const hostile = `sh -c 'a\nb'\u001b[2J\u202e${"x".repeat(300)}\n`;
    // A live holder of both places, so that neither is reaped before the waiting line names it; the GPU given back at the first poll.
    fake.started.set(77, "s77");
    for (const place of [fake.lock, `${fake.lock}.gpu`]) {
      mkdirSync(place);
      writeFileSync(join(place, "pid"), "77");
      writeFileSync(join(place, "command"), hostile);
    }
    fake.steps.push(
      () => {
        rmSync(`${fake.lock}.gpu`, { recursive: true });
      },
      () => undefined,
    );
    // Sixteen characters before the run of x, so 184 of them within the 200 shown.
    const shown = `sh -c 'a\\u000ab'\\u001b[2J\\u202e${"x".repeat(184)}…`;
    expect(HOLDER_SHOWN).toBe(200);
    await runs(fake, ["--light", "--gpu", "x"]);
    expect(fake.err[0]).toBe(`kiln-gate: waiting, light on the GPU (a GPU run is going, free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: ${shown}, GPU held by: ${shown})`);
  });

  it("says a holder whose command cannot be read in the waiting line, with why", async () => {
    const fake = machine();
    fake.started.set(77, "s77");
    for (const place of [fake.lock, `${fake.lock}.gpu`]) {
      mkdirSync(place);
      writeFileSync(join(place, "pid"), "77");
      mkdirSync(join(place, "command"));
    }
    fake.steps.push(
      () => {
        rmSync(`${fake.lock}.gpu`, { recursive: true });
      },
      () => undefined,
    );
    await runs(fake, ["--light", "--gpu", "x"]);
    const unread = "a run whose command cannot be read (is a directory)";
    expect(fake.err[0]).toBe(`kiln-gate: waiting, light on the GPU (a GPU run is going, free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: ${unread}, GPU held by: ${unread})`);
  });

  it("refuses, in the fake, a message that is not one line or holds a character escaped writes as an escape", () => {
    expect([oneSafeLine("one line\n"), ...["two\nlines\n", "no newline", "bidi \u202e\n", "bell \u0007\n"].map((text) => {
      try {
        return oneSafeLine(text);
      } catch (error: unknown) {
        return error instanceof Error ? error.message : "?";
      }
    })]).toStrictEqual(["one line", 'not one safe line: "two\\nlines\\n"', 'not one safe line: "no newline"', 'not one safe line: "bidi \u202e\\n"', 'not one safe line: "bell \\u0007\\n"']);
  });

  it("runs beside the GPU's holder without --gpu, in either class", async () => {
    for (const flag of ["--light", "--heavy"]) {
      const fake = machine();
      const gpu = `${fake.lock}.gpu`;
      fake.started.set(7, "s7");
      mkdirSync(gpu);
      writeFileSync(join(gpu, "pid"), "7");
      expect(await runs(fake, [flag, "x"])).toBe(0);
      expect([fake.commands.length, existsSync(gpu), fake.err]).toStrictEqual([1, true, []]);
    }
  });

  it("lets a run go past a GPU ticket ahead while the GPU is held, and waits behind one while it is free", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    fake.started.set(7, "s7");
    fake.started.set(8, "s8");
    queued(fake, foreign("gpu-ahead", 55, "light", { enqueuedAt: 1, gpu: true }));
    mkdirSync(`${fake.lock}.light.1`);
    writeFileSync(join(`${fake.lock}.light.1`, "pid"), "8");
    const gpu = `${fake.lock}.gpu`;
    mkdirSync(gpu);
    writeFileSync(join(gpu, "pid"), "7");
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect([fake.commands.length, fake.err]).toStrictEqual([1, []]);
    // A ticket ahead without the mark holds the run back whatever the GPU slot: only a GPU ticket is let past.
    rmSync(join(fake.state, "queue", "gpu-ahead.json"));
    queued(fake, foreign("cpu-ahead", 55, "light", { enqueuedAt: 1 }));
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "cpu-ahead.json"));
    });
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect(fake.err[0]).toBe(`kiln-gate: waiting, light (1 queued ahead, ${AT_REST})`);
    fake.err.splice(0);
    fake.steps.splice(0);
    queued(fake, foreign("gpu-ahead", 55, "light", { enqueuedAt: 1, gpu: true }));
    rmSync(gpu, { recursive: true });
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "gpu-ahead.json"));
    });
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect(fake.err[0]).toBe(`kiln-gate: waiting, light (1 queued ahead, ${AT_REST})`);
  });

  it("takes the first free light slot, the second when the first is held", async () => {
    const fake = machine();
    let place = "";
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        place = [1, 2].filter((slot) => existsSync(`${fake.lock}.light.${String(slot)}`)).join(",");
        const started = fake.io.start(command, rest, env, tool);
        fake.end(0);
        return started;
      },
    };
    expect(await run(["p", "--light", "x"], io)).toBe(0);
    expect(place).toBe("1");
    fake.started.set(7, "s7");
    mkdirSync(`${fake.lock}.light.1`);
    writeFileSync(join(`${fake.lock}.light.1`, "pid"), "7");
    expect(await run(["p", "--light", "x"], io)).toBe(0);
    expect(place).toBe("1,2");
    expect(existsSync(`${fake.lock}.light.2`)).toBe(false);
  });

  it("runs every reading by its absolute path under env with the C locale, never by a name on the caller's PATH", async () => {
    const fake = machine();
    fake.readings.load = "16";
    fake.steps.push(() => {
      fake.readings.load = "1.0";
    });
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    // The control first: the run read exactly memory, the load, the disk and the processes, each by its command.
    expect([...new Set(fake.queries)].sort()).toStrictEqual([
      "/usr/bin/env -u COLUMNS LC_ALL=C /bin/ps -A -ww -o pid=,ppid=,comm=",
      "/usr/bin/env LC_ALL=C /bin/df -k /",
      "/usr/bin/env LC_ALL=C /usr/bin/memory_pressure",
      "/usr/bin/env LC_ALL=C /usr/sbin/sysctl -n vm.loadavg",
    ]);
    expect(fake.queries.filter((one) => !ABSOLUTE_QUERY.test(one))).toStrictEqual([]);
  });

  it("takes as many light slots as the slots file says, read again at every poll, two without it", async () => {
    const fake = machine();
    let place = "";
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        place = [1, 2, 3, 4, 5, 6, 7, 8].filter((slot) => existsSync(`${fake.lock}.light.${String(slot)}`)).join(",");
        const started = fake.io.start(command, rest, env, tool);
        fake.end(0);
        return started;
      },
    };
    fake.started.set(7, "s7");
    for (const slot of [1, 2]) {
      mkdirSync(`${fake.lock}.light.${String(slot)}`);
      writeFileSync(join(`${fake.lock}.light.${String(slot)}`, "pid"), "7");
    }
    const slots = fake.env["KILN_LIGHT_SLOTS_FILE"] ?? "";
    // Two slots held, none more allowed: it waits, until the file allows a third, which it takes.
    fake.steps.push(() => {
      writeFileSync(slots, "3\n");
    });
    expect(await run(["p", "--light", "x"], io)).toBe(0);
    expect([place, fake.err[0], waits(fake)]).toStrictEqual(["1,2,3", "kiln-gate: waiting, light (2 of 2 light slots are taken, free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: nobody)", [["held", "2 of 2 light slots are taken"]]]);
    expect(existsSync(`${fake.lock}.light.3`)).toBe(false);
    // A count the file does not hold is said, and the default's two slots apply.
    fake.err.splice(0);
    fake.steps.splice(0);
    writeFileSync(slots, "9");
    fake.steps.push(() => {
      rmSync(`${fake.lock}.light.2`, { recursive: true });
    });
    expect(await run(["p", "--light", "x"], io)).toBe(0);
    expect([place, fake.err[0]]).toStrictEqual(["1,2", `kiln-gate: ${slots} holds no count of light slots from 1 to 8 (9): ignored`]);
  });

  it("waits while memory is short, saying so once with every reading, and runs once it is free", async () => {
    const fake = machine();
    fake.readings.free = "29";
    fake.readings.kib = 12 * 1_048_576 - 1;
    fake.steps.push(() => undefined, () => {
      fake.readings.free = "30";
      fake.readings.kib = 12 * 1_048_576;
    });
    expect(await runs(fake, ["x"])).toBe(0);
    expect(fake.err).toStrictEqual(["kiln-gate: waiting, heavy (free memory 29% of at least 30%, free disk 11.9 GiB of at least 12, load 1.0 of at most 15, lock held by: nobody)"]);
  });

  it("leaves out a ticket whose waiter's pid no process can have, said with its file, and runs behind it", async () => {
    const fake = machine();
    // As macOS's ps answers a pid above its largest: an error line, read unread, so alive, the ticket kept for good.
    fake.unread.add(100_000);
    queued(fake, foreign("too-large", 100_000, "heavy", { enqueuedAt: 1 }));
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect(fake.err).toStrictEqual([`kiln-gate: ${join(fake.state, "queue", "too-large.json")}: no valid waiter: left out of the store's reading`]);
  });

  it("keeps a ticket whose waiter's pid is the largest this system gives, and waits behind it", async () => {
    // The host's bound, held to macOS's measured largest pid by the child test: the package runs on macOS alone.
    expect(PID_MOST).toBe(99_999);
    const fake = machine();
    fake.started.set(99_999, "start 99999");
    queued(fake, foreign("largest", 99_999, "heavy", { enqueuedAt: 1 }));
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "largest.json"));
    });
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect(fake.err).toStrictEqual([`kiln-gate: waiting, heavy (1 queued ahead, ${AT_REST})`]);
  });

  it("records no cause of an unread reading in a wait whose readings were all read", async () => {
    const fake = machine();
    fake.readings.load = "20.0";
    fake.steps.push(() => {
      fake.readings.load = "1.0";
    });
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    const waiting = logged(fake).filter((one) => one["event"] === "waiting");
    expect(waiting.map((one) => [one["why"], one["load"], "unread" in one])).toStrictEqual([["load over its ceiling", "20.0", false]]);
  });

  it("says unread readings as unknown, and never starts on unread memory", async () => {
    const fake = machine();
    const io: RunIo = { ...fake.io, query: () => NOT_STARTED };
    fake.steps.push(() => {
      fake.signal?.(143);
    });
    expect(await run(["p", "x"], io)).toBe(143);
    // The lock's rules read the processes too: unread, the base applies, said once.
    expect(fake.err).toStrictEqual(["kiln-gate: rule 1, line 28, cannot be read: ps could not start (ENOENT): the base settings apply", "kiln-gate: waiting, heavy (free memory ?% of at least 30% (it cannot be read: memory_pressure could not start (ENOENT)), free disk ? GiB of at least 12 (it cannot be read: df could not start (ENOENT)), load ? of at most 15 (it cannot be read: sysctl could not start (ENOENT); every run waits until it can, unless the load bound is off: load_ceiling = off in the settings, or KILN_LOAD_CEILING=off), lock held by: nobody)", "kiln-gate: ended by a signal while it waited; the command was not run"]);
    // Its waiting record says every unread reading's cause under its bound, its values null: one cause per absence.
    expect(logged(fake).filter((one) => one["event"] === "waiting").map((one) => [one["why"], one["free"], one["load"], one["kib"], one["unread"]])).toStrictEqual([
      ["free memory unread (memory_pressure could not start (ENOENT))", null, null, null, { memory: "memory_pressure could not start (ENOENT)", load: "sysctl could not start (ENOENT)", disk: "df could not start (ENOENT)" }],
    ]);
  });

  it("says once a bound's file it cannot read, with why, and keeps the settings' bound while it stays so", async () => {
    const fake = machine();
    const file = fake.env["KILN_MEMORY_FLOOR_FILE"] ?? "";
    writeFileSync(file, "50");
    shut(file, 0o000);
    // The emulation first: this user cannot read the file.
    expect(() => readFileSync(file)).toThrow(systemError("EACCES", "open", file));
    // Free memory 40% passes the settings' floor of 30, not the file's 50: the file unread, the settings' floor applies.
    fake.readings.free = "40";
    fake.readings.load = "16";
    fake.steps.push(() => undefined, () => {
      fake.readings.load = "1.0";
    });
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    chmodSync(file, 0o600);
    expect(fake.err.filter((line) => line.includes("cannot be read"))).toStrictEqual([`kiln-gate: ${file} cannot be read (EACCES): the settings' value applies`]);
  });

  it("waits on a load it cannot read until it can, and starts at once on any load, read or not, under no ceiling", async () => {
    const closed = machine();
    closed.readings.load = "x";
    closed.steps.push(() => {
      closed.readings.load = "1.0";
    });
    expect([await runs(closed, ["--heavy", "x"]), waits(closed)]).toStrictEqual([0, [["load", "load unread (sysctl printed no load ('{ x 1.00 1.00 }'))"]]]);
    // Off by the variable, by the ceiling's file, and by the settings' key (the variable unset, no file): never a wait.
    const byVariable = machine();
    byVariable.env["KILN_LOAD_CEILING"] = "off";
    const byFile = machine();
    writeFileSync(byFile.env["KILN_LOAD_CEILING_FILE"] ?? "", "off\n");
    // The invented project's settings with its ceiling off, its disturbers by their full path in the copy.
    const offDir = mkdtempSync(join(tmpdir(), "lock-off-"));
    dirs.push(offDir);
    const kiln = readFileSync(KILN_SETTINGS, "utf8");
    const off = kiln.replace("load_ceiling = 15\n", "load_ceiling = off\n").replace("disturbers_file = kiln.disturbers\n", `disturbers_file = ${join(dirname(KILN_SETTINGS), "kiln.disturbers")}\n`);
    expect([kiln.includes("load_ceiling = 15\n"), off.includes("load_ceiling = off\n"), off.includes("= kiln.disturbers")]).toStrictEqual([true, true, false]);
    writeFileSync(join(offDir, "off.settings"), off);
    const byKey = machine(INERT_HOOKS, { file: join(offDir, "off.settings"), prefix: "KILN_", script: "kiln-gate.sh" });
    for (const fake of [byVariable, byFile, byKey]) {
      fake.readings.load = "x";
      expect([await runs(fake, ["--heavy", "x"]), waits(fake), fake.err]).toStrictEqual([0, [], []]);
      fake.readings.load = "999.99";
      expect([await runs(fake, ["--heavy", "x"]), waits(fake)]).toStrictEqual([0, []]);
    }
  });

  it("shows the load against its ceiling, none under no ceiling, and how to set it off when it cannot be read", () => {
    const unread = { kind: "unread", why: "sysctl could not start (ENOENT)" } as const;
    const read = (value: string): Read<string> => ({ kind: "read", value });
    expect([loadShown(read("1.5"), 1500, "K_LOAD_CEILING"), loadShown(unread, "off", "K_LOAD_CEILING"), loadShown(read("99.0"), "off", "K_LOAD_CEILING"), loadShown(unread, 800, "K_LOAD_CEILING"), loadShown(read("7.2"), 725, "K_LOAD_CEILING")]).toStrictEqual([
      "load 1.5 of at most 15",
      "load ? (no load bound)",
      "load 99.0 (no load bound)",
      "load ? of at most 8 (it cannot be read: sysctl could not start (ENOENT); every run waits until it can, unless the load bound is off: load_ceiling = off in the settings, or K_LOAD_CEILING=off)",
      "load 7.2 of at most 7.25",
    ]);
  });

  it("logs a poll's bounds as the settings file writes them, never as counts of hundredths", () => {
    expect([boundsShown({ least: 30, most: 1500, room: 1200 }), boundsShown({ least: 0, most: "off", room: 1225 }), boundsShown({ least: 100, most: 705, room: 5 })]).toStrictEqual([
      { least: "30", most: "15", room: "12" },
      { least: "0", most: "off", room: "12.25" },
      { least: "100", most: "7.05", room: "0.05" },
    ]);
  });

  it("reads the files' bounds at every poll, said once each, and the variable's ceiling", async () => {
    const fake = machine();
    writeFileSync(fake.env["KILN_LOAD_CEILING_FILE"] ?? "", "high");
    writeFileSync(fake.env["KILN_MEMORY_FLOOR_FILE"] ?? "", "25.5");
    writeFileSync(fake.env["KILN_DISK_FLOOR_FILE"] ?? "", "lots");
    fake.env["KILN_LOAD_CEILING"] = "10";
    fake.readings.load = "10.5";
    fake.steps.push(() => undefined, () => {
      fake.readings.load = "10";
    });
    expect(await runs(fake, ["x"])).toBe(0);
    expect(fake.err).toStrictEqual([
      `kiln-gate: ${fake.env["KILN_LOAD_CEILING_FILE"] ?? ""} holds no number with two decimals at most, nor off (high): ignored`,
      `kiln-gate: ${fake.env["KILN_MEMORY_FLOOR_FILE"] ?? ""} holds no whole percent from 0 to 100 (25.5): ignored`,
      `kiln-gate: ${fake.env["KILN_DISK_FLOOR_FILE"] ?? ""} holds no number with two decimals at most (lots): ignored`,
      "kiln-gate: waiting, heavy (free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 10.5 of at most 10, lock held by: nobody)",
    ]);
  });

  it("waits for a held lock, naming its command, and takes it once released", async () => {
    const fake = machine();
    fake.started.set(7, "s7");
    mkdirSync(fake.lock);
    writeFileSync(join(fake.lock, "pid"), "7");
    writeFileSync(join(fake.lock, "command"), "cargo test\n");
    fake.steps.push(() => {
      rmSync(fake.lock, { recursive: true });
    });
    expect(await runs(fake, ["x"])).toBe(0);
    expect(fake.err).toStrictEqual(["kiln-gate: waiting, heavy (free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: cargo test)"]);
    expect(waits(fake)).toStrictEqual([["held", "the places it may take are held"]]);
  });

  it("takes a lock whose holder is gone, after the race pause its io gives, never one a variable sets", async () => {
    const fake = machine();
    mkdirSync(fake.lock);
    writeFileSync(join(fake.lock, "pid"), "7");
    fake.env["KILN_RACE_PAUSE"] = "0.5";
    const start = fake.io.start;
    const io: RunIo = {
      ...fake.io,
      env: fake.env,
      racePauseMs: 250,
      start: (command, rest, env, tool) => {
        const started = start(command, rest, env, tool);
        fake.end(0);
        return started;
      },
    };
    expect(await run([fake.script, "x"], io, fake.hooks)).toBe(0);
    expect([fake.commands.length, fake.pauses]).toStrictEqual([1, [250]]);
  });

  it("keeps a place whose holder ps cannot read, and takes it once ps reads the holder gone", async () => {
    const fake = machine();
    fake.started.set(7, "start 7");
    fake.unread.add(7);
    mkdirSync(fake.lock);
    writeFileSync(join(fake.lock, "holder"), JSON.stringify({ pid: 7, started: "start 7" }));
    writeFileSync(join(fake.lock, "pid"), "7");
    writeFileSync(join(fake.lock, "command"), "cargo test");
    const keptWhileUnread: boolean[] = [];
    fake.steps.push(
      () => {
        keptWhileUnread.push(readFileSync(join(fake.lock, "command"), "utf8") === "cargo test");
      },
      // The last step stays: it records only while the holder is unread, then makes it read as gone.
      () => {
        if (!fake.unread.has(7)) {
          return;
        }
        keptWhileUnread.push(readFileSync(join(fake.lock, "command"), "utf8") === "cargo test");
        fake.unread.delete(7);
        fake.started.delete(7);
      },
    );
    expect(await runs(fake, ["x"])).toBe(0);
    expect(fake.err[0]).toBe("kiln-gate: waiting, heavy (free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: cargo test)");
    expect(keptWhileUnread).toStrictEqual([true, true]);
    expect(fake.commands.map((started) => started.command)).toStrictEqual([["x"]]);
  });

  it("reads no waiter while it holds the store's mutex, thirty of them queued, and still removes the gone ones' tickets at that poll", async () => {
    const fake = machine();
    for (let pid = 300; pid < 330; pid += 1) {
      if (pid % 2 === 0) {
        fake.started.set(pid, `start ${String(pid)}`);
      }
      queued(fake, foreign(`w${String(pid)}`, pid, "light"));
    }
    const underMutex: number[] = [];
    const identify = fake.io.identify;
    const io: RunIo = {
      ...fake.io,
      env: fake.env,
      identify: (pid, timeoutMs) => {
        if (existsSync(join(fake.state, "mutex"))) {
          underMutex.push(pid ?? -1);
        }
        return identify(pid, timeoutMs);
      },
      start: (command, rest, env, tool) => {
        const started = fake.io.start(command, rest, env, tool);
        fake.end(0);
        return started;
      },
    };
    expect(await run([fake.script, "--heavy", "x"], io, fake.hooks)).toBe(0);
    expect([underMutex, readdirSync(join(fake.state, "queue")).length]).toStrictEqual([[], 15]);
  });

  it("keeps a ticket written again for a live waiter between its reading and the change, released only as it was read", async () => {
    const fake = machine();
    queued(fake, foreign("again", 55, "light"));
    fake.started.set(56, "start 56");
    // At the reading of pid 55, gone, the ticket is written again by a live waiter, as a run that took its id would.
    fake.onIdentify.set(55, () => {
      queued(fake, foreign("again", 56, "light"));
    });
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect(JSON.parse(readFileSync(join(fake.state, "queue", "again.json"), "utf8"))).toStrictEqual(foreign("again", 56, "light"));
  });

  it("keeps a ticket written again by a live waiter of the same pid, started again, released only as it was read", async () => {
    const fake = machine();
    queued(fake, foreign("again", 55, "light"));
    // Pid 55 is read gone: at that reading a new process of the same pid, started later, writes the ticket again.
    const again = foreign("again", 55, "light", { waiter: { host: "host one", pid: 55, started: "restarted 55" } });
    fake.onIdentify.set(55, () => {
      fake.started.set(55, "restarted 55");
      queued(fake, again);
    });
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect(JSON.parse(readFileSync(join(fake.state, "queue", "again.json"), "utf8"))).toStrictEqual(again);
  });

  it("never reads its own waiter among the queue's, a ps the poll does not need", async () => {
    const fake = machine();
    let own = 0;
    fake.onIdentify.set(SELF, () => {
      own += 1;
    });
    // Waits one poll, so that its own ticket is in the queue at the second.
    fake.readings.free = "10";
    fake.steps.push(() => {
      fake.readings.free = "50";
    });
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    // Its own start time is read once, before the loop.
    expect([own, fake.sleeps.length]).toStrictEqual([1, 1]);
  });

  it("keeps the ticket of a waiter ps cannot read, and releases it once ps reads it gone", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    fake.unread.add(55);
    queued(fake, foreign("unreadable", 55, "heavy", { enqueuedAt: START - 1 }));
    fake.steps.push(() => {
      fake.unread.delete(55);
      fake.started.delete(55);
    });
    expect(await runs(fake, ["x"])).toBe(0);
    expect(fake.err[0]).toBe(`kiln-gate: waiting, heavy (1 queued ahead, ${AT_REST})`);
    expect(existsSync(join(fake.state, "queue", "unreadable.json"))).toBe(false);
  });

  it("keeps a crashed supervisor's place while its child lives, logged, and takes it once the child is gone", async () => {
    const fake = machine();
    const orphan: Child = { pid: 901, started: "s901" };
    fake.started.set(orphan.pid, orphan.started);
    mkdirSync(fake.lock);
    writeFileSync(join(fake.lock, "pid"), "7");
    writeFileSync(join(fake.lock, "child"), JSON.stringify(orphan));
    fake.steps.push(() => undefined, () => {
      fake.started.delete(orphan.pid);
    });
    expect(await runs(fake, ["x"])).toBe(0);
    expect(events(fake)).toStrictEqual(["orphaned child of a crashed supervisor", "waiting", "started", "ended"]);
    expect(fake.err).toHaveLength(1);
  });

  it("names the command to run itself whole at the hint's bound, and one character past it the entry's usage, never a cut command", async () => {
    const hinted = await Promise.all(
      [298, 299].map(async (letters) => {
        const fake = machine();
        fake.started.set(45, "s45");
        mkdirSync(fake.lock);
        writeFileSync(join(fake.lock, "pid"), "44\n");
        writeFileSync(join(fake.lock, "child"), JSON.stringify({ pid: 45, started: "s45" }));
        fake.env["KILN_HELD"] = `${fake.lock} 44`;
        return [await runs(fake, ["x", "a".repeat(letters)]), fake.err, fake.script];
      }),
    );
    expect(hinted).toStrictEqual([
      [2, [`error: kiln-gate: already inside a held lock (pid 44); run the command itself (see: x ${"a".repeat(298)})`], hinted[0]?.[2]],
      [2, [`error: kiln-gate: already inside a held lock (pid 44); run the command itself (see: ${String(hinted[1]?.[2])} --help)`], hinted[1]?.[2]],
    ]);
  });

  it("refuses a call inside a place its crashed holder keeps for its live child", async () => {
    const fake = machine();
    // The supervisor 44 crashed; its command, 45, still runs and calls the lock again.
    fake.started.set(45, "s45");
    mkdirSync(fake.lock);
    writeFileSync(join(fake.lock, "pid"), "44\n");
    writeFileSync(join(fake.lock, "child"), JSON.stringify({ pid: 45, started: "s45" }));
    fake.env["KILN_HELD"] = `${fake.lock} 44`;
    expect(await runs(fake, ["x"])).toBe(2);
    expect(fake.err).toStrictEqual(["error: kiln-gate: already inside a held lock (pid 44); run the command itself (see: x)"]);
    expect(fake.commands).toStrictEqual([]);
    // Its command gone too, the place is stale: the call reaps it and runs.
    fake.started.delete(45);
    fake.err.length = 0;
    expect(await runs(fake, ["x"])).toBe(0);
    expect(fake.commands).toHaveLength(1);
  });

  it("refuses a call inside its own held place, and runs one naming another lock or a gone holder", async () => {
    const fake = machine();
    fake.started.set(42, "s42");
    mkdirSync(`${fake.lock}.light.2`);
    writeFileSync(join(`${fake.lock}.light.2`, "pid"), "42");
    fake.env["KILN_HELD"] = `${fake.lock} 42`;
    expect(await runs(fake, ["x"])).toBe(2);
    expect(fake.err).toStrictEqual(["error: kiln-gate: already inside a held lock (pid 42); run the command itself (see: x)"]);
    fake.env["KILN_HELD"] = `${fake.lock}.other 42`;
    expect(await runs(fake, ["x"])).toBe(0);
    fake.env["KILN_HELD"] = `${fake.lock} 43`;
    expect(await runs(fake, ["x"])).toBe(0);
    fake.started.set(43, "s43");
    expect(await runs(fake, ["x"])).toBe(0);
    fake.env["KILN_HELD"] = "nospace";
    expect(await runs(fake, ["x"])).toBe(0);
    for (const held of [`${fake.lock} 42x`, `${fake.lock} 42 `, `x${fake.lock} 42`, ` 42`, `${fake.lock}42`, `${fake.lock}\n42`]) {
      fake.env["KILN_HELD"] = held;
      expect(await runs(fake, ["x"])).toBe(0);
    }
    expect(fake.commands).toHaveLength(10);
  });

  it("fails closed when it cannot name itself", async () => {
    const fake = machine();
    fake.started.delete(SELF);
    await expect(runs(fake, ["x"])).rejects.toStrictEqual(new Error("cannot read this process's start time (pid 100)"));
    expect(fake.commands).toStrictEqual([]);
  });

  it("fails closed, saying why, when ps cannot run to name it", async () => {
    const fake = machine();
    fake.unread.add(SELF);
    await expect(runs(fake, ["x"])).rejects.toStrictEqual(new Error("cannot read this process's start time (pid 100): spawnSync ps EAGAIN"));
    expect(fake.commands).toStrictEqual([]);
  });
});

/**
 * Gives `fake` the invented project's settings under another name, `TOOL`, the disturbers file theirs: what the run says then
 * carries that name, never the lock's.
 */
function underTool(fake: Machine): void {
  const file = join(dirname(fake.lock), "named.settings");
  const text = readFileSync(KILN_SETTINGS, "utf8").replace(/^name = .*$/mu, `name = ${TOOL}`).replace(/^disturbers_file = .*$/mu, `disturbers_file = ${KILN_DISTURBERS}`);
  writeFileSync(file, text);
  const { env } = fake;
  env["MACHINE_GATE_SETTINGS"] = file;
}

describe("run, under the settings' name", () => {
  it("tells the command's start the tool to name, so that a command that cannot start is said under the settings' name", async () => {
    const fake = machine();
    underTool(fake);
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect([fake.commands.map((started) => started.command), fake.tools]).toStrictEqual([[["x"]], [TOOL]]);
  });

  it("says its usage errors under it: a class, two classes, a pause, a reservation's form, a call inside a held lock", async () => {
    const codes: number[] = [];
    const said: string[] = [];
    /** Runs `args` on a fresh named machine changed by `change`, keeping its code and what it said. */
    const under = async (args: readonly string[], change: (fake: Machine) => void): Promise<void> => {
      const fake = machine();
      underTool(fake);
      change(fake);
      codes.push(await runs(fake, args));
      said.push(...fake.err);
    };
    await under(["x"], (fake) => {
      const { env } = fake;
      env["KILN_CLASS"] = "quick";
    });
    await under(["--light", "--heavy", "x"], () => undefined);
    await under(["x"], (fake) => {
      const { env } = fake;
      env["KILN_POLL"] = "soon";
    });
    await under(["--reserve", "7"], () => undefined);
    await under(["x"], (fake) => {
      fake.started.set(45, "s45");
      mkdirSync(fake.lock);
      writeFileSync(join(fake.lock, "pid"), "44\n");
      writeFileSync(join(fake.lock, "child"), JSON.stringify({ pid: 45, started: "s45" }));
      const { env } = fake;
      env["KILN_HELD"] = `${fake.lock} 44`;
    });
    expect([codes, said]).toStrictEqual([
      [2, 2, 2, 2, 2],
      [
        "error: orchard-gate: unknown class 'quick' (light, heavy or measure) (see: kiln-gate.sh --help)",
        "error: orchard-gate: two classes given (--light and --heavy); give one (see: kiln-gate.sh --help)",
        "error: orchard-gate: KILN_POLL must be a number of seconds from 0.1 to 86400, as 5 or 0.1 (given: 'soon') (see: kiln-gate.sh --help)",
        "error: orchard-gate: --reserve takes a pid and a duration, as --reserve <pid> --for <duration> (see: kiln-gate.sh --help)",
        "error: orchard-gate: already inside a held lock (pid 44); run the command itself (see: x)",
      ],
    ]);
  });

  it("says a file it ignores, a store file it leaves out and why it waits under it", async () => {
    const fake = machine();
    underTool(fake);
    writeFileSync(fake.env["KILN_LOAD_CEILING_FILE"] ?? "", "high");
    mkdirSync(join(fake.state, "queue"), { recursive: true });
    writeFileSync(join(fake.state, "queue", "bad.json"), "{");
    // Held a poll by memory, so that it says why it waits.
    fake.readings.free = "5";
    fake.steps.push(() => {
      fake.readings.free = "80";
    });
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    const maxload = fake.env["KILN_LOAD_CEILING_FILE"] ?? "";
    expect(fake.err).toStrictEqual([
      `orchard-gate: ${maxload} holds no number with two decimals at most, nor off (high): ignored`,
      `orchard-gate: ${join(fake.state, "queue", "bad.json")}: not JSON: left out of the store's reading`,
      "orchard-gate: waiting, light (free memory 5% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: nobody)",
    ]);
  });
});

describe("run, a campaign's reservation", () => {
  it("makes it as reservation.ts does, polling as the lock does, and runs nothing", async () => {
    const fake = machine();
    fake.started.set(42, "Mon Dec 7 01:17:29 2026");
    expect(await runs(fake, ["--reserve", "42", "--for", "1h"])).toBe(0);
    const line = "reserved from 1970-01-01T01:23:20Z until 1970-01-01T02:23:20Z by Mon Dec 7 01:17:29 2026";
    expect(readFileSync(join(`${fake.lock}.measure`, "42"), "utf8")).toBe(`${line}\n`);
    expect(fake.kept).toStrictEqual([{ entry: join(`${fake.lock}.measure`, "42"), line, pid: 42, started: "Mon Dec 7 01:17:29 2026", until: 8600, pollMs: 5000, readTimeoutMs: 10_000 }]);
    expect(fake.err).toStrictEqual(["kiln-gate: reserved for pid 42 from 1970-01-01T01:23:20Z until 1970-01-01T02:23:20Z"]);
    expect([fake.commands, existsSync(fake.state)]).toStrictEqual([[], false]);
  });

  it("refuses its form after a class flag, exit 2, making nothing", async () => {
    const fake = machine();
    fake.started.set(42, "Mon Dec 7 01:17:29 2026");
    expect(await runs(fake, ["--light", "--reserve", "42", "--for", "1h"])).toBe(2);
    expect(fake.err).toStrictEqual([reserveForm("kiln-gate", fake.script)]);
    expect([fake.commands, fake.kept, existsSync(`${fake.lock}.measure`)]).toStrictEqual([[], [], false]);
  });
});

describe("run, the classes", () => {
  it("holds a heavy and a light run back while a measure waits", async () => {
    for (const [runClass, said] of [
      ["--heavy", "kiln-gate: waiting, heavy (a measure waits, free memory"],
      ["--light", "kiln-gate: waiting, light (a measure waits, free memory"],
    ] as const) {
      const fake = machine();
      fake.started.set(8, "s8");
      mkdirSync(`${fake.lock}.measure`, { recursive: true });
      writeFileSync(join(`${fake.lock}.measure`, "8"), "");
      fake.steps.push(() => {
        rmSync(join(`${fake.lock}.measure`, "8"));
      });
      expect(await runs(fake, [runClass, "x"])).toBe(0);
      expect(fake.err).toStrictEqual([`${said}${AT_REST.slice("free memory".length)})`]);
      expect(waits(fake)).toStrictEqual([["measure", "a measure waits"]]);
    }
  });

  it("holds a heavy and a light run back while a reservation holds, saying a reservation, not a measure", async () => {
    for (const [runClass, said] of [
      ["--heavy", "kiln-gate: waiting, heavy (a reservation holds, free memory"],
      ["--light", "kiln-gate: waiting, light (a reservation holds, free memory"],
    ] as const) {
      const fake = machine();
      fake.started.set(8, "s8");
      mkdirSync(`${fake.lock}.measure`, { recursive: true });
      writeFileSync(join(`${fake.lock}.measure`, "8"), `${reservationLine(START / 1000 - 60, START / 1000 + 3600, "s8")}\n`);
      fake.steps.push(() => {
        rmSync(join(`${fake.lock}.measure`, "8"));
      });
      expect(await runs(fake, [runClass, "x"])).toBe(0);
      expect([fake.err, waits(fake)]).toStrictEqual([[`${said}${AT_REST.slice("free memory".length)})`], [["reservation", "a reservation holds"]]]);
    }
  });

  it("takes the lock for a measure while another measure waits in the room or a reservation holds: measures are not ordered among themselves", async () => {
    for (const entry of ["", `${reservationLine(START / 1000 - 60, START / 1000 + 3600, "s8")}\n`]) {
      const fake = machine();
      fake.started.set(8, "s8");
      mkdirSync(`${fake.lock}.measure`, { recursive: true });
      writeFileSync(join(`${fake.lock}.measure`, "8"), entry);
      expect(await runs(fake, ["--measure", "x"])).toBe(0);
      expect([entry, placesStarted(fake), waits(fake), fake.commands.length]).toStrictEqual([entry, [fake.lock], [], 1]);
    }
  });

  it("gives a light slot back when a measure entered the room as it took it", async () => {
    const fake = machine();
    fake.started.set(8, "s8");
    fake.started.set(55, "s55");
    queued(fake, foreign("other", 55, "heavy", { waiter: { host: "host one", pid: 55, started: "s55" } }));
    let once = true;
    fake.onIdentify.set(55, () => {
      if (once) {
        once = false;
        mkdirSync(`${fake.lock}.measure`, { recursive: true });
        writeFileSync(join(`${fake.lock}.measure`, "8"), "");
      }
    });
    // Here the room was entered after the run's first look at it, before it checks again holding the slot.
    fake.onIdentify.set(SELF, () => undefined);
    fake.steps.push(() => {
      rmSync(join(`${fake.lock}.measure`, "8"));
    });
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect(fake.err[0]).toBe(`kiln-gate: waiting, light (a measure waits, ${AT_REST})`);
    expect([existsSync(`${fake.lock}.light.1`), existsSync(`${fake.lock}.light.2`)]).toStrictEqual([false, false]);
    expect(waits(fake)).toStrictEqual([["measure", "a measure waits"]]);
  });

  it("never enters a waiting room others may write in, nor one that is a link, saying why; the command not run", async () => {
    for (const make of ["open", "link"] as const) {
      const fake = calmed();
      const room = `${fake.lock}.measure`;
      if (make === "open") {
        mkdirSync(room, { mode: 0o700 });
        shut(room, 0o777);
      } else {
        symlinkSync(dirname(fake.lock), room);
      }
      // A link is refused by the guard of the lock's places, which runs before the room is entered; a room of this user's that others may write in passes that guard and is refused by the room's own check.
      const refusal =
        make === "open"
          ? `error: kiln-gate: the waiting room cannot be used: ${room} is writable by others; the command was not run (see: ${fake.script} --help)`
          : `error: kiln-gate: ${room} is no directory the lock made: left alone, since the lock removes only what it made; the command was not run (see: ${fake.script} --help)`;
      expect([make, await runs(fake, ["--measure", "x"]), fake.err.filter((line) => line.startsWith("error:")), existsSync(join(room, "100"))]).toStrictEqual([make, 2, [refusal], false]);
      // Nothing held after it: the lock's place is free.
      expect([make, existsSync(fake.lock)]).toStrictEqual([make, false]);
    }
  });

  it("runs a measure only with the calm process gone and no light run, and leaves the room after", async () => {
    const fake = calmed();
    fake.readings.calm = true;
    fake.started.set(7, "s7");
    let inRoom: boolean[] = [];
    let entry: string | undefined;
    fake.steps.push(
      () => {
        inRoom = [...inRoom, existsSync(join(`${fake.lock}.measure`, "100"))];
        fake.readings.calm = false;
        mkdirSync(`${fake.lock}.light.1`);
        writeFileSync(join(`${fake.lock}.light.1`, "pid"), "7");
      },
      () => {
        inRoom = [...inRoom, existsSync(join(`${fake.lock}.measure`, "100"))];
        entry = readFileSync(join(`${fake.lock}.measure`, "100"), "utf8");
        rmSync(`${fake.lock}.light.1`, { recursive: true });
      },
      // The guard's sleep while the command runs.
      () => undefined,
    );
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    expect(inRoom).toStrictEqual([false, true]);
    // Its entry holds its start time.
    expect(entry).toBe("Sun Nov 29 9:00:00 2026\n");
    expect(fake.err[0]).toBe(`kiln-gate: waiting, measure (calmtest is running, ${AT_REST})`);
    expect(waits(fake)).toStrictEqual([
      ["calm", "calmtest is running"],
      ["lights", "a light run is going"],
    ]);
    expect(readdirSync(`${fake.lock}.measure`)).toStrictEqual([]);
  });

  it("tells a measure waiting for a light run", async () => {
    const fake = machine();
    fake.started.set(7, "s7");
    mkdirSync(`${fake.lock}.light.2`);
    writeFileSync(join(`${fake.lock}.light.2`, "pid"), "7");
    // The step stays for every later sleep: the second of them finds the light run gone already.
    fake.steps.push(() => {
      rmSync(`${fake.lock}.light.2`, { recursive: true, force: true });
    });
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    expect(fake.err[0]).toBe(`kiln-gate: waiting, measure (a light run is going, ${AT_REST})`);
    expect(waits(fake)).toStrictEqual([["lights", "a light run is going"]]);
    // One poll waited, for the light run alone, the measure going at the next; then the guard's one sleep while the command runs.
    expect(fake.sleeps.length).toBe(2);
  });
});

describe("run, the queue", () => {
  it("waits behind a light run ahead when only one slot is free", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    fake.started.set(7, "s7");
    queued(fake, foreign("ahead", 55, "light", { enqueuedAt: 1 }));
    mkdirSync(`${fake.lock}.light.1`);
    writeFileSync(join(`${fake.lock}.light.1`, "pid"), "7");
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "ahead.json"));
    });
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect(fake.err[0]).toBe(`kiln-gate: waiting, light (1 queued ahead, ${AT_REST})`);
  });

  it("removes a gone waiter's ticket, one whose pid was given again included, whatever host name it was written under", async () => {
    const fake = machine();
    fake.started.set(56, "a later process");
    fake.started.set(57, "s57");
    queued(fake, foreign("gone", 55, "heavy"));
    queued(fake, foreign("reused", 56, "heavy"));
    // Written before the Mac's name changed: its waiter is gone all the same.
    queued(fake, foreign("renamed", 58, "light", { waiter: { host: "host two", pid: 58, started: "s58" } }));
    // A live waiter under the old name is the same machine's, and stays.
    queued(fake, foreign("lives", 57, "light", { waiter: { host: "host two", pid: 57, started: "s57" } }));
    expect(await runs(fake, ["x"])).toBe(0);
    expect(readdirSync(join(fake.state, "queue"))).toStrictEqual(["lives.json"]);
  });

  it("waits while the store's mutex is held, before the start and at the release of its ticket", async () => {
    const fake = machine();
    mkdirSync(join(fake.state, "mutex"), { recursive: true });
    writeFileSync(join(fake.state, "mutex", "expires"), `${String(5_000_000 + MUTEX_MS)} other`);
    fake.steps.push(() => {
      rmSync(join(fake.state, "mutex"), { recursive: true });
    });
    expect(await runs(fake, ["x"])).toBe(0);
    expect(fake.err[0]).toBe(`kiln-gate: waiting, heavy (the queue is being changed, ${AT_REST})`);
    const other = machine();
    let held = false;
    other.onIdentify.set(CHILD, () => undefined);
    const io: RunIo = {
      ...other.io,
      start: (command, rest, env, tool) => {
        const started = other.io.start(command, rest, env, tool);
        other.end(0);
        return started;
      },
    };
    other.steps.push(() => {
      held = existsSync(join(other.state, "mutex"));
      rmSync(join(other.state, "mutex"), { recursive: true, force: true });
    });
    // The mutex is taken by another run just as this one starts: placed when the lock is made.
    const made = io.now;
    let first = true;
    const racing: RunIo = {
      ...io,
      now: () => {
        if (first && existsSync(other.lock)) {
          first = false;
          mkdirSync(join(other.state, "mutex"));
          writeFileSync(join(other.state, "mutex", "expires"), `${String(made() + MUTEX_MS)} other`);
        }
        return made();
      },
    };
    expect(await run(["p", "x"], racing)).toBe(0);
    expect([held, readdirSync(join(other.state, "queue"))]).toStrictEqual([true, []]);
  });

  it("keeps running when its log cannot be written", async () => {
    const fake = machine();
    mkdirSync(join(fake.state, "log.jsonl"), { recursive: true });
    expect(await runs(fake, ["x"], 4)).toBe(4);
  });

  it("says each malformed file of the store once and runs, one bad file never stopping every run", async () => {
    const fake = machine();
    mkdirSync(join(fake.state, "queue"), { recursive: true });
    mkdirSync(join(fake.state, "grants"), { recursive: true });
    writeFileSync(join(fake.state, "queue", "bad.json"), "{");
    writeFileSync(join(fake.state, "grants", "bad.json"), '{"grantedBy": "m"}');
    // A name that would forge a line, said escaped.
    writeFileSync(join(fake.state, "queue", "odd\nname.json"), "{");
    // Held a poll by memory, so that the run reads the store twice and says the files once.
    fake.readings.free = "5";
    fake.steps.push(() => {
      fake.readings.free = "80";
    });
    expect(await runs(fake, ["x"])).toBe(0);
    expect(fake.commands).toHaveLength(1);
    // In the store's order of reading: the queue, the grants, the grants used.
    expect(fake.err.filter((line) => line.includes("bad.json"))).toStrictEqual([
      `kiln-gate: ${join(fake.state, "queue", "bad.json")}: not JSON: left out of the store's reading`,
      `kiln-gate: ${join(fake.state, "grants", "bad.json")}: no valid id: left out of the store's reading`,
    ]);
    expect(fake.err.filter((line) => line.includes("name.json"))).toStrictEqual([`kiln-gate: ${join(fake.state, "queue", "odd")}\\u000aname.json: not JSON: left out of the store's reading`]);
  });
});

describe("run, its waits", () => {
  /** The log's records of `event`, whole. */
  function records(fake: Machine, event: string): Record<string, unknown>[] {
    return readFileSync(join(fake.state, "log.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line): unknown => JSON.parse(line))
      .filter((record): record is Record<string, unknown> => typeof record === "object" && record !== null && "event" in record && record.event === event);
  }

  it("logs a queue's wait once while its position counts down", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    fake.started.set(56, "start 56");
    queued(fake, foreign("ahead-1", 55, "heavy", { enqueuedAt: START - 3_600_000 }));
    queued(fake, foreign("ahead-2", 56, "heavy", { enqueuedAt: START - 3_500_000 }));
    fake.steps.push(
      () => {
        rmSync(join(fake.state, "queue", "ahead-1.json"));
      },
      () => {
        rmSync(join(fake.state, "queue", "ahead-2.json"));
      },
    );
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect([records(fake, "waiting").map((record) => [record["kind"], record["why"], record["ahead"]]), fake.sleeps.length]).toStrictEqual([[["queue", "2 queued ahead", 2]], 2]);
  });

  it("logs a wait again when its bound's words change, the bound the same: outside it, then unread", async () => {
    const fake = machine();
    let unread = false;
    fake.readings.free = "5";
    fake.steps.push(
      () => {
        unread = true;
      },
      () => {
        unread = false;
        fake.readings.free = "50";
      },
    );
    const io: RunIo = {
      ...fake.io,
      env: fake.env,
      query: (command, args, timeoutMs) => (unread && args.includes("/usr/bin/memory_pressure") ? NOT_STARTED : fake.io.query(command, args, timeoutMs)),
      start: (command, rest, env, tool) => {
        const started = fake.io.start(command, rest, env, tool);
        fake.end(0);
        return started;
      },
    };
    expect(await run([fake.script, "--heavy", "x"], io, fake.hooks)).toBe(0);
    expect(records(fake, "waiting").map((record) => [record["kind"], record["why"], record["bound"]])).toStrictEqual([
      ["memory", "free memory under its floor", "memory"],
      ["memory", "free memory unread (memory_pressure could not start (ENOENT))", "memory"],
    ]);
  });

  it("logs a wait once per change of its kind, with the readings and the bounds of that poll, and the queue's positions when it starts", async () => {
    const fake = machine();
    fake.readings.load = "20.5";
    fake.steps.push(
      () => {
        // The same kind, its numbers changed: no new event.
        fake.readings.load = "21.0";
      },
      () => {
        fake.readings.free = "5";
      },
      () => {
        fake.readings.free = "50";
        fake.readings.load = "1.0";
      },
    );
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    const bounds = { least: "30", most: "15", room: "12" };
    expect(records(fake, "waiting").map(({ at: _at, host: _host, pid: _pid, id: _id, ...rest }) => rest)).toStrictEqual([
      { event: "waiting", kind: "load", why: "load over its ceiling", bound: "load", free: 50, load: "20.5", kib: 50 * 1_048_576, ...bounds, ahead: 0 },
      { event: "waiting", kind: "memory", why: "free memory under its floor", bound: "memory", free: 5, load: "21.0", kib: 50 * 1_048_576, ...bounds, ahead: 0 },
    ]);
    expect(records(fake, "started").map((record) => [record["aheadMost"], record["aheadLast"]])).toStrictEqual([[0, 0]]);
  });

  it("logs the machine's bound beside a queue's wait, and a new event when the bound alone changes", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    queued(fake, foreign("ahead", 55, "heavy", { enqueuedAt: START - 3_600_000 }));
    fake.readings.load = "20.5";
    fake.steps.push(
      () => {
        fake.readings.load = "1.0";
      },
      () => {
        rmSync(join(fake.state, "queue", "ahead.json"));
      },
    );
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect(records(fake, "waiting").map((record) => [record["kind"], record["bound"], record["load"]])).toStrictEqual([
      ["queue", "load", "20.5"],
      ["queue", null, "1.0"],
    ]);
  });

  it("says a disk under its floor as its own kind and bound", async () => {
    const fake = machine();
    fake.readings.kib = 12 * 1_048_576 - 1;
    fake.steps.push(() => {
      fake.readings.kib = 50 * 1_048_576;
    });
    expect(await runs(fake, ["x"])).toBe(0);
    expect(records(fake, "waiting").map((record) => [record["kind"], record["why"], record["bound"]])).toStrictEqual([["disk", "free disk under its floor", "disk"]]);
  });

  it("holds every class under the disk floor, a measure as a light and a heavy run, and starts each once the disk is free", async () => {
    const held: unknown[] = [];
    for (const flag of ["--light", "--heavy", "--measure"]) {
      const fake = machine();
      fake.readings.kib = 12 * 1_048_576 - 1;
      fake.steps.push(() => {
        fake.readings.kib = 50 * 1_048_576;
      });
      const code = await runs(fake, [flag, "x"]);
      held.push([flag, code, records(fake, "waiting").map((record) => record["kind"]), records(fake, "started").length]);
    }
    expect(held).toStrictEqual([
      ["--light", 0, ["disk"], 1],
      ["--heavy", 0, ["disk"], 1],
      ["--measure", 0, ["disk"], 1],
    ]);
  });

  it("says no queue position for a measure that started without one", async () => {
    const fake = machine();
    // The store's mutex held for its whole wait: no position is ever read, and a measure goes without one.
    mkdirSync(join(fake.state, "mutex"), { recursive: true });
    writeFileSync(join(fake.state, "mutex", "expires"), `${String(START + MUTEX_MS)} other`);
    // Freed at the first pause, which comes after the start, as the ticket's release retries.
    fake.steps.push(() => {
      rmSync(join(fake.state, "mutex"), { recursive: true });
    });
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    expect(records(fake, "started").map((record) => ["aheadMost", "aheadLast"].filter((key) => key in record))).toStrictEqual([[]]);
  });

  // A guard of the measure's sibling above: the key by kind before it re-said a queue then a load too, so this one was
  // green before the fix, and holds the heavy path to it after.
  it("says a heavy run's wait again when its reason goes, the queue ahead then the load, and not while the load stays", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    queued(fake, foreign("ahead", 55, "heavy", { enqueuedAt: START - 3_600_000 }));
    fake.steps.push(
      () => {
        rmSync(join(fake.state, "queue", "ahead.json"));
        fake.readings.load = "99.0";
      },
      () => {
        fake.readings.load = "98.0";
      },
      () => {
        fake.readings.load = "1.0";
      },
    );
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect(fake.err).toStrictEqual([
      "kiln-gate: waiting, heavy (1 queued ahead, free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: nobody)",
      "kiln-gate: waiting, heavy (free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 99.0 of at most 15, lock held by: nobody)",
    ]);
  });

  it("says a wait with the loop's own words and its kind, the queue's position too", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    queued(fake, foreign("ahead", 55, "heavy", { enqueuedAt: START - 3_600_000 }));
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "ahead.json"));
    });
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect(records(fake, "waiting").map((record) => [record["kind"], record["why"], record["bound"], record["ahead"]])).toStrictEqual([["queue", "1 queued ahead", null, 1]]);
    expect(records(fake, "started").map((record) => [record["aheadMost"], record["aheadLast"]])).toStrictEqual([[1, 0]]);
  });
});

describe("run, a store it cannot write", () => {
  it("tells a store full for want of space by the error's number, a quota reached Node names UNKNOWN included", () => {
    expect([systemError("ENOSPC", "write"), systemError("EDQUOT", "write"), systemError("EIO", "write"), Object.assign(new Error("EDQUOT"), { code: "EDQUOT" }), "ENOSPC", undefined].map(storeFull)).toStrictEqual(["ENOSPC", "EDQUOT", undefined, undefined, undefined, undefined]);
  });

  it("ends at any other fault of its store, one line naming the store and the fault, exit 2, the command not run", async () => {
    const fake = machine();
    const refusal = systemError("EIO", "write");
    fake.writeRefusals.push(refusal);
    expect([await runs(fake, ["--heavy", "x"]), fake.commands, fake.err]).toStrictEqual([
      2,
      [],
      [`error: kiln-gate: the store ${fake.state} cannot be written: ${refusal.message}; the command was not run (see: ${fake.script} --help)`],
    ]);
  });

  it("ends when its store is gone a second time, exit 2, the command not run", async () => {
    const fake = machine();
    // Removed as its first poll reads the queue's other waiter, made again there; removed again in the sleep of that
    // poll's wait: the next poll ends the run.
    queued(fake, foreign("other", 55, "heavy", { waiter: { host: "host one", pid: 55, started: "s55" } }));
    fake.started.set(55, "s55");
    fake.onIdentify.set(55, () => {
      rmSync(fake.state, { recursive: true, force: true });
    });
    fake.steps.push(() => {
      rmSync(fake.state, { recursive: true, force: true });
    });
    const gone = systemError("ENOENT", "scandir", join(fake.state, "queue"));
    expect([await runs(fake, ["--heavy", "x"]), fake.commands, fake.err.at(-1)]).toStrictEqual([2, [], `error: kiln-gate: the store ${fake.state} cannot be written: ${gone.message}; the command was not run (see: ${fake.script} --help)`]);
  });
});

describe("run, a store whose path is a loop of links", () => {
  it("ends at a store whose path is a loop of links, exit 2, never making it again as a store that is gone", async () => {
    const fake = machine();
    fake.readings.free = "10";
    fake.steps.push(() => {
      rmSync(fake.state, { recursive: true, force: true });
      symlinkSync(fake.state, fake.state);
    });
    const loop = systemError("ELOOP", "scandir", join(fake.state, "queue"));
    // The path reads as absent, though it is not gone: the case where only the fault's own code tells the two apart.
    expect([await runs(fake, ["--heavy", "x"]), fake.commands, fake.err.at(-1), existsSync(fake.state)]).toStrictEqual([
      2,
      [],
      `error: kiln-gate: the store ${fake.state} cannot be written: ${loop.message}; the command was not run (see: ${fake.script} --help)`,
      false,
    ]);
  });
});

describe("run, the home", () => {
  it("reads every ~/ path under the passwd's home the entry gives, never under $HOME, so that one user's runs share one lock", async () => {
    const fake = machine();
    const base = dirname(fake.lock);
    const passwd = join(base, "passwd-home");
    const shell = join(base, "shell-home");
    mkdirSync(passwd);
    mkdirSync(shell);
    writeFileSync(join(base, "home.settings"), "prefix = KILN_\nname = kiln-gate\nlock = ~/state/lock\nstate_dir = ~/state\n");
    const { env } = fake;
    env["MACHINE_GATE_SETTINGS"] = join(base, "home.settings");
    env["KILN_LOCK"] = undefined;
    env["HOME"] = shell;
    fake.home = passwd;
    expect([await runs(fake, ["--light", "x"]), fake.commands.map((started) => started.command), existsSync(join(passwd, "state")), readdirSync(shell)]).toStrictEqual([0, [["x"]], true, []]);
  });

  it("refuses a lock under ~/ when the entry finds no home in the passwd, whatever $HOME says, the command not run", async () => {
    const fake = machine();
    const base = dirname(fake.lock);
    writeFileSync(join(base, "home.settings"), "prefix = KILN_\nname = kiln-gate\nlock = ~/state/lock\n");
    const { env } = fake;
    env["MACHINE_GATE_SETTINGS"] = join(base, "home.settings");
    env["KILN_LOCK"] = undefined;
    env["HOME"] = base;
    fake.home = undefined;
    expect([await runs(fake, ["--light", "x"]), fake.commands, fake.err.at(-1)]).toStrictEqual([2, [], `error: machine-gate: ${join(base, "home.settings")}:3: lock: a path under ~ needs a home, which the system's user database does not give; the command was not run`]);
  });
});

describe("run, the signals", () => {
  it("ends at a signal under a store that never frees, its ticket left after BUSY_MS of retries, said", async () => {
    const fake = machine();
    // Queued at its first poll, where the memory holds it; then another holder keeps the mutex, its time set again at
    // each pause, within the mutex's span.
    fake.readings.free = "10";
    const hold = (): void => {
      mkdirSync(join(fake.state, "mutex"), { recursive: true });
      writeFileSync(join(fake.state, "mutex", "expires"), `${String(fake.io.now() + MUTEX_MS / 2)} other`);
    };
    fake.steps.push(() => {
      hold();
      fake.signal?.(130);
    }, hold);
    expect([BUSY_MS, MUTEX_MS + MUTEX_MS / 10]).toStrictEqual([11_000, 11_000]);
    expect([await runs(fake, ["--heavy", "x"]), fake.commands, readdirSync(join(fake.state, "queue")).length, fake.err.slice(-2)]).toStrictEqual([
      130,
      [],
      1,
      ["kiln-gate: ended by a signal while it waited; the command was not run", `kiln-gate: the store stayed busy for 11 s: this run's ticket is left, removed by a later run once this one is gone`],
    ]);
    expect(fake.pauses).toStrictEqual(Array.from({ length: BUSY_MS / RETRY_MS }, () => RETRY_MS));
  });

  it("ends a waiting run at a signal with its code, its ticket and room entry gone", async () => {
    const fake = machine();
    fake.readings.free = "5";
    fake.steps.push(() => {
      fake.signal?.(130);
    });
    expect(await runs(fake, ["--measure", "x"])).toBe(130);
    expect([readdirSync(join(fake.state, "queue")), readdirSync(`${fake.lock}.measure`), fake.commands, fake.err.at(-1)]).toStrictEqual([[], [], [], "kiln-gate: ended by a signal while it waited; the command was not run"]);
  });

  it("ends at a signal that comes while it reaps a slot, before it takes the next one", async () => {
    const fake = machine();
    // The first slot is a dead holder's: the run reaps it, and the signal comes in its pause.
    mkdirSync(`${fake.lock}.light.1`);
    writeFileSync(join(`${fake.lock}.light.1`, "pid"), "7");
    const io: RunIo = {
      ...fake.io,
      pause: async (ms) => {
        fake.signal?.(130);
        await fake.io.pause(ms);
      },
    };
    expect(await run(["p", "--light", "x"], io)).toBe(130);
    expect([fake.commands, existsSync(`${fake.lock}.light.2`), readdirSync(join(fake.state, "queue")), fake.err]).toStrictEqual([[], false, [], ["kiln-gate: ended by a signal while it waited; the command was not run"]]);
  });

  it("wakes a waiting run from its sleep at a signal", async () => {
    const fake = machine();
    fake.readings.free = "5";
    let woken = false;
    const io: RunIo = {
      ...fake.io,
      sleep: async (_ms, wake) => {
        queueMicrotask(() => fake.signal?.(143));
        // No timer at all: only the wake can end this sleep.
        await new Promise<void>((done) => {
          wake.listen(done);
        });
        woken = true;
      },
    };
    expect(await run(["p", "x"], io)).toBe(143);
    expect(woken).toBe(true);
  });

  it("ends at a signal that comes while it sleeps before it reads the machine again", async () => {
    const fake = machine();
    fake.readings.free = "5";
    const asked: string[] = [];
    let slept = false;
    const io: RunIo = {
      ...fake.io,
      query: (command, args) => {
        asked.push(`${slept ? "after" : "before"} ${command}`);
        return fake.io.query(command, args);
      },
      sleep: async () => {
        slept = true;
        fake.signal?.(143);
        await Promise.resolve();
      },
    };
    expect(await run(["p", "x"], io)).toBe(143);
    expect([asked.filter((line) => line.startsWith("after")), fake.err.at(-1)]).toStrictEqual([[], "kiln-gate: ended by a signal while it waited; the command was not run"]);
  });

  it("keeps its place through a signal while the command runs, and gives the command's code", async () => {
    const fake = machine();
    let held = false;
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        const started = fake.io.start(command, rest, env, tool);
        fake.signal?.(143);
        held = existsSync(fake.lock);
        fake.end(5);
        return started;
      },
    };
    expect(await run(["p", "x"], io)).toBe(5);
    expect([held, existsSync(fake.lock)]).toStrictEqual([true, false]);
  });
});

describe("run, the queue's admission", () => {
  it("lets a light run go with one light ticket ahead while both slots are free, and holds it with two ahead", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    fake.started.set(56, "start 56");
    queued(fake, foreign("first", 55, "light"));
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect([fake.err, fake.sleeps]).toStrictEqual([[], []]);
    queued(fake, foreign("second", 56, "light"));
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "first.json"));
    });
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect(fake.err).toStrictEqual(["kiln-gate: waiting, light (2 queued ahead, free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: nobody)"]);
  });

  it("counts only the free slots for a light run: one ticket ahead and one slot held wait", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    fake.started.set(60, "start 60");
    queued(fake, foreign("first", 55, "light"));
    mkdirSync(`${fake.lock}.light.1`);
    writeFileSync(join(`${fake.lock}.light.1`, "pid"), "60");
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "first.json"));
    });
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect(fake.err).toStrictEqual(["kiln-gate: waiting, light (1 queued ahead, free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: nobody)"]);
    expect(fake.commands.map((started) => started.command)).toStrictEqual([["x"]]);
  });

  it("holds a heavy run behind one heavy ticket ahead, whatever the free light slots", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    queued(fake, foreign("first", 55, "heavy"));
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "first.json"));
    });
    expect(await runs(fake, ["x"])).toBe(0);
    expect(fake.err).toStrictEqual(["kiln-gate: waiting, heavy (1 queued ahead, free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: nobody)"]);
  });

  it("says a waiting measure before the queue ahead of a heavy run", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    fake.started.set(8, "start 8");
    queued(fake, foreign("first", 55, "heavy"));
    mkdirSync(`${fake.lock}.measure`, { recursive: true });
    writeFileSync(join(`${fake.lock}.measure`, "8"), "");
    fake.steps.push(() => {
      rmSync(join(`${fake.lock}.measure`, "8"));
      rmSync(join(fake.state, "queue", "first.json"));
    });
    expect(await runs(fake, ["x"])).toBe(0);
    expect(fake.err).toStrictEqual(["kiln-gate: waiting, heavy (a measure waits, free memory 50% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: nobody)"]);
  });

  it("lets a measure go past the tickets queued, of its class or another", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    fake.started.set(56, "start 56");
    queued(fake, foreign("first", 55, "measure"));
    queued(fake, foreign("second", 56, "heavy"));
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    // No wait in the queue: its one sleep is the guard's, between its readings, which the command's end cuts short.
    expect([fake.err, fake.sleeps]).toStrictEqual([[], [2000]]);
  });

  it("removes the ticket of a gone waiter, of any class, and keeps its own", async () => {
    const fake = machine();
    queued(fake, foreign("gone", 77, "measure"));
    let seen: string[] = [];
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        seen = readdirSync(join(fake.state, "queue"));
        const started = fake.io.start(command, rest, env, tool);
        fake.end(0);
        return started;
      },
    };
    expect(await run(["p", "x"], io)).toBe(0);
    expect([seen, readdirSync(join(fake.state, "queue"))]).toStrictEqual([[], []]);
  });

  it("waits RETRY_MS between tries to leave the queue while the store is busy", async () => {
    const fake = machine();
    const mutex = join(fake.state, "mutex");
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        mkdirSync(mutex, { recursive: true });
        writeFileSync(join(mutex, "expires"), `${String(fake.io.now() + MUTEX_MS)} other`);
        const started = fake.io.start(command, rest, env, tool);
        fake.end(0);
        return started;
      },
    };
    fake.steps.push(() => {
      rmSync(mutex, { recursive: true });
    });
    expect(await run(["p", "x"], io)).toBe(0);
    expect([fake.pauses, readdirSync(join(fake.state, "queue"))]).toStrictEqual([[RETRY_MS], []]);
  });

  it("keeps its own ticket in the queue while it waits", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    queued(fake, foreign("first", 55, "heavy"));
    let seen: string[] = [];
    fake.steps.push(() => {
      seen = readdirSync(join(fake.state, "queue")).toSorted(byCodeUnits);
      rmSync(join(fake.state, "queue", "first.json"));
    });
    expect(await runs(fake, ["x"])).toBe(0);
    expect(seen).toStrictEqual(["first.json", "host_one-100-token1.json"]);
  });
});

describe("run, the checkout it is charged to", () => {
  it("drops only the line ends that end a gitdir: path, as git does, keeping one inside it", () => {
    const texts: Readonly<Record<string, string>> = {
      "/inside/.git": "gitdir: /x\n/r/.git",
      "/ending/.git": "gitdir: /x/r/.git\n\r\n",
      "/x/r/.git/HEAD": "ref: refs/heads/main\n",
    };
    const io: GitFiles = {
      stat: (path) => (path in texts ? "file" : path === "/x/r/.git/objects" || path === "/x/r/.git/refs" ? "directory" : undefined),
      head: (path, bytes) => texts[path]?.slice(0, bytes),
    };
    // Git reads the first as the path "/x", a line break, "/r/.git", which names nothing: no root.
    expect([checkoutRoot("/inside", io), checkoutRoot("/ending", io)]).toStrictEqual([false, true]);
  });

  it("charges a run to the nearest directory above its cwd that holds .git, not to the cwd itself", async () => {
    const fake = machine();
    const repo = join(fake.state, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(join(repo, "sub"));
    cloned(join(repo, ".git"));
    const io: RunIo = { ...fake.io, cwd: join(repo, "sub") };
    let session: unknown;
    const start = io.start;
    expect(
      await run(["p", "x"], {
        ...io,
        start: (command, rest, env, tool) => {
          const started = start(command, rest, env, tool);
          fake.end(0);
          return started;
        },
      }),
    ).toBe(0);
    for (const line of readFileSync(join(fake.state, "log.jsonl"), "utf8").trim().split("\n")) {
      const value: unknown = JSON.parse(line);
      if (typeof value === "object" && value !== null && "event" in value && value.event === "started" && "session" in value) {
        session = value.session;
      }
    }
    expect(session).toBe(repo);
  });

  it("takes a .git for a checkout's root only when it passes git's checks, a repository's directory or a gitdir: file naming one, and walks on past any other, for a ticket and a keep alike", async () => {
    const fake = machine();
    const top = join(realpathSync(dirname(fake.lock)), "tree");
    // (a) A stray .git as this machine's Documents holds one: config, objects, refs, no HEAD (git calls it no repository).
    const stray = join(top, "Documents");
    for (const name of ["objects", "refs", "fsmonitor--daemon"]) {
      mkdirSync(join(stray, ".git", name), { recursive: true });
    }
    writeFileSync(join(stray, ".git", "config"), "");
    // (b) A real root above a stray one.
    const real = join(top, "R");
    mkdirSync(join(real, ".git"), { recursive: true });
    cloned(join(real, ".git"));
    mkdirSync(join(real, "s", ".git"), { recursive: true });
    writeFileSync(join(real, "s", ".git", "config"), "");
    // (c) A .git file naming a repository's directory is a root; one naming none, or holding other text, is none.
    mkdirSync(join(top, "W"));
    writeFileSync(join(top, "W", ".git"), `gitdir: ${join(real, ".git")}\n`);
    mkdirSync(join(top, "V"));
    writeFileSync(join(top, "V", ".git"), "x\ngitdir: /x/.git/worktrees/v\n");
    mkdirSync(join(top, "G"));
    writeFileSync(join(top, "G", ".git"), `gitdir: ${join(top, "nowhere")}\n`);
    /** The session of the run started from `cwd`, made, as its log's started event says it. */
    const charged = async (cwd: string): Promise<unknown> => {
      mkdirSync(cwd, { recursive: true });
      rmSync(join(fake.state, "log.jsonl"), { force: true });
      expect(
        await run(["p", "x"], {
          ...fake.io,
          cwd,
          start: (command, rest, env, tool) => {
            const started = fake.io.start(command, rest, env, tool);
            fake.end(0);
            return started;
          },
        }),
      ).toBe(0);
      const begun = readFileSync(join(fake.state, "log.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line): unknown => JSON.parse(line))
        .filter((value) => typeof value === "object" && value !== null && "event" in value && value.event === "started");
      return begun.map((value) => (typeof value === "object" && value !== null && "session" in value ? value.session : undefined));
    };
    const strayRun = join(stray, "wip", "s", "runs");
    expect.soft([await charged(strayRun), await charged(join(real, "s", "r")), await charged(join(top, "W", "sub")), await charged(join(top, "V", "sub")), await charged(join(top, "G", "sub"))]).toStrictEqual([[strayRun], [real], [join(top, "W")], [join(top, "V", "sub")], [join(top, "G", "sub")]]);
    // (d) A checkout whose own .git cannot be read, inside a real one: the walk stops at it, the nearest .git there, which
    // it takes for the root, never the outer checkout.
    cloned(join(real, "k", ".git"));
    mkdirSync(join(real, "k", "sub"));
    shut(join(real, "k", ".git"), 0o000);
    const lockedRun = await charged(join(real, "k", "sub"));
    chmodSync(join(real, "k", ".git"), 0o700);
    expect.soft(lockedRun).toStrictEqual([join(real, "k")]);
    // The control: the same stray .git given a HEAD is a root, so that its absence alone made it none (its objects and refs there).
    writeFileSync(join(stray, ".git", "HEAD"), "ref: refs/heads/main\n");
    expect(await charged(strayRun)).toStrictEqual([stray]);
  });

  it("takes a .git for a checkout's root only when it passes git's checks: HEAD naming a branch or an object, objects and refs in its common directory, a gitdir: file naming such a directory", () => {
    const branch = "ref: refs/heads/main\n";
    /** A path of the fake files: its type and text, or none there. */
    type Fake = { readonly kind: "file" | "directory" | "other"; readonly text?: string } | undefined;
    const dir: Fake = { kind: "directory" };
    /** A repository's directory at `at`: `HEAD` holding `head`, `objects` and `refs` directories, unless `parts` says otherwise. */
    const repo = (at: string, head: string, parts: Readonly<Record<string, Fake>> = {}): [string, Fake][] => {
      const all: Readonly<Record<string, Fake>> = { "": dir, "/HEAD": { kind: "file", text: head }, "/objects": dir, "/refs": dir, ...parts };
      return Object.entries(all).map(([part, value]) => [`${at}${part}`, value]);
    };
    const files = new Map<string, Fake>([
      ...repo("/repo/.git", branch),
      ...repo("/detached/.git", "0123456789abcdefABCDEF0123456789abcdef01"),
      ...repo("/short/.git", "0123456789abcdef0123456789abcdef0123456"),
      ...repo("/blanks/.git", "ref:\t\n\r refs/heads/x"),
      ...repo("/nobranch/.git", "ref: heads/x\n"),
      ...repo("/notref/.git", "ref: x refs/\n"),
      ...repo("/spacedhead/.git", " ref: refs/heads/main\n"),
      ...repo("/emptyhead/.git", ""),
      ...repo("/headdir/.git", branch, { "/HEAD": dir }),
      ...repo("/headonly/.git", branch, { "/objects": undefined, "/refs": undefined }),
      ...repo("/stray/.git", branch, { "/HEAD": undefined, "/config": { kind: "file", text: "" } }),
      ...repo("/noobjects/.git", branch, { "/objects": undefined }),
      ...repo("/norefs/.git", branch, { "/refs": undefined }),
      ...repo("/objectsfile/.git", branch, { "/objects": { kind: "file", text: "" } }),
      ...repo("/refsfile/.git", branch, { "/refs": { kind: "file", text: "" } }),
      // Gone between its type and its reading.
      ...repo("/gonehead/.git", branch, { "/HEAD": { kind: "file" } }),
      // A linked worktree's: HEAD and commondir in its own directory, objects and refs in the common one.
      ...repo("/common/.git", branch),
      ...repo("/common/.git/worktrees/l", branch, { "/objects": undefined, "/refs": undefined, "/commondir": { kind: "file", text: "../..\n" } }),
      ...repo("/common/.git/worktrees/a", branch, { "/objects": undefined, "/refs": undefined, "/commondir": { kind: "file", text: "/common/.git\r\n" } }),
      ...repo("/common/.git/worktrees/n", branch, { "/objects": undefined, "/refs": undefined, "/commondir": { kind: "file", text: "../nowhere\n" } }),
      // Its own objects and refs, but a commondir naming none: the common directory's count.
      ...repo("/common/.git/worktrees/o", branch, { "/commondir": { kind: "file", text: "../nowhere\n" } }),
      ["/linked/.git", { kind: "file", text: "gitdir: /common/.git/worktrees/l\n" }],
      ["/absolute/.git", { kind: "file", text: "gitdir: /common/.git/worktrees/a" }],
      ["/nocommon/.git", { kind: "file", text: "gitdir: /common/.git/worktrees/n\n" }],
      ["/owncommon/.git", { kind: "file", text: "gitdir: /common/.git/worktrees/o\n" }],
      ["/relative/.git", { kind: "file", text: "gitdir: ../repo/.git\n" }],
      ["/crlf/.git", { kind: "file", text: "gitdir: /repo/.git\r\n\n" }],
      ["/gone/.git", { kind: "file", text: "gitdir: /nowhere/.git\n" }],
      ["/tostray/.git", { kind: "file", text: "gitdir: /stray/.git\n" }],
      ["/twolines/.git", { kind: "file", text: "gitdir: /repo/.git\nmore\n" }],
      ["/trailing/.git", { kind: "file", text: "gitdir: /repo/.git \n" }],
      ["/spaced/.git", { kind: "file", text: " gitdir: /repo/.git\n" }],
      ["/tight/.git", { kind: "file", text: "gitdir:/repo/.git\n" }],
      // No path: its own directory a repository's, so that only the empty path makes it none.
      ...repo("/nopath", branch),
      ["/nopath/.git", { kind: "file", text: "gitdir: \n" }],
      ["/other/.git", { kind: "file", text: "x\ngitdir: /repo/.git\n" }],
      ["/empty/.git", { kind: "file", text: "" }],
      ["/gonefile/.git", { kind: "file" }],
      ["/pipe/.git", { kind: "other", text: "gitdir: /repo/.git\n" }],
      ...repo("/pipehead/.git", branch, { "/HEAD": { kind: "other", text: branch } }),
    ]);
    const fake: GitFiles = {
      stat: (path) => files.get(path)?.kind,
      head: (path, bytes) => files.get(path)?.text?.slice(0, bytes),
    };
    const shapes = ["/repo", "/detached", "/short", "/blanks", "/nobranch", "/notref", "/spacedhead", "/emptyhead", "/headdir", "/headonly", "/stray", "/noobjects", "/norefs", "/objectsfile", "/refsfile", "/gonehead", "/linked", "/absolute", "/nocommon", "/owncommon", "/relative", "/crlf", "/gone", "/tostray", "/twolines", "/trailing", "/spaced", "/tight", "/nopath", "/other", "/empty", "/gonefile", "/pipe", "/pipehead", "/none"];
    const roots = ["/repo", "/detached", "/blanks", "/linked", "/absolute", "/relative", "/crlf"];
    // Each answer a boolean, false itself for every .git that is none.
    expect(shapes.map((at) => [at, checkoutRoot(at, fake)])).toStrictEqual(shapes.map((at) => [at, roots.includes(at)]));
    // A .git, or a part of it, that cannot be read is the root it may be: the walk stops there.
    const denied = (path: string): never => {
      throw new Error(`EACCES: ${path}`);
    };
    /** `fake` with `path` alone denied to `part`. */
    const deny = (part: "stat" | "head", path: string): GitFiles =>
      part === "stat" ? { ...fake, stat: (wanted) => (wanted === path ? denied(wanted) : fake.stat(wanted)) } : { ...fake, head: (wanted, bytes) => (wanted === path ? denied(wanted) : fake.head(wanted, bytes)) };
    expect([
      checkoutRoot("/stray", deny("stat", "/stray/.git")),
      checkoutRoot("/stray", deny("stat", "/stray/.git/HEAD")),
      checkoutRoot("/repo", deny("head", "/repo/.git/HEAD")),
      checkoutRoot("/repo", deny("stat", "/repo/.git/refs")),
      checkoutRoot("/other", deny("head", "/other/.git")),
      checkoutRoot("/linked", deny("head", "/common/.git/worktrees/l/commondir")),
    ]).toStrictEqual([true, true, true, true, true, true]);
  });

  it("reads no more of a file than git does: 8 bytes of a .git file that does not start gitdir: , however long, at most a path's of one that does and of commondir, 255 of HEAD", () => {
    const long = "x".repeat(1 << 20);
    const texts: Readonly<Record<string, string>> = {
      "/big/.git": long,
      "/linked/.git": `gitdir: /c/.git/worktrees/l\n${long}`,
      "/fit/.git": "gitdir: /c/.git/worktrees/l\n",
      "/c/.git/worktrees/l/HEAD": `ref: refs/heads/main\n${long}`,
      "/c/.git/worktrees/l/commondir": `../..\n`,
    };
    const asked: [string, number][] = [];
    const counting: GitFiles = {
      stat: (path) => (path in texts ? "file" : path.endsWith("objects") || path.endsWith("refs") ? "directory" : undefined),
      head: (path, bytes) => {
        asked.push([path, bytes]);
        return texts[path]?.slice(0, bytes);
      },
    };
    expect([checkoutRoot("/big", counting), checkoutRoot("/linked", counting), checkoutRoot("/fit", counting)]).toStrictEqual([false, false, true]);
    // A .git file gone between its first bytes and the rest: none, though a repository stands under its directory.
    const answers: (string | undefined)[] = ["gitdir: ", undefined];
    const vanishing: GitFiles = {
      stat: (path) => (path.endsWith(".git") || path.endsWith("HEAD") ? "file" : "directory"),
      head: (path) => (path === "/vanishing/.git" ? answers.shift() : "ref: refs/heads/main"),
    };
    expect([checkoutRoot("/vanishing", vanishing), answers]).toStrictEqual([false, []]);
    expect(asked).toStrictEqual([
      ["/big/.git", 8],
      ["/linked/.git", 8],
      ["/linked/.git", 4096],
      ["/fit/.git", 8],
      ["/fit/.git", 4096],
      ["/c/.git/worktrees/l/HEAD", 255],
      ["/c/.git/worktrees/l/commondir", 4096],
    ]);
  });

  it("reads at most the bytes asked of a real file, its whole text when shorter, none for an absent one, types a path following a link, and leaves no file open", () => {
    const top = realDir("lock-run-files-");
    writeFileSync(join(top, "f"), "gitdir: /x\nmore");
    writeFileSync(join(top, "empty"), "");
    symlinkSync(join(top, "f"), join(top, "link"));
    symlinkSync(join(top, "none"), join(top, "dangling"));
    expect(spawnSync("mkfifo", [join(top, "pipe")]).status).toBe(0);
    const open = (): number => readdirSync("/dev/fd").length;
    const before = open();
    expect([realGitFiles.head(join(top, "f"), 8), realGitFiles.head(join(top, "f"), 99), realGitFiles.head(join(top, "empty"), 8), realGitFiles.head(join(top, "none"), 8), realGitFiles.head(join(top, "f", "below"), 8)]).toStrictEqual(["gitdir: ", "gitdir: /x\nmore", "", undefined, undefined]);
    expect(["f", "link", "dangling", "pipe", "none"].map((name) => realGitFiles.stat(join(top, name)))).toStrictEqual(["file", "file", undefined, "other", undefined]);
    expect(realGitFiles.stat(top)).toBe("directory");
    expect(thrownBy(() => realGitFiles.head(top, 8))).toBe("Error: EISDIR: illegal operation on a directory, read");
    shut(join(top, "f"), 0o000);
    const thrown = thrownBy(() => realGitFiles.head(join(top, "f"), 8));
    chmodSync(join(top, "f"), 0o600);
    expect(thrown).toBe(`Error: EACCES: permission denied, open '${join(top, "f")}'`);
    mkdirSync(join(top, "shut"));
    shut(join(top, "shut"), 0o000);
    const statRefused = thrownBy(() => realGitFiles.stat(join(top, "shut", "x")));
    chmodSync(join(top, "shut"), 0o700);
    expect(statRefused).toBe(`Error: EACCES: permission denied, stat '${join(top, "shut", "x")}'`);
    // Each file it opened closed again, the one it could not read included.
    expect(open()).toBe(before);
  });

  it("agrees with git on every shape of .git, but for the differences its doc states: a .git file git cannot use, where git stops and this walks on, and a pipe, where git by its version stops or passes over and this walks on", () => {
    const top = realDir("lock-run-shapes-");
    const outer = join(top, "outer");
    const shapes = gitShapes(top, outer);
    // The walk is bounded: nothing above the temporary root is a checkout's root, as its control shows one found below it.
    expect([checkoutOf(top, checkoutRoot), checkoutOf(join(top, "repo", "sub"), checkoutRoot)]).toStrictEqual([top, join(top, "repo")]);
    const ours = shapes.readable.map((at) => [at, checkoutOf(join(at, "sub"), checkoutRoot)]);
    const verdicts = shapes.readable.map((at) => [at, gitTop(top, join(at, "sub"))]);
    // Where git finds no root, the walk ends at the run's own directory, none found.
    const agreed = verdicts.map(([at, found]) => [at, found ?? join(String(at), "sub")]);
    const differ = new Set(shapes.unusable.map((at) => join(outer, at)));
    // A `.git` that is a pipe, inside the outer checkout: this walks on to it, and git does one of two things, by its
    // version: git 2.39.2 passes over the pipe to the outer checkout, and git 2.56.1 on the CI's macOS runner stops
    // with an error (observed on the runner, 2026-12-25; its cause hypothesised, a change of git's discovery in 2026,
    // not confirmed). So the pipe is held apart: ours exactly the walk on, and git's verdict exactly one of the two.
    const pipe = join(outer, "pipe");
    const kept = (at: unknown): boolean => !differ.has(String(at)) && String(at) !== pipe;
    expect([ours.filter(([at]) => String(at) === pipe), [[pipe, outer], [pipe, undefined]].filter(([at, found]) => verdicts.some(([seen, verdict]) => seen === at && verdict === found)).length]).toStrictEqual([[[pipe, outer]], 1]);
    expect(ours.filter(([at]) => kept(at))).toStrictEqual(agreed.filter(([at]) => kept(at)));
    // The difference, each case: git stops with an error, this walks on to the outer checkout.
    expect(ours.filter(([at]) => differ.has(String(at)))).toStrictEqual(shapes.unusable.map((at) => [join(outer, at), outer]));
    expect(verdicts.filter(([at]) => differ.has(String(at)))).toStrictEqual(shapes.unusable.map((at) => [join(outer, at), undefined]));
    // Its controls: git finds a root in some shapes and none in others, standing alone and inside the outer checkout.
    expect([verdicts.filter(([, found]) => found === undefined).length > 3, verdicts.filter(([at, found]) => found === at).length > 3, verdicts.filter(([, found]) => found === outer).length > 3]).toStrictEqual([true, true, true]);
    // A .git it cannot read: git passes over a directory and stops on a file.
    shut(join(outer, "lockeddir", ".git"), 0o000);
    shut(join(outer, "lockedfile", ".git"), 0o000);
    const locked = ["lockeddir", "lockedfile"].map((name) => [name, checkoutOf(join(outer, name, "sub"), checkoutRoot), gitTop(top, join(outer, name, "sub"))]);
    chmodSync(join(outer, "lockeddir", ".git"), 0o700);
    chmodSync(join(outer, "lockedfile", ".git"), 0o600);
    // This stops at either, taking it for the root.
    expect(locked).toStrictEqual([
      ["lockeddir", join(outer, "lockeddir"), outer],
      ["lockedfile", join(outer, "lockedfile"), undefined],
    ]);
  });
});

describe("run, a measure and the calm process", () => {
  it("waits while ps cannot list the processes, whether it could not run, failed or printed what it cannot read, each said apart, and measures once it can", async () => {
    for (const [listed, status, lines] of [[false, 0, []], [true, 1, []], [true, 0, ["garbled"]]] as const) {
      const fake = calmed();
      fake.readings.listed = listed;
      fake.readings.listStatus = status;
      fake.readings.processes = [...lines];
      fake.steps.push(() => {
        fake.readings.listed = true;
        fake.readings.listStatus = 0;
        fake.readings.processes = [];
      });
      expect(await runs(fake, ["--measure", "x"])).toBe(0);
      expect([listed, status, waits(fake), fake.commands.map((command) => command.command)]).toStrictEqual([listed, status, [["unseen", `the processes cannot be seen: ${listed ? (status === 1 ? "ps exited 1" : "ps line 3 unreadable: 'garbled'") : "ps could not start (ENOENT)"}`]], [["x"]]]);
    }
  });

  /** `ps`'s lines for the calm process's bundle using `share` percent of a core, beside a busy process of another app. */
  function psOf(share: string): string {
    return `${share} /Applications/calmtest.app/Contents/MacOS/calmtest\n 0.0 /Applications/calmtest.app/Contents/Helpers/calmtest Helper.app/Contents/MacOS/calmtest Helper\n 90.0 /usr/bin/other\n`;
  }

  it("waits for the calm process while the user is away and it is idle: it carries no idle mark", async () => {
    const fake = calmed();
    fake.readings.calm = true;
    fake.readings.ps = psOf("1.9");
    away(fake);
    fake.steps.push(() => {
      fake.readings.calm = false;
    });
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    expect([waits(fake), fake.commands.map((command) => command.command)]).toStrictEqual([[["calm", "calmtest is running"]], [["x"]]]);
  });

  it("waits for the calm process under the away mode if it is busy, or its use cannot be read", async () => {
    for (const ps of [psOf("2.0"), "garbled\n", undefined]) {
      const fake = calmed();
      fake.readings.calm = true;
      fake.readings.ps = ps;
      away(fake);
      fake.steps.push(() => {
        fake.readings.calm = false;
      });
      expect(await runs(fake, ["--measure", "x"])).toBe(0);
      expect(waits(fake)).toStrictEqual([["calm", "calmtest is running"]]);
    }
  });

  it("waits for the calm process under the away mode if ps fails, whatever it printed, or lists none of its processes", async () => {
    for (const [ps, status] of [["", 1], [psOf("0.0"), 1], [" 0.0 /usr/bin/other\n", 0]] as const) {
      const fake = calmed();
      fake.readings.calm = true;
      fake.readings.ps = ps;
      fake.readings.psStatus = status;
      away(fake);
      fake.steps.push(() => {
        fake.readings.calm = false;
      });
      expect(await runs(fake, ["--measure", "x"])).toBe(0);
      expect([ps, status, waits(fake)]).toStrictEqual([ps, status, [["calm", "calmtest is running"]]]);
    }
  });

  it("waits for the calm process, however idle, under the mode the lock's rules choose", async () => {
    const fake = calmed();
    fake.readings.calm = true;
    fake.readings.ps = psOf("0.0");
    fake.steps.push(() => {
      fake.readings.calm = false;
    });
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    expect(waits(fake)).toStrictEqual([["calm", "calmtest is running"]]);
  });

  it("leaves the room when the calm process starts while it waits for a light run", async () => {
    const fake = calmed();
    fake.started.set(60, "start 60");
    mkdirSync(`${fake.lock}.light.1`);
    writeFileSync(join(`${fake.lock}.light.1`, "pid"), "60");
    const entry = join(`${fake.lock}.measure`, String(SELF));
    const inRoom: boolean[] = [];
    fake.steps.push(
      () => {
        inRoom.push(existsSync(entry));
        rmSync(`${fake.lock}.light.1`, { recursive: true });
        fake.readings.calm = true;
      },
      () => {
        inRoom.push(existsSync(entry));
        fake.readings.calm = false;
      },
      // The guard's sleep while the command runs.
      () => undefined,
    );
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    expect(inRoom).toStrictEqual([true, false]);
  });
});

/** The environment of a hermetic git: no system or global configuration, the home `top`, no search above `top`, none of git's local variables. */
function hermeticGit(top: string): NodeJS.ProcessEnv {
  return { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", HOME: top, GIT_CEILING_DIRECTORIES: top };
}

/** Runs git with `args` in `cwd`, hermetic under `top`, its hooks off; its status and output. */
function gitRun(top: string, cwd: string, args: readonly string[]): { readonly status: number | null; readonly stdout: string } {
  const result = spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", env: hermeticGit(top) });
  return { status: result.status, stdout: result.stdout };
}

/** git's own verdict from `cwd`: the root `git rev-parse --show-toplevel` prints, none when it fails. */
function gitTop(top: string, cwd: string): string | undefined {
  const found = gitRun(top, cwd, ["rev-parse", "--show-toplevel"]);
  return found.status === 0 ? found.stdout.trimEnd() : undefined;
}

/**
 * Every shape of `.git` the checks tell apart, made under `top`, each in a directory of its own holding `sub`: alone,
 * and inside the checkout `outer`; `readable` their directories, `unusable` the names, inside `outer`, of the `.git`
 * files git cannot use; and inside `outer`, `lockeddir` and `lockedfile`, a repository's `.git` and a worktree's, to be
 * made unreadable.
 */
function gitShapes(top: string, outer: string): { readonly readable: readonly string[]; readonly unusable: readonly string[] } {
  const branch = "ref: refs/heads/main\n";
  /** A directory `name` in `at`, holding `sub`, its `.git` made by `make`. */
  const shape = (at: string, name: string, make: (git: string) => void): string => {
    mkdirSync(join(at, name, "sub"), { recursive: true });
    make(join(at, name, ".git"));
    return join(at, name);
  };
  const text = (content: string) => (path: string): void => {
    writeFileSync(path, content);
  };
  cloned(join(outer, ".git"));
  mkdirSync(join(outer, "sub"));
  const init = join(top, "init");
  expect([gitRun(top, top, ["init", "-q", init]).status, gitRun(top, init, ["-c", "user.name=t", "-c", "user.email=t", "commit", "-q", "--allow-empty", "-m", "x"]).status, gitRun(top, init, ["worktree", "add", "-q", "--detach", join(top, "worktree")]).status]).toStrictEqual([0, 0, 0]);
  mkdirSync(join(init, "sub"));
  mkdirSync(join(top, "worktree", "sub"));
  const alone = [
    init,
    join(top, "worktree"),
    shape(top, "repo", cloned),
    shape(top, "detached", (at) => {
      cloned(at);
      writeFileSync(join(at, "HEAD"), "0123456789abcdefABCDEF0123456789abcdef01\n");
    }),
    shape(top, "blanks", (at) => {
      cloned(at);
      writeFileSync(join(at, "HEAD"), "ref:\t refs/heads/x\n");
    }),
    shape(top, "lowerhead", (at) => {
      cloned(at);
      rmSync(join(at, "HEAD"));
      writeFileSync(join(at, "head"), branch);
    }),
    shape(top, "headonly", (at) => {
      mkdirSync(at);
      writeFileSync(join(at, "HEAD"), branch);
    }),
    shape(top, "emptyhead", (at) => {
      cloned(at);
      writeFileSync(join(at, "HEAD"), "");
    }),
    shape(top, "nobranch", (at) => {
      cloned(at);
      writeFileSync(join(at, "HEAD"), "ref: heads/x\n");
    }),
    shape(top, "headdir", (at) => {
      cloned(at);
      rmSync(join(at, "HEAD"));
      mkdirSync(join(at, "HEAD"));
    }),
    shape(top, "noobjects", (at) => {
      cloned(at);
      rmSync(join(at, "objects"), { recursive: true });
    }),
    shape(top, "norefs", (at) => {
      cloned(at);
      rmSync(join(at, "refs"), { recursive: true });
    }),
    shape(top, "objectsfile", (at) => {
      cloned(at);
      rmSync(join(at, "objects"), { recursive: true });
      writeFileSync(join(at, "objects"), "");
    }),
    shape(top, "stray", (at) => {
      mkdirSync(join(at, "objects"), { recursive: true });
      mkdirSync(join(at, "refs"));
      mkdirSync(join(at, "fsmonitor--daemon"));
      writeFileSync(join(at, "config"), "");
    }),
    shape(top, "relative", text("gitdir: ../repo/.git\n")),
    shape(top, "absolute", text(`gitdir: ${join(top, "repo", ".git")}`)),
    shape(top, "crlf", text(`gitdir: ${join(top, "repo", ".git")}\r\n`)),
    shape(top, "link", (at) => {
      symlinkSync(join(top, "repo", ".git"), at);
    }),
    shape(top, "pipe", (at) => {
      expect(spawnSync("mkfifo", [at]).status).toBe(0);
    }),
  ];
  // The .git files git cannot use: it stops there with an error, alone or inside a checkout.
  const files: Readonly<Record<string, string>> = {
    gone: `gitdir: ${join(top, "nowhere", ".git")}\n`,
    tostray: `gitdir: ${join(top, "stray", ".git")}\n`,
    tofile: `gitdir: ${join(top, "relative", ".git")}\n`,
    twolines: `gitdir: ${join(top, "repo", ".git")}\nmore\n`,
    trailing: `gitdir: ${join(top, "repo", ".git")} \n`,
    spaced: ` gitdir: ${join(top, "repo", ".git")}\n`,
    tight: `gitdir:${join(top, "repo", ".git")}\n`,
    nopath: "gitdir: \n",
    other: "x\n",
    empty: "",
  };
  const unusable = Object.keys(files);
  const lone = unusable.map((name) => shape(top, name, text(files[name] ?? "")));
  const inside = unusable.map((name) => shape(outer, name, text(files[name] ?? "")));
  // The .git git passes over inside a checkout, as this does: a directory that fails its checks, a pipe, a dangling link.
  const passed = [
    shape(outer, "stray", (at) => {
      mkdirSync(join(at, "objects"), { recursive: true });
      mkdirSync(join(at, "refs"));
    }),
    shape(outer, "headonly", (at) => {
      mkdirSync(at);
      writeFileSync(join(at, "HEAD"), branch);
    }),
    shape(outer, "pipe", (at) => {
      expect(spawnSync("mkfifo", [at]).status).toBe(0);
    }),
    shape(outer, "dangling", (at) => {
      symlinkSync(join(top, "nowhere"), at);
    }),
  ];
  shape(outer, "lockeddir", cloned);
  shape(outer, "lockedfile", text(`gitdir: ${join(top, "repo", ".git")}\n`));
  return { readable: [...alone, ...lone, ...inside, ...passed, outer], unusable };
}

/** What `act` throws, as a string; "nothing" when it throws nothing. */
function thrownBy(act: () => unknown): string {
  try {
    act();
  } catch (error) {
    return String(error);
  }
  return "nothing";
}

describe("run, the measure guard", () => {
  /** A name no real process has: a disturber of the tests. */
  const APP = "kiln-test-app-1";

  /** A second one, with spaces. */
  const OTHER = "kiln test app 2";

  /** The query that lists the processes, as the fake records it. */
  const LISTING = LIST_ARGS.join(" ");

  /** The query that reads the shares, as the fake records it. */
  const SHARES = SHARES_ARGS.join(" ");

  /** Every entry under `dir` by its path from it, a file with its text: what a refusal must leave as it was, compared by values. */
  function treeOf(dir: string): Record<string, string> {
    return Object.fromEntries(
      readdirSync(dir, { recursive: true, encoding: "utf8" })
        .sort()
        .map((entry) => [entry, statSync(join(dir, entry)).isFile() ? readFileSync(join(dir, entry), "utf8") : "(directory)"]),
    );
  }

  /** A fake machine whose measures are disturbed by what `text`, its disturbers file, names. */
  function disturbed(text = `# the tests' disturbers\n${APP}\n${OTHER}\n`): Machine {
    const fake = machine();
    const file = join(dirname(fake.lock), "disturbers");
    // A line `idle: <name>` names a disturber the fake's away mode tolerates (`away`), written to the file as a name.
    const lines = text.split("\n");
    TOLERATED.set(fake, lines.filter((line) => line.startsWith("idle: ")).map((line) => line.slice("idle: ".length)));
    writeFileSync(file, lines.map((line) => (line.startsWith("idle: ") ? line.slice("idle: ".length) : line)).join("\n"));
    fake.env["KILN_DISTURBERS_FILE"] = file;
    // The lock's mode `shared`, set by hand, the base's values: no rule reads the processes beside the guard's readings.
    mkdirSync(fake.state, { recursive: true });
    writeFileSync(join(fake.state, "mode"), "shared\n");
    return fake;
  }

  /** A line of the fake's listing: `pid`, a child of `ppid` (launchd's, 1, by default), running `comm`. */
  function listing(pid: number, comm: string, ppid = 1): string {
    return `${String(pid).padStart(5)} ${String(ppid).padStart(5)} ${comm}`;
  }

  /** The log's records of `event`, whole. */
  function guardRecords(fake: Machine, event: string): Record<string, unknown>[] {
    return readFileSync(join(fake.state, "log.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line): unknown => JSON.parse(line))
      .filter((record): record is Record<string, unknown> => typeof record === "object" && record !== null && "event" in record && record.event === event);
  }

  /**
   * Runs `args` on `fake`, its command ending with `code` at the `endAt`-th listing of the processes after it starts
   * (never, by default: a step ends it then), as a command that runs across the guard's polls.
   */
  async function watched(fake: Machine, args: readonly string[], code: number, endAt = 0): Promise<number> {
    let startedYet = false;
    let listings = 0;
    return run(["kiln-gate.sh", ...args], {
      ...fake.io,
      start: (command, rest, env, tool) => {
        startedYet = true;
        return fake.io.start(command, rest, env, tool);
      },
      query: (command, rest, timeoutMs) => {
        const answer = fake.io.query(command, rest, timeoutMs);
        if (startedYet && [command, ...rest].join(" ") === LISTING) {
          listings += 1;
          if (listings === endAt) {
            fake.end(code);
          }
        }
        return answer;
      },
    });
  }

  /**
   * What a run of `--measure x` whose measure `what` voided says on stderr: one line at the sighting, then one at the
   * end, its command having exited `code` at `end` ms, with the command that runs it again as its hint.
   */
  function said(what: string, code: number, end: number): readonly string[] {
    return [`kiln-gate: measure disturbed: ${what}; it runs to its end, then exits 75`, `kiln-gate: measure invalidated: ${what} during ${at(0)}..${at(end)}; its command exited ${String(code)}: rerun it (see: kiln-gate.sh --measure -- x)`];
  }

  /** The fake's clock at its start, and `ms` after it, as the guard writes times. */
  function at(ms: number): string {
    return new Date(START + ms).toISOString();
  }

  /** The `started` record of a guarded measure that started at once on a fresh fake, its load `load`. */
  function startedRecord(fake: Machine, load: unknown): Record<string, unknown> {
    return { at: START, host: "host one", pid: SELF, event: "started", id: "host_one-100-token1", session: dirname(fake.lock), runClass: "measure", place: fake.lock, child: CHILD, waitedMs: 0, aheadMost: 0, aheadLast: 0, load, guarded: true };
  }

  it("refuses a disturber named as the reading names this lock's own process, whatever its Node is called, exit 2 and one line, nothing written", async () => {
    // A name no static table holds: only the reading of this run's own pid can tell it is the lock's.
    const fake = disturbed(`kilnhost\n${OTHER}\n`);
    fake.readings.self = "kilnhost";
    const before = treeOf(dirname(fake.lock));
    expect(await runs(fake, ["--measure", "x"])).toBe(2);
    expect([fake.err, fake.commands, treeOf(dirname(fake.lock))]).toStrictEqual([
      ["error: kiln-gate: a disturber is named as this lock's own process ('kilnhost'), which every run of the lock carries, so a measure would wait on itself for ever; the command was not run (see: kiln-gate.sh --help)"],
      [],
      before,
    ]);
  });

  it("runs a measure whose disturbers do not name the lock's own process, the same reading otherwise: the control", async () => {
    const fake = disturbed(`kilnother\n${OTHER}\n`);
    fake.readings.self = "kilnhost";
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    expect(fake.err).toStrictEqual([]);
  });

  it("wakes the guard from its sleep at its command's end alone, the guard's timer withheld", async () => {
    const fake = disturbed();
    fake.readings.processes = [listing(31, "/usr/bin/other")];
    fake.timerless = true;
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        const started = fake.io.start(command, rest, env, tool);
        // Ended once the guard sleeps: only that end can wake it, since its timer never fires.
        setImmediate(() => {
          fake.end(3);
        });
        return started;
      },
    };
    expect(await run(["kiln-gate.sh", "--measure", "x"], io)).toBe(3);
    expect([fake.err, fake.sleeps]).toStrictEqual([[], [2000]]);
  });

  it("leaves a measure that no disturber disturbs its command's own code, reading the processes at its start, every 2 seconds and once more after it ends", async () => {
    const fake = disturbed();
    fake.readings.processes = [listing(31, "/usr/bin/other"), listing(32, `/opt/${APP} Helper`), listing(33, `X-${APP}`)];
    fake.steps.push(
      () => undefined,
      () => {
        fake.readings.load = "7.5";
        fake.end(3);
      },
    );
    expect(await watched(fake, ["--measure", "x"], 3)).toBe(3);
    expect([fake.err, fake.sleeps]).toStrictEqual([[], [2000, 2000]]);
    expect(fake.queries).toStrictEqual([LISTING, "/usr/bin/env LC_ALL=C /usr/bin/memory_pressure", "/usr/bin/env LC_ALL=C /usr/sbin/sysctl -n vm.loadavg", "/usr/bin/env LC_ALL=C /bin/df -k /", LISTING, LISTING, "/usr/bin/env LC_ALL=C /usr/sbin/sysctl -n vm.loadavg", LISTING, LISTING, "/usr/bin/env LC_ALL=C /usr/sbin/sysctl -n vm.loadavg"]);
    expect([guardRecords(fake, "started"), guardRecords(fake, "ended")]).toStrictEqual([[startedRecord(fake, "1.0")], [{ at: START + 4000, host: "host one", pid: SELF, event: "ended", id: "host_one-100-token1", code: 3, ms: 4000, load: "7.5" }]]);
  });

  it("invalidates a measure when a disturber starts during its run: exit 75, its command's code, the disturber and its first sighting in the record and in one line", async () => {
    const kill = vi.spyOn(process, "kill");
    try {
      const fake = disturbed();
      fake.steps.push(
        () => undefined,
        () => {
          fake.readings.processes = [listing(700, `/Applications/${OTHER}.app/Contents/MacOS/${OTHER}`)];
        },
        () => {
          fake.readings.processes = [listing(701, APP)];
        },
      );
      expect(await watched(fake, ["--measure", "x"], 4, 3)).toBe(75);
      const invalidated = { cause: "started", disturber: OTHER, clean: at(2000), seen: at(4000), window: { start: at(0), end: at(4000) } };
      expect(fake.err).toStrictEqual(said(`${OTHER} started between ${at(2000)} and ${at(4000)}`, 4, 4000));
      expect(guardRecords(fake, "ended")).toStrictEqual([{ at: START + 4000, host: "host one", pid: SELF, event: "ended", id: "host_one-100-token1", code: 4, ms: 4000, load: "1.0", invalidated }]);
      // The first sighting is kept: the guard reads no more once it has seen one.
      expect(fake.queries.filter((query) => query === LISTING)).toStrictEqual([LISTING, LISTING, LISTING, LISTING, LISTING]);
      // It only observes: no signal to any process, nor any command but its readings and the measured one.
      expect([kill.mock.calls, fake.asked, fake.commands.map((started) => started.command)]).toStrictEqual([[], [], [["x"]]]);
      expect(existsSync(fake.lock)).toBe(false);
    } finally {
      kill.mockRestore();
    }
  });

  it("says and logs a sighting when it comes, not only at the end: the disturbed record before the ended one, both whole", async () => {
    const fake = disturbed();
    fake.steps.push(() => {
      fake.readings.processes = [listing(760, APP)];
    });
    let saidBeforeEnd: readonly string[] = [];
    const io: RunIo = {
      ...fake.io,
      // The command ends only once the sighting is said: a run that said it only at the end would never end.
      err: (text) => {
        fake.io.err(text);
        if (text.startsWith("kiln-gate: measure disturbed: ")) {
          saidBeforeEnd = [...fake.err];
          fake.end(4);
        }
      },
    };
    expect(await run(["kiln-gate.sh", "--measure", "x"], io)).toBe(75);
    const what = `${APP} started between ${at(0)} and ${at(2000)}`;
    expect([saidBeforeEnd, fake.err]).toStrictEqual([said(what, 4, 2000).slice(0, 1), said(what, 4, 2000)]);
    expect(events(fake).filter((event) => event === "disturbed" || event === "ended")).toStrictEqual(["disturbed", "ended"]);
    expect(guardRecords(fake, "disturbed")).toStrictEqual([{ at: START + 2000, host: "host one", pid: SELF, event: "disturbed", id: "host_one-100-token1", cause: "started", disturber: APP, clean: at(0), seen: at(2000) }]);
  });

  it("reads the processes before it identifies the command, and ends the window when the command ends, not after the reading that follows", async () => {
    const fake = disturbed();
    let listedBeforeIdentify = -1;
    fake.onIdentify.set(CHILD, () => {
      if (listedBeforeIdentify === -1) {
        listedBeforeIdentify = fake.queries.filter((query) => query === LISTING).length;
      }
    });
    let late = 0;
    let ended = false;
    fake.steps.push(() => {
      fake.readings.processes = [listing(761, APP)];
      fake.end(4);
      ended = true;
    });
    const io: RunIo = {
      ...fake.io,
      now: () => fake.io.now() + late,
      query: (command, rest, timeoutMs) => {
        // The reading after the end takes half a second: the window must not grow by it.
        if (ended && [command, ...rest].join(" ") === LISTING) {
          late = 500;
        }
        return fake.io.query(command, rest, timeoutMs);
      },
    };
    expect(await run(["kiln-gate.sh", "--measure", "x"], io)).toBe(75);
    // The reading of the lock's own name before anything is written, the admission's, then the guard's first, all before the child is identified.
    expect(listedBeforeIdentify).toBe(3);
    expect(guardRecords(fake, "ended").map((record) => record["invalidated"])).toStrictEqual([{ cause: "started", disturber: APP, clean: at(0), seen: at(2500), window: { start: at(0), end: at(2000) } }]);
  });

  it("invalidates a measure whose disturber starts as its command ends, seen by the reading after the end", async () => {
    const fake = disturbed();
    fake.steps.push(() => {
      fake.readings.processes = [listing(702, `./${APP}`)];
      fake.end(0);
    });
    expect(await watched(fake, ["--measure", "x"], 0)).toBe(75);
    expect(fake.err).toStrictEqual(said(`${APP} started between ${at(0)} and ${at(2000)}`, 0, 2000));
  });

  it("makes a measure wait while a listing at status 0 lacks launchd or this lock's own process, empty or partial, naming which: a listing that does not show them did not see the machine", async () => {
    for (const [controls, why] of [[[], "ps listed no launchd (pid 1)"], [[1], "ps listed not this lock (pid 100)"], [[SELF], "ps listed no launchd (pid 1)"]] as const) {
      const fake = disturbed();
      fake.readings.controls = controls;
      fake.readings.processes = [listing(720, "/usr/bin/other")];
      fake.steps.push(() => {
        fake.readings.controls = [1, SELF];
      });
      expect([controls, await runs(fake, ["--measure", "x"]), waits(fake)]).toStrictEqual([controls, 0, [["unseen", `the processes cannot be seen: ${why}`]]]);
    }
  });

  /** Each way a reading cannot see the processes, as the fake gives it (whether ps runs, its status, its lines, the controls listed), and its cause. */
  const UNSEEN = [
    [false, 0, [], [1, SELF], "ps could not start (ENOENT)"],
    [true, 1, [], [1, SELF], "ps exited 1"],
    [true, 0, ["garbled"], [1, SELF], "ps line 3 unreadable: 'garbled'"],
    [true, 0, ["\u001b[2Jx"], [1, SELF], "ps line 3 unreadable: '\\u001b[2Jx'"],
    [true, 0, [], [], "ps listed no launchd (pid 1)"],
    [true, 0, [], [1], "ps listed not this lock (pid 100)"],
    [true, 0, [], [SELF], "ps listed no launchd (pid 1)"],
  ] as const;

  it("invalidates a measure when ps cannot run, fails, prints a line it cannot read or does not list launchd and this lock during its run, naming each cause apart: a guard that cannot see is no pass", async () => {
    for (const [listed, status, lines, controls, why] of UNSEEN) {
      const fake = disturbed();
      fake.steps.push(() => {
        fake.readings.listed = listed;
        fake.readings.listStatus = status;
        fake.readings.processes = [...lines];
        fake.readings.controls = controls;
        fake.end(2);
      });
      expect([why, await watched(fake, ["--measure", "x"], 2)]).toStrictEqual([why, 75]);
      expect(fake.err).toStrictEqual(said(`the processes could not be seen at ${at(2000)} (${why})`, 2, 2000));
      expect(guardRecords(fake, "ended").map((record) => record["invalidated"])).toStrictEqual([{ cause: "unseen", why, clean: at(0), seen: at(2000), window: { start: at(0), end: at(2000) } }]);
    }
  });

  it("makes a measure wait while ps cannot see the processes, each cause in its own words, and measures once it can", async () => {
    for (const [listed, status, lines, controls, why] of UNSEEN) {
      const fake = disturbed();
      fake.readings.listed = listed;
      fake.readings.listStatus = status;
      fake.readings.processes = [...lines];
      fake.readings.controls = controls;
      fake.steps.push(() => {
        fake.readings.listed = true;
        fake.readings.listStatus = 0;
        fake.readings.processes = [];
        fake.readings.controls = [1, SELF];
      });
      expect([why, await runs(fake, ["--measure", "x"]), waits(fake), fake.err[0]]).toStrictEqual([why, 0, [["unseen", `the processes cannot be seen: ${why}`]], `kiln-gate: waiting, measure (the processes cannot be seen: ${why}, ${AT_REST})`]);
    }
  });

  it("logs and says a measure's wait again when its reason changes within the guard's waits, from a disturber running to the processes unseen", async () => {
    const fake = disturbed();
    fake.readings.processes = [listing(721, APP)];
    fake.steps.push(
      () => {
        fake.readings.processes = [listing(722, APP)];
      },
      () => {
        fake.readings.listStatus = 1;
      },
      () => {
        fake.readings.listStatus = 0;
        fake.readings.processes = [];
      },
    );
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    expect(waits(fake)).toStrictEqual([["calm", `${APP} is running`], ["unseen", "the processes cannot be seen: ps exited 1"]]);
    expect(fake.err).toStrictEqual([`kiln-gate: waiting, measure (${APP} is running, ${AT_REST})`, `kiln-gate: waiting, measure (the processes cannot be seen: ps exited 1, ${AT_REST})`]);
  });

  it("logs and says a measure's wait again when the disturber it waits on changes, the wait's kind staying calm", async () => {
    const fake = disturbed();
    fake.readings.processes = [listing(723, APP)];
    fake.steps.push(
      () => {
        fake.readings.processes = [listing(724, OTHER)];
      },
      () => {
        fake.readings.processes = [];
      },
    );
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    expect(waits(fake)).toStrictEqual([["calm", `${APP} is running`], ["calm", `${OTHER} is running`]]);
    expect(fake.err).toStrictEqual([`kiln-gate: waiting, measure (${APP} is running, ${AT_REST})`, `kiln-gate: waiting, measure (${OTHER} is running, ${AT_REST})`]);
  });

  it("logs each change of a measure's wait, and says it again only when the reason it prints changes: a disturber, then none, a move between bounds unsaid", async () => {
    const fake = disturbed();
    fake.readings.processes = [listing(725, APP)];
    fake.steps.push(
      () => {
        fake.readings.processes = [];
        fake.readings.free = "10";
      },
      () => {
        fake.readings.free = "50";
        fake.readings.load = "99.0";
      },
      () => {
        fake.readings.load = "1.0";
      },
    );
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    expect(waits(fake)).toStrictEqual([["calm", `${APP} is running`], ["memory", "free memory under its floor"], ["load", "load over its ceiling"]]);
    // A reason is never left on stderr once it has gone; the readings are a dated snapshot, said again only with a new reason.
    expect(fake.err).toStrictEqual([
      `kiln-gate: waiting, measure (${APP} is running, ${AT_REST})`,
      "kiln-gate: waiting, measure (free memory 10% of at least 30%, free disk 50.0 GiB of at least 12, load 1.0 of at most 15, lock held by: nobody)",
    ]);
  });

  it("makes a measure wait while a disturber runs at its start, leaving the room, then measures once it is gone, never invalidated by it", async () => {
    const fake = disturbed();
    fake.readings.processes = [listing(703, `/Applications/${OTHER}.app/Contents/MacOS/${OTHER}`)];
    const inRoom: boolean[] = [];
    fake.steps.push(
      () => {
        inRoom.push(existsSync(join(`${fake.lock}.measure`, String(SELF))));
        fake.readings.processes = [];
      },
      () => undefined,
    );
    expect(await runs(fake, ["--measure", "x"], 5)).toBe(5);
    expect([inRoom, waits(fake), fake.err]).toStrictEqual([[false], [["calm", `${OTHER} is running`]], [`kiln-gate: waiting, measure (${OTHER} is running, ${AT_REST})`]]);
  });

  it("runs every reading of a measure beside a tolerated disturber by its absolute path, the shares of the processes included", async () => {
    const fake = disturbed(`idle: ${APP}\n${OTHER}\n`);
    away(fake);
    const path = `/Applications/${APP}.app/Contents/MacOS/${APP}`;
    fake.readings.processes = [listing(704, path)];
    fake.readings.ps = ` 0.5 ${path}\n`;
    fake.steps.push(() => undefined);
    expect(await watched(fake, ["--measure", "x"], 6, 3)).toBe(6);
    // The control first: the measure read the shares as well as the base's readings.
    expect([...new Set(fake.queries)].sort()).toStrictEqual([
      "/usr/bin/env -u COLUMNS LC_ALL=C /bin/ps -A -ww -o %cpu=,comm=",
      "/usr/bin/env -u COLUMNS LC_ALL=C /bin/ps -A -ww -o pid=,ppid=,comm=",
      "/usr/bin/env LC_ALL=C /bin/df -k /",
      "/usr/bin/env LC_ALL=C /usr/bin/memory_pressure",
      "/usr/bin/env LC_ALL=C /usr/sbin/sysctl -n vm.loadavg",
    ]);
    expect(fake.queries.filter((one) => !ABSOLUTE_QUERY.test(one))).toStrictEqual([]);
  });

  it("admits a measure beside an idle disturber marked so while the user is away, counting only its pids seen at the start", async () => {
    const fake = disturbed(`idle: ${APP}\n${OTHER}\n`);
    away(fake);
    const path = `/Applications/${APP}.app/Contents/MacOS/${APP}`;
    fake.readings.processes = [listing(704, path)];
    fake.readings.ps = ` 0.5 ${path}\n`;
    fake.steps.push(() => undefined);
    expect(await watched(fake, ["--measure", "x"], 6, 3)).toBe(6);
    expect([fake.err, fake.queries.slice(4, 6)]).toStrictEqual([[], [LISTING, SHARES]]);
    // A second process of it started during the run invalidates it.
    const again = disturbed(`idle: ${APP}\n${OTHER}\n`);
    away(again);
    again.readings.processes = [listing(704, path)];
    again.readings.ps = ` 0.5 ${path}\n`;
    again.steps.push(() => {
      again.readings.processes = [listing(704, path), listing(705, path)];
      again.end(6);
    });
    expect(await watched(again, ["--measure", "x"], 6)).toBe(75);
    expect(again.err).toStrictEqual(said(`${APP} started between ${at(0)} and ${at(2000)}`, 6, 2000));
  });

  it("leaves out the measured command's descendants named like a disturber, its child and grandchild alike", async () => {
    const fake = disturbed();
    fake.steps.push(
      () => {
        fake.readings.processes = [listing(901, APP, CHILD), listing(902, "/bin/sh", CHILD), listing(903, `/opt/${OTHER}`, 902)];
      },
      () => {
        fake.readings.processes = [listing(CHILD, APP, SELF), listing(901, APP, CHILD), listing(902, "/bin/sh", CHILD), listing(903, `/opt/${OTHER}`, 902)];
        fake.end(5);
      },
    );
    expect(await watched(fake, ["--measure", "x"], 5)).toBe(5);
    expect([fake.err, guardRecords(fake, "ended").map((record) => record["invalidated"])]).toStrictEqual([[], [undefined]]);
  });

  it("invalidates a measure for a process named like a disturber started outside the measured command's tree", async () => {
    const fake = disturbed();
    fake.steps.push(() => {
      fake.readings.processes = [listing(901, APP, CHILD), listing(904, APP, 1)];
      fake.end(5);
    });
    expect(await watched(fake, ["--measure", "x"], 5)).toBe(75);
    expect(fake.err).toStrictEqual(said(`${APP} started between ${at(0)} and ${at(2000)}`, 5, 2000));
  });

  it("invalidates a measure for a child of its command that was reparented to launchd: a stated limit, failing safe", async () => {
    const fake = disturbed();
    fake.steps.push(
      () => {
        fake.readings.processes = [listing(905, APP, CHILD)];
      },
      () => {
        fake.readings.processes = [listing(905, APP, 1)];
        fake.end(5);
      },
    );
    expect(await watched(fake, ["--measure", "x"], 5)).toBe(75);
    expect(fake.err).toStrictEqual(said(`${APP} started between ${at(2000)} and ${at(4000)}`, 5, 4000));
  });

  it("decides each reading's descent from that reading alone: a parent seen as the command's child in one is not trusted in the next", async () => {
    const fake = disturbed();
    fake.steps.push(
      () => {
        fake.readings.processes = [listing(906, "/bin/sh", CHILD), listing(907, APP, 906)];
      },
      () => {
        // The shell exited and its pid now names a process of launchd's: the disturber under it is no longer the command's.
        fake.readings.processes = [listing(906, "/usr/bin/other", 1), listing(907, APP, 906)];
        fake.end(5);
      },
    );
    expect(await watched(fake, ["--measure", "x"], 5)).toBe(75);
    expect(fake.err).toStrictEqual(said(`${APP} started between ${at(2000)} and ${at(4000)}`, 5, 4000));
    // The other way: an outsider in one reading, a descendant in the next, is named at the first.
    const other = disturbed();
    other.steps.push(() => {
      other.readings.processes = [listing(908, APP, 1)];
      other.end(5);
    });
    expect(await watched(other, ["--measure", "x"], 5)).toBe(75);
  });

  it("names a GPU measure's own command, --gpu included, in the rerun its invalidation asks", async () => {
    const fake = disturbed();
    fake.steps.push(() => {
      fake.readings.processes = [listing(913, APP, 1)];
      fake.end(5);
    });
    expect(await watched(fake, ["--measure", "--gpu", "x"], 5)).toBe(75);
    expect(fake.err.at(-1)).toBe(`kiln-gate: measure invalidated: ${APP} started between ${at(0)} and ${at(2000)} during ${at(0)}..${at(2000)}; its command exited 5: rerun it (see: kiln-gate.sh --measure --gpu -- x)`);
  });

  it("ends the walk up the parents at a cycle or a parent missing from the reading, the process then counted outside the tree", async () => {
    for (const processes of [[listing(909, APP, 910), listing(910, "/bin/sh", 909)], [listing(911, APP, 4242)], [listing(912, APP, 912)]]) {
      const fake = disturbed();
      fake.steps.push(() => {
        fake.readings.processes = processes;
        fake.end(5);
      });
      expect([processes, await watched(fake, ["--measure", "x"], 5)]).toStrictEqual([processes, 75]);
      expect(fake.err).toStrictEqual(said(`${APP} started between ${at(0)} and ${at(2000)}`, 5, 2000));
    }
  });

  /** A fake whose measure is admitted beside `APP`, marked idle, at `share` percent while the user is away. */
  function idleAdmitted(share: string): { readonly fake: Machine; readonly path: string } {
    const fake = disturbed(`idle: ${APP}\n${OTHER}\n`);
    away(fake);
    const path = `/Applications/${APP}.app/Contents/MacOS/${APP}`;
    fake.readings.processes = [listing(730, path)];
    fake.readings.ps = ` ${share} ${path}\n 0.0 /Applications/${APP}.app/Contents/Frameworks/${APP} Helper.app/Contents/MacOS/${APP} Helper\n`;
    return { fake, path };
  }

  it("ends with the guard's own error when a reading throws while the command runs, the command first awaited to its end", async () => {
    const { fake } = idleAdmitted("0.5");
    let startedYet = false;
    const ran = run(["kiln-gate.sh", "--measure", "x"], {
      ...fake.io,
      start: (command, rest, env, tool) => {
        startedYet = true;
        return fake.io.start(command, rest, env, tool);
      },
      query: (command, rest, timeoutMs) => {
        if (startedYet && [command, ...rest].join(" ") !== LISTING) {
          fake.end(4);
          throw new Error("ps gone");
        }
        return fake.io.query(command, rest, timeoutMs);
      },
    });
    await expect(ran).rejects.toStrictEqual(new Error("ps gone"));
  });

  it("keeps watching a disturber admitted idle: once its bundle's share reaches the idle share during the run, the measure is invalidated, named as turned busy", async () => {
    const { fake, path } = idleAdmitted("0.5");
    fake.steps.push(() => {
      fake.readings.ps = ` 0.5 ${path}\n 49.5 /Applications/${APP}.app/Contents/Frameworks/${APP} Helper.app/Contents/MacOS/${APP} Helper\n`;
      fake.end(4);
    });
    expect(await watched(fake, ["--measure", "x"], 4)).toBe(75);
    expect(fake.err).toStrictEqual(said(`${APP} turned busy between ${at(0)} and ${at(2000)} (50% of one core)`, 4, 2000));
    expect(guardRecords(fake, "ended").map((record) => record["invalidated"])).toStrictEqual([{ cause: "turned busy", disturber: APP, share: 50, clean: at(0), seen: at(2000), window: { start: at(0), end: at(2000) } }]);
  });

  it("invalidates a measure whose idle-admitted disturber's share cannot be read during the run, or which no longer runs, each cause in its own words and record, and keeps one that stays idle", async () => {
    const runWindow = { start: at(0), end: at(2000) };
    for (const [ps, status, line, record] of [
      [undefined, 0, `the share of ${APP} could not be read between ${at(0)} and ${at(2000)} (ps could not start (ENOENT))`, { cause: "share unseen", disturber: APP, why: "ps could not start (ENOENT)" }],
      ["garbled\n", 0, `the share of ${APP} could not be read between ${at(0)} and ${at(2000)} (ps line 1 unreadable: 'garbled')`, { cause: "share unseen", disturber: APP, why: "ps line 1 unreadable: 'garbled'" }],
      [" 0.5 /x\n", 1, `the share of ${APP} could not be read between ${at(0)} and ${at(2000)} (ps exited 1)`, { cause: "share unseen", disturber: APP, why: "ps exited 1" }],
      [" 0.0 /usr/bin/other\n", 0, `${APP} no longer runs between ${at(0)} and ${at(2000)} (no process of its bundle listed)`, { cause: "gone", disturber: APP }],
      ["", 0, `${APP} no longer runs between ${at(0)} and ${at(2000)} (no process of its bundle listed)`, { cause: "gone", disturber: APP }],
    ] as const) {
      const { fake } = idleAdmitted("0.5");
      fake.steps.push(() => {
        fake.readings.ps = ps;
        fake.readings.psStatus = status;
        fake.end(4);
      });
      expect([ps, status, await watched(fake, ["--measure", "x"], 4)]).toStrictEqual([ps, status, 75]);
      expect(fake.err).toStrictEqual(said(line, 4, 2000));
      expect([guardRecords(fake, "disturbed").map((one) => one["cause"]), guardRecords(fake, "ended").map((one) => one["invalidated"])]).toStrictEqual([[record.cause], [{ ...record, clean: at(0), seen: at(2000), window: runWindow }]]);
    }
    const { fake: steady } = idleAdmitted("1.9");
    steady.steps.push(() => undefined, () => {
      steady.end(4);
    });
    expect(await watched(steady, ["--measure", "x"], 4)).toBe(4);
    // Its share is read at its admission and at each of the guard's three readings: at once, after the first poll, and
    // after the end.
    expect(steady.queries.filter((query) => query === SHARES)).toStrictEqual([SHARES, SHARES, SHARES, SHARES]);
  });

  it("invalidates a measure whose idle-admitted disturber's share reaches exactly the idle share during the run, at 2.0", async () => {
    const { fake, path } = idleAdmitted("0.5");
    fake.steps.push(() => {
      fake.readings.ps = ` 2.0 ${path}\n`;
      fake.end(4);
    });
    expect(await watched(fake, ["--measure", "x"], 4)).toBe(75);
    expect(fake.err).toStrictEqual(said(`${APP} turned busy between ${at(0)} and ${at(2000)} (2% of one core)`, 4, 2000));
  });

  it("sums an idle-admitted disturber's shares in integers during the run, so that shares a float sum puts under 2% invalidate it", async () => {
    const { fake, path } = idleAdmitted("0.5");
    const helper = `/Applications/${APP}.app/Contents/Frameworks/${APP} Helper.app/Contents/MacOS/${APP} Helper`;
    fake.steps.push(() => {
      fake.readings.ps = ` 0.7 ${path}\n 0.6 ${helper}\n 0.7 ${helper}\n`;
      fake.end(4);
    });
    expect(await watched(fake, ["--measure", "x"], 4)).toBe(75);
    expect(fake.err).toStrictEqual(said(`${APP} turned busy between ${at(0)} and ${at(2000)} (2% of one core)`, 4, 2000));
  });

  it("makes a measure wait, in its own words, while the share of a disturber its mode tolerates cannot be read at its start", async () => {
    const fake = disturbed(`idle: ${APP}\n`);
    away(fake);
    const path = `/Applications/${APP}.app/Contents/MacOS/${APP}`;
    fake.readings.processes = [listing(780, path)];
    fake.readings.ps = ` 0.0 ${path}\n`;
    fake.readings.psStatus = 1;
    fake.steps.push(() => {
      fake.readings.psStatus = 0;
    });
    expect(await runs(fake, ["--measure", "x"], 6)).toBe(6);
    expect(waits(fake)).toStrictEqual([["unseen", `the share of ${APP} cannot be read: ps exited 1`]]);
  });

  it("reads no share while a measure waits on a disturber the active mode does not tolerate, or while no mode is set", async () => {
    for (const [text, moded] of [[`${APP}\n`, true], [`idle: ${APP}\n`, false]] as const) {
      const fake = disturbed(text);
      if (moded) {
        away(fake);
      }
      const path = `/Applications/${APP}.app/Contents/MacOS/${APP}`;
      fake.readings.processes = [listing(781, path)];
      fake.readings.ps = ` 0.0 ${path}\n`;
      fake.steps.push(() => {
        fake.readings.processes = [];
      });
      expect([text, moded, await runs(fake, ["--measure", "x"]), waits(fake), fake.queries.filter((query) => query === SHARES)]).toStrictEqual([text, moded, 0, [["calm", `${APP} is running`]], []]);
    }
  });

  it("reads no share during the run of a measure no idle disturber was admitted beside", async () => {
    const fake = disturbed(`idle: ${APP}\n`);
    fake.steps.push(() => {
      fake.end(4);
    });
    expect(await watched(fake, ["--measure", "x"], 4)).toBe(4);
    expect(fake.queries.filter((query) => query === SHARES)).toStrictEqual([]);
  });

  it("names a disturber that takes, during the run, a pid the start saw held by a process that was no disturber", async () => {
    const fake = disturbed();
    fake.readings.processes = [listing(711, "/usr/bin/other")];
    fake.steps.push(() => {
      fake.readings.processes = [listing(711, APP)];
      fake.end(4);
    });
    expect(await watched(fake, ["--measure", "x"], 4)).toBe(75);
    expect(fake.err).toStrictEqual(said(`${APP} started between ${at(0)} and ${at(2000)}`, 4, 2000));
  });

  it("names another disturber that takes, during the run, the pid of an idle disturber the start admitted: a pid seen is a pid and a name", async () => {
    const fake = disturbed(`idle: ${APP}\n${OTHER}\n`);
    away(fake);
    const path = `/Applications/${APP}.app/Contents/MacOS/${APP}`;
    fake.readings.processes = [listing(712, path)];
    fake.readings.ps = ` 0.5 ${path}\n`;
    fake.steps.push(() => {
      fake.readings.processes = [listing(712, `/Applications/${OTHER}.app/Contents/MacOS/${OTHER}`)];
      fake.end(4);
    });
    expect(await watched(fake, ["--measure", "x"], 4)).toBe(75);
    expect(fake.err).toStrictEqual(said(`${OTHER} started between ${at(0)} and ${at(2000)}`, 4, 2000));
  });

  it("makes a measure wait for an idle disturber not marked so while the user is away, for a marked one that is busy or has no bundle of its name, and for any while the user is present", async () => {
    // A tolerated one held back says why: busy, with its share against the bound, or outside any bundle of its name.
    for (const [text, comm, share, gone, why] of [
      [`${APP}\n`, `/Applications/${APP}.app/Contents/MacOS/${APP}`, "0.0", true, `${APP} is running`],
      [`idle: ${APP}\n`, `/Applications/${APP}.app/Contents/MacOS/${APP}`, "50.0", true, `${APP} is running, busy (50.0% of one core, idle under 2.0%)`],
      [`idle: ${APP}\n`, `/Applications/${APP}.app/Contents/MacOS/${APP}`, "2.0", true, `${APP} is running, busy (2.0% of one core, idle under 2.0%)`],
      [`idle: ${APP}\n`, `/Library/Daemons/${APP}`, "0.0", true, `${APP} is running outside any ${APP}.app bundle, so never idle`],
      [`idle: ${APP}\n`, `/Applications/${APP}.app/Contents/MacOS/${APP}`, "0.0", false, `${APP} is running`],
    ] as const) {
      const fake = disturbed(text);
      if (gone) {
        away(fake);
      }
      fake.readings.processes = [listing(706, comm)];
      fake.readings.ps = ` ${share} ${comm}\n`;
      fake.steps.push(() => {
        fake.readings.processes = [];
      });
      expect([text, comm, share, gone, await runs(fake, ["--measure", "x"]), waits(fake)]).toStrictEqual([text, comm, share, gone, 0, [["calm", why]]]);
    }
  });

  it("makes a measure wait for an idle disturber its mode does not tolerate beside an idle one it tolerates, in either order of the listing: each disturber is judged", async () => {
    const marked = `/Applications/${APP}.app/Contents/MacOS/${APP}`;
    const unmarked = `/Applications/${OTHER}.app/Contents/MacOS/${OTHER}`;
    for (const order of [[marked, unmarked], [unmarked, marked]] as const) {
      const fake = disturbed(`idle: ${APP}\n${OTHER}\n`);
      away(fake);
      fake.readings.processes = order.map((comm, index) => listing(760 + index, comm));
      fake.readings.ps = order.map((comm) => ` 0.0 ${comm}\n`).join("");
      fake.steps.push(() => {
        fake.readings.processes = [];
      });
      expect([order, await runs(fake, ["--measure", "x"]), waits(fake)]).toStrictEqual([order, 0, [["calm", `${OTHER} is running`]]]);
    }
  });

  it("makes a measure wait, under the invented project's settings in their away mode, for an idle app it does not tolerate beside the idle one it tolerates, and admits one beside the tolerated one alone", async () => {
    const heron = "/Applications/Heron Browser.app/Contents/MacOS/Heron Browser";
    const wren = "/Applications/Wren Music.app/Contents/MacOS/Wren Music";
    for (const [comms, wait] of [
      [[heron, wren], [["calm", "Wren Music is running"]]],
      [[heron], []],
    ] as const) {
      const fake = machine();
      fake.env["KILN_DISTURBERS_FILE"] = KILN_DISTURBERS;
      mkdirSync(fake.state, { recursive: true });
      writeFileSync(join(fake.state, "mode"), "away\n");
      fake.readings.processes = comms.map((comm, index) => listing(770 + index, comm));
      fake.readings.ps = comms.map((comm) => ` 0.0 ${comm}\n`).join("");
      fake.steps.push(() => {
        fake.readings.processes = [];
      });
      expect([comms, await runs(fake, ["--measure", "x"], 6), waits(fake)]).toStrictEqual([comms, 6, wait]);
    }
  });

  it("never empties a directory of the user's at a place's path, heavy, light, a measure's light or second heavy place, or the GPU slot, heavy or light: exit 2, one line, the command not run", async () => {
    for (const [args, suffix] of [[["--heavy", "x"], ""], [["--light", "x"], ".light.1"], [["--measure", "x"], ".light.3"], [["--measure", "x"], ".heavy.2"], [["--heavy", "--gpu", "x"], ".gpu"], [["--light", "--gpu", "x"], ".gpu"]] as const) {
      const fake = machine();
      const path = `${fake.lock}${suffix}`;
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, "keep.txt"), "the user's data\n");
      const old = (START - STALE_MS - 1000) / 1000;
      utimesSync(path, old, old);
      expect([args, await runs(fake, args), fake.err, fake.commands, readFileSync(join(path, "keep.txt"), "utf8")]).toStrictEqual([
        args,
        2,
        [`error: kiln-gate: ${path} holds keep.txt, which the lock never writes: left alone, since the lock removes only what it made; the command was not run (see: kiln-gate.sh --help)`],
        [],
        "the user's data\n",
      ]);
    }
  });

  it("says that a measure with no disturber to watch runs unguarded, and logs whether each measure was guarded", async () => {
    const bare = machine();
    bare.env["KILN_DISTURBERS_FILE"] = join(dirname(bare.lock), "none");
    expect([await runs(bare, ["--measure", "x"]), bare.err, bare.commands.length]).toStrictEqual([0, ["kiln-gate: this measure runs unguarded: no disturber is named, so nothing is watched while it runs"], 1]);
    // The control: the settings' disturbers are watched, said by nothing, and a run of another class records nothing of it.
    const guarded = machine();
    expect([await runs(guarded, ["--measure", "x"]), guarded.err]).toStrictEqual([0, []]);
    const heavy = machine();
    expect(await runs(heavy, ["--heavy", "x"])).toBe(0);
    const started = (fake: Machine): unknown => logged(fake).find((record) => record["event"] === "started")?.["guarded"];
    expect([started(bare), started(guarded), started(heavy)]).toStrictEqual([false, true, undefined]);
  });

  it("logs its start and end while another run holds the store's mutex, the ended record whole", async () => {
    const fake = machine();
    const start = fake.io.start;
    const io: RunIo = {
      ...fake.io,
      env: fake.env,
      start: (command, rest, env, tool) => {
        mkdirSync(join(fake.state, "mutex"));
        writeFileSync(join(fake.state, "mutex", "expires"), `${String(fake.io.now() + MUTEX_MS / 2)} other`);
        const started = start(command, rest, env, tool);
        fake.end(3);
        return started;
      },
    };
    expect(await run([fake.script, "--heavy", "x"], io, fake.hooks)).toBe(3);
    const ended = logged(fake).filter((record) => record["event"] === "ended");
    expect([events(fake).slice(-2), ended.length, Object.keys(ended[0] ?? {}).sort(), ended[0]?.["code"]]).toStrictEqual([["started", "ended"], 1, ["at", "code", "event", "host", "id", "load", "ms", "pid"], 3]);
  });

  it("says once that its log cannot be written, with why, and runs all the same", async () => {
    const fake = machine();
    mkdirSync(join(fake.state, "log.jsonl"), { recursive: true });
    expect([await runs(fake, ["--heavy", "x"]), fake.commands.length, fake.err]).toStrictEqual([0, 1, [`kiln-gate: its log cannot be written (EISDIR: illegal operation on a directory, open '${join(fake.state, "log.jsonl")}'): its events are not recorded`]]);
  });

  it("refuses a settings file the variable names that does not exist: exit 2, one line, nothing queued or made", async () => {
    const fake = machine();
    const file = join(dirname(fake.lock), "mistyped.settings");
    fake.env["MACHINE_GATE_SETTINGS"] = file;
    expect([await runs(fake, ["--heavy", "x"]), fake.err, fake.commands, existsSync(fake.lock), existsSync(fake.state)]).toStrictEqual([
      2,
      [`error: machine-gate: ${file}: the settings file MACHINE_GATE_SETTINGS names does not exist; the command was not run`],
      [],
      false,
      false,
    ]);
  });

  it("refuses a lock whose directory others may write in, before it reads or writes anything: exit 2, one line", async () => {
    const fake = machine();
    shut(dirname(fake.lock), 0o777);
    expect([await runs(fake, ["--heavy", "x"]), fake.err, fake.commands, existsSync(fake.lock), existsSync(`${fake.lock}.state`)]).toStrictEqual([
      2,
      [`error: kiln-gate: the lock ${fake.lock} cannot be kept there: its directory ${dirname(fake.lock)} is writable by others; the command was not run (see: kiln-gate.sh --help)`],
      [],
      false,
      false,
    ]);
    const reserving = machine();
    shut(dirname(reserving.lock), 0o777);
    expect([await runs(reserving, ["--reserve", String(SELF), "--for", "1h"]), reserving.err, existsSync(`${reserving.lock}.measure`)]).toStrictEqual([
      2,
      [`error: kiln-gate: the lock ${reserving.lock} cannot be kept there: its directory ${dirname(reserving.lock)} is writable by others; no reservation made (see: kiln-gate.sh --help)`],
      false,
    ]);
    chmodSync(dirname(reserving.lock), 0o700);
    chmodSync(dirname(fake.lock), 0o700);
  });

  it("refuses a link planted at a place's path, its target kept, and makes its places for this user alone", async () => {
    const fake = machine();
    const target = mkdtempSync(join(tmpdir(), "planted-"));
    dirs.push(target);
    writeFileSync(join(target, "keep.txt"), "mine");
    symlinkSync(target, `${fake.lock}.measure`);
    expect([await runs(fake, ["--heavy", "x"]), fake.err, fake.commands, readdirSync(target)]).toStrictEqual([
      2,
      [`error: kiln-gate: ${fake.lock}.measure is no directory the lock made: left alone, since the lock removes only what it made; the command was not run (see: kiln-gate.sh --help)`],
      [],
      ["keep.txt"],
    ]);
    rmSync(`${fake.lock}.measure`);
    // Its place, the command line it holds, and the store, as the run left them while its command ran.
    const modes = machine();
    const start = modes.io.start;
    const seen: number[] = [];
    const code = await run([modes.script, "--heavy", "x"], {
      ...modes.io,
      env: modes.env,
      start: (command, rest, env, tool) => {
        seen.push(statSync(modes.lock).mode & 0o777, statSync(join(modes.lock, "command")).mode & 0o777, statSync(modes.state).mode & 0o777);
        const started = start(command, rest, env, tool);
        modes.end(0);
        return started;
      },
    }, modes.hooks);
    expect([code, seen]).toStrictEqual([0, [0o700, 0o600, 0o700]]);
  });

  it("writes every file of its place for this user alone, the command's start time too", async () => {
    const fake = machine();
    const mask = process.umask(0o022);
    try {
      // The emulation first: a file written with no mode is readable by others under this mask.
      const control = join(dirname(fake.lock), "control");
      writeFileSync(control, "");
      expect(statSync(control).mode & 0o777).toBe(0o644);
      const seen: (readonly [string, number])[] = [];
      const io: RunIo = {
        ...fake.io,
        env: fake.env,
        // Read at the load the `started` record asks for, after the command's start time is written.
        query: (command, args, timeoutMs) => {
          if (existsSync(join(fake.lock, "child")) && seen.length === 0) {
            for (const name of ["holder", "pid", "command", "class", "child"]) {
              seen.push([name, statSync(join(fake.lock, name)).mode & 0o777]);
            }
          }
          return fake.io.query(command, args, timeoutMs);
        },
        start: (command, rest, env, tool) => {
          const started = fake.io.start(command, rest, env, tool);
          fake.end(0);
          return started;
        },
      };
      expect(await run([fake.script, "--heavy", "x"], io, fake.hooks)).toBe(0);
      expect(seen).toStrictEqual([
        ["holder", 0o600],
        ["pid", 0o600],
        ["command", 0o600],
        ["class", 0o600],
        ["child", 0o600],
      ]);
    } finally {
      process.umask(mask);
    }
  });

  it("keeps its places while its command runs when it throws after the start, and gives them back at its end", async () => {
    const fake = machine();
    let thrown = (): void => undefined;
    const threw = new Promise<void>((done) => {
      thrown = done;
    });
    fake.onIdentify.set(CHILD, () => {
      thrown();
      throw new Error("ps gone");
    });
    // The command is not ended at its start: the test ends it after it looked.
    const running = run([fake.script, "--heavy", "x"], { ...fake.io, env: fake.env }, fake.hooks);
    await threw;
    const heldWhileRunning = existsSync(fake.lock);
    fake.end(0);
    await expect(running).rejects.toStrictEqual(new Error("ps gone"));
    expect([heldWhileRunning, existsSync(fake.lock)]).toStrictEqual([true, false]);
  });

  it("writes a measure's entry in the waiting room for this user alone", async () => {
    const fake = machine();
    const mask = process.umask(0o022);
    try {
      // The emulation first: a file written with no mode is readable by others under this mask.
      const control = join(dirname(fake.lock), "control");
      writeFileSync(control, "");
      expect(statSync(control).mode & 0o777).toBe(0o644);
      let mode = -1;
      const code = await run(
        [fake.script, "--measure", "x"],
        {
          ...fake.io,
          env: fake.env,
          start: (command, rest, env, tool) => {
            mode = statSync(join(`${fake.lock}.measure`, String(SELF))).mode & 0o777;
            const started = fake.io.start(command, rest, env, tool);
            fake.end(0);
            return started;
          },
        },
        fake.hooks,
      );
      expect([code, mode]).toStrictEqual([0, 0o600]);
    } finally {
      process.umask(mask);
    }
  });

  it("knows a process by its executable alone, never by an argument or a directory that holds a disturber's or the lock's name: the listing asks ps for no argument", async () => {
    const heron = "/Applications/Heron Browser.app/Contents/MacOS/Heron Browser";
    for (const [comm, wait] of [
      // The control: the disturber itself holds the measure.
      [heron, [["calm", "Heron Browser is running"]]],
      // A session whose working files and prompt name the disturber and the lock: its executable is its own.
      ["/opt/u/notes on Heron Browser/kiln-gate.sh --measure/claude", []],
      ["/usr/local/bin/node", []],
    ] as const) {
      const fake = machine();
      fake.env["KILN_DISTURBERS_FILE"] = KILN_DISTURBERS;
      fake.readings.processes = [listing(780, comm)];
      fake.readings.ps = ` 0.0 ${comm}\n`;
      fake.steps.push(() => {
        fake.readings.processes = [];
      });
      expect([comm, await runs(fake, ["--measure", "x"], 6), waits(fake), fake.commands.length]).toStrictEqual([comm, 6, wait, 1]);
      // Every listing asks for the pid, the parent and the executable (`comm`), never the arguments (`command`, `args`).
      expect(fake.queries.filter((one) => one.includes("/bin/ps") && !one.endsWith("-o pid=,ppid=,comm=") && !one.includes("%cpu"))).toStrictEqual([]);
      expect(fake.queries.filter((one) => /(?:^| |,)(?:command|args)=/u.test(one))).toStrictEqual([]);
    }
  });

  it("makes a measure wait for a busy disturber while the user is away, and for any disturber while present (the file's disturbers unmarked)", async () => {
    for (const gone of [true, false]) {
      const fake = disturbed();
      if (gone) {
        away(fake);
      }
      const path = `/Applications/${APP}.app/Contents/MacOS/${APP}`;
      fake.readings.processes = [listing(706, path)];
      fake.readings.ps = ` ${gone ? "50.0" : "0.0"} ${path}\n`;
      fake.steps.push(() => {
        fake.readings.processes = [];
      });
      expect([gone, await runs(fake, ["--measure", "x"]), waits(fake)]).toStrictEqual([gone, 0, [["calm", `${APP} is running`]]]);
    }
  });

  it("never watches a heavy or a light run, nor reads the disturbers file for one, malformed as it may be", async () => {
    for (const flag of ["--heavy", "--light"]) {
      const fake = disturbed(`${APP}\n${APP}\n`);
      fake.readings.processes = [listing(707, APP)];
      expect([flag, await runs(fake, [flag, "x"], 8), fake.err, fake.queries.filter((query) => query === LISTING)]).toStrictEqual([flag, 8, [], []]);
      expect(guardRecords(fake, "ended").map((record) => record["load"])).toStrictEqual(["1.0"]);
    }
  });

  it("reads a missing disturbers file as none: nothing watched", async () => {
    const fake = disturbed();
    rmSync(join(dirname(fake.lock), "disturbers"));
    fake.readings.processes = [listing(708, APP)];
    expect(await runs(fake, ["--measure", "x"], 9)).toBe(9);
    expect([fake.err, fake.queries.filter((query) => query === LISTING)]).toStrictEqual([["kiln-gate: this measure runs unguarded: no disturber is named, so nothing is watched while it runs"], []]);
  });

  it("refuses the lock's own disturbers file missing, which would silently watch nothing, a calm process given or not, and reads another missing as none", () => {
    const missing = join(mkdtempSync(join(tmpdir(), "lock-run-")), "disturbers");
    dirs.push(dirname(missing));
    expect([disturbersIn(TOOL, missing, undefined, true), disturbersIn(TOOL, missing, undefined, false), disturbersIn(TOOL, undefined, { name: "calmtest", from: "KILN_CALM_PROCESS" }, false), disturbersIn(TOOL, missing, { name: "calmtest", from: "KILN_CALM_PROCESS" }, true)]).toStrictEqual([
      { error: `error: ${TOOL}: the lock's disturbers file '${missing}' is missing: the guard would watch nothing; the command was not run` },
      { names: [] },
      { names: ["calmtest"] },
      { error: `error: ${TOOL}: the lock's disturbers file '${missing}' is missing: the guard would watch nothing; the command was not run` },
    ]);
  });

  it("reads the lock's own disturbers file when it is there, and refuses a malformed file before any calm process is checked", () => {
    const dir = mkdtempSync(join(tmpdir(), "lock-run-"));
    dirs.push(dir);
    const present = join(dir, "disturbers");
    writeFileSync(present, "a\nb\n");
    const malformed = join(dir, "malformed");
    writeFileSync(malformed, "a \n");
    expect([disturbersIn(TOOL, present, undefined, true), disturbersIn(TOOL, malformed, { name: "calmtest", from: "KILN_CALM_PROCESS" }, true)]).toStrictEqual([
      { names: ["a", "b"] },
      { error: `error: ${TOOL}: the disturbers file '${malformed}', line 1: blanks around the name: 'a '; the command was not run` },
    ]);
  });

  it("refuses a measure whose disturbers file is malformed or cannot be read: one line, exit 2, the command not run, nothing queued", async () => {
    const malformed = disturbed(`${APP}\n${APP} \n`);
    const file = join(dirname(malformed.lock), "disturbers");
    expect(await runs(malformed, ["--measure", "x"])).toBe(2);
    expect([malformed.err, malformed.commands, existsSync(join(malformed.state, "queue"))]).toStrictEqual([[`error: kiln-gate: the disturbers file '${file}', line 2: blanks around the name: '${APP} '; the command was not run`], [], false]);
    const unreadable = disturbed();
    const directory = join(dirname(unreadable.lock), "disturbers");
    rmSync(directory);
    mkdirSync(directory);
    expect(await runs(unreadable, ["--measure", "x"])).toBe(2);
    expect([unreadable.err, unreadable.commands, existsSync(join(unreadable.state, "queue"))]).toStrictEqual([[`error: kiln-gate: the disturbers file '${directory}' cannot be read: Error: EISDIR: illegal operation on a directory, read; the command was not run`], [], false]);
  });

  it("refuses a measure whose calm process is no name the file would take: one line naming the variable, escaped and bounded, exit 2, the command not run", async () => {
    const cases: readonly (readonly [string, string])[] = [
      ["/Applications/calmtest", "a slash, where a name is a basename"],
      ["calmtest ", "blanks around the name"],
      ["calm\u001b[2Jtest", "a control character"],
      ["idle: calmtest", "an idle mark, which this file does not read: a mode of the settings tolerates an app (tolerate = <name>)"],
      ["ps", "a process the guard itself starts at each reading"],
      [`${"c".repeat(100)}\u00e9`, "a character ps does not print as is, outside printable ASCII"],
    ];
    for (const [calm, why] of cases) {
      const fake = disturbed();
      fake.env["KILN_CALM_PROCESS"] = calm;
      expect([calm, await runs(fake, ["--measure", "x"]), fake.err, fake.commands, existsSync(join(fake.state, "queue"))]).toStrictEqual([calm, 2, [`error: kiln-gate: KILN_CALM_PROCESS: ${why}: '${escaped(calm, 80)}'; the command was not run`], [], false]);
    }
  });

  it("refuses a calm process the file already names, marked idle-admissible or not", async () => {
    for (const text of [`${APP}\n`, `idle: ${APP}\n`]) {
      const fake = disturbed(text);
      fake.env["KILN_CALM_PROCESS"] = APP;
      expect([text, await runs(fake, ["--measure", "x"]), fake.err]).toStrictEqual([text, 2, [`error: kiln-gate: KILN_CALM_PROCESS: given twice: '${APP}'; the command was not run`]]);
    }
  });

  it("adds the calm process to the file's disturbers", async () => {
    for (const [calm, text] of [["calmtest", `${APP}\n`], ["calmtest", `# none\n`]] as const) {
      const fake = disturbed(text);
      fake.env["KILN_CALM_PROCESS"] = calm;
      fake.steps.push(() => {
        fake.readings.processes = [listing(709, calm), listing(710, APP)];
        fake.end(0);
      });
      expect([calm, await watched(fake, ["--measure", "x"], 0)]).toStrictEqual([calm, 75]);
      expect(guardRecords(fake, "ended").map((record) => record["invalidated"])).toStrictEqual([{ cause: "started", disturber: calm, clean: at(0), seen: at(2000), window: { start: at(0), end: at(2000) } }]);
    }
  });

  it("gives every reading the run makes 10 seconds to answer, its machine's and its guard's, so that a command that hangs never holds the lock", async () => {
    const fake = disturbed(`idle: ${APP}\n`);
    away(fake);
    const path = `/Applications/${APP}.app/Contents/MacOS/${APP}`;
    fake.readings.processes = [listing(740, path)];
    fake.readings.ps = ` 0.5 ${path}\n`;
    fake.steps.push(() => {
      fake.end(0);
    });
    expect(await watched(fake, ["--measure", "x"], 0)).toBe(0);
    const kinds = (timeouts: readonly string[]): string[] => [...new Set(timeouts.map((one) => one.slice(0, one.indexOf(" @ "))))].sort();
    expect([kinds(fake.timeouts), fake.timeouts.filter((one) => !one.endsWith(" @ 10000"))]).toStrictEqual([["/usr/bin/env LC_ALL=C /bin/df -k /", LISTING, "/usr/bin/env LC_ALL=C /usr/bin/memory_pressure", SHARES, "/usr/bin/env LC_ALL=C /usr/sbin/sysctl -n vm.loadavg"].sort(), []]);
  });

  it("gives every identify the settings' read_timeout, never a time of its own", async () => {
    // The invented project's settings with a read_timeout of 15 s, not the default 10, its disturbers by their full path.
    const dir = mkdtempSync(join(tmpdir(), "lock-timeout-"));
    dirs.push(dir);
    const kiln = readFileSync(KILN_SETTINGS, "utf8");
    const slow = kiln.replace("read_timeout = 10\n", "read_timeout = 15\n").replace("disturbers_file = kiln.disturbers\n", `disturbers_file = ${join(dirname(KILN_SETTINGS), "kiln.disturbers")}\n`);
    expect([kiln.includes("read_timeout = 10\n"), slow.includes("read_timeout = 15\n"), slow.includes("= kiln.disturbers")]).toStrictEqual([true, true, false]);
    writeFileSync(join(dir, "slow.settings"), slow);
    const fake = machine(undefined, { file: join(dir, "slow.settings"), prefix: "KILN_", script: "kiln-gate.sh" });
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    // This run's own start time, then its command's: two at least, each given 15 s.
    expect([fake.identifyTimeouts.length >= 2, fake.identifyTimeouts.filter((ms) => ms !== 15_000)]).toStrictEqual([true, []]);
  });

  it("logs the load as null when sysctl cannot run, at the start and at the end, the load bound off", async () => {
    const fake = machine();
    // An unread load holds every run unless the load bound is off: off, the measure runs, its load logged as unread.
    fake.env["KILN_LOAD_CEILING"] = "off";
    const io: RunIo = { ...fake.io, query: (command, args) => (args.includes("/usr/sbin/sysctl") ? NOT_STARTED : fake.io.query(command, args)) };
    expect(await run(["p", "--measure", "x"], { ...io, start: (command, rest, env, tool) => { const started = io.start(command, rest, env, tool); fake.end(0); return started; } })).toBe(0);
    expect([guardRecords(fake, "started").map((record) => record["load"]), guardRecords(fake, "ended").map((record) => record["load"])]).toStrictEqual([[null], [null]]);
  });

  it("reads the invented project's disturbers file as names, which its away mode alone tolerates one of", () => {
    const text = readFileSync(KILN_DISTURBERS, "utf8");
    expect(disturbersOf("kiln-gate", text, KILN_DISTURBERS)).toStrictEqual({ names: ["Heron Browser", "Wren Music", "Lark Browser", "com.lark.backend"] });
  });
});

describe("the waiting line's key", () => {
  /** Every kind of wait once: a `Record`, so that a kind added to `WaitKind` does not compile here without its row. */
  const ROWS: Readonly<Record<WaitKind, true>> = { calm: true, unseen: true, lights: true, measure: true, reservation: true, changing: true, store: true, queue: true, gpu: true, memory: true, load: true, disk: true, held: true };
  /** Whether `name` is a kind of wait: a key of `ROWS`. */
  const isKind = (name: string): name is WaitKind => Object.hasOwn(ROWS, name);
  /** The kinds of wait, each once. */
  const WAIT_KINDS: readonly WaitKind[] = Object.keys(ROWS).filter(isKind);
  /**
   * The waits, as the loop makes them: no reason (`undefined`) for a wait within the machine's bounds or on the places
   * held, which print only the readings, and one of each kind with its words, `held`'s light slots included.
   */
  const WAITS: readonly ({ readonly kind: WaitKind; readonly why: string } | undefined)[] = [undefined, ...WAIT_KINDS.map((kind) => ({ kind, why: `the ${kind} reason` }))];

  it("changes, over every pair of waits, exactly when the wait changes, no reason and each kind's", () => {
    expect([WAIT_KINDS.length, WAITS.length]).toStrictEqual([13, 14]);
    const wrong = WAITS.flatMap((from) => WAITS.flatMap((to) => ((saidKey(from) !== saidKey(to)) === (from !== to) ? [] : [`${from?.kind ?? "none"} -> ${to?.kind ?? "none"}`])));
    expect(wrong).toStrictEqual([]);
  });

  it("changes with the words of every kind's reason, the queue's countdown apart, which is no new reason", () => {
    const wrong = WAIT_KINDS.filter((kind) => (saidKey({ kind, why: "one reason" }) === saidKey({ kind, why: "another reason" })) !== (kind === "queue"));
    expect([wrong, saidKey({ kind: "queue", why: "2 queued ahead" }) === saidKey({ kind: "queue", why: "1 queued ahead" })]).toStrictEqual([[], true]);
  });
});

describe("the waiting line's key, as it is written", () => {
  it("is the kind and the words, the queue's by its kind alone, none for no reason, so that two kinds with the same words read apart", () => {
    expect([saidKey(undefined), saidKey({ kind: "queue", why: "2 queued ahead" }), saidKey({ kind: "load", why: "same words" }), saidKey({ kind: "disk", why: "same words" })]).toStrictEqual(["/", "queue/", "load/same words", "disk/same words"]);
  });
});

describe("onChange", () => {
  it("is true at a first key and at each change, false while the key stays", () => {
    const seen = onChange();
    expect(["a", "a", "b", "a", "a"].map(seen)).toStrictEqual([true, false, true, true, false]);
  });

  it("takes undefined as no key: no change at the start, a change from and back to a key", () => {
    const seen = onChange();
    expect([undefined, "a", undefined, undefined, "a"].map(seen)).toStrictEqual([false, true, true, false, true]);
  });
});

/** The places the runs of `fake` started in, as its log records them, in order. */
function placesStarted(fake: Machine): unknown[] {
  return readFileSync(join(fake.state, "log.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line): unknown => JSON.parse(line))
    .filter((record): record is Record<string, unknown> => typeof record === "object" && record !== null && "event" in record && record.event === "started")
    .map((record) => record["place"]);
}

/** Makes `place` of `fake` held by the live process `pid`, its declaration file holding `declared` when given. */
function heldBy(fake: Machine, place: string, pid: number, declared?: string): void {
  fake.started.set(pid, `s${String(pid)}`);
  mkdirSync(place);
  writeFileSync(join(place, "pid"), `${String(pid)}\n`);
  if (declared !== undefined) {
    writeFileSync(join(place, "declared"), declared);
  }
}

/** A fake machine whose run reads the heavy slots file beside its lock, which the settings give a most age of 180 s. */
function slotted(): Machine {
  const fake = machine();
  fake.env["KILN_HEAVY_SLOTS_FILE"] = join(dirname(fake.lock), "heavyslots");
  return fake;
}

/**
 * Writes `text` into the heavy slots file of `fake`, changed `ageMs` before the fake machine's clock: the settings'
 * most age is 180 s, so a file written at the clock counts.
 */
function slotsSay(fake: Machine, text: string, ageMs = 0): void {
  const file = join(dirname(fake.lock), "heavyslots");
  writeFileSync(file, text);
  const at = (fake.io.now() - ageMs) / 1000;
  utimesSync(file, at, at);
}

/** The invented project's settings without the heavy slots' most age, written in a directory of the test's own. */
function noAgeSettings(): string {
  const dir = mkdtempSync(join(tmpdir(), "lock-noage-"));
  dirs.push(dir);
  const file = join(dir, "kiln.settings");
  writeFileSync(file, readFileSync(KILN_SETTINGS, "utf8").replace("heavy_slots_max_age = 180\n", "").replace("disturbers_file = kiln.disturbers\n", `disturbers_file = ${join(dirname(KILN_SETTINGS), "kiln.disturbers")}\n`));
  return file;
}

/** What the first heavy run of the slot-2 tests declared: one core and 2 GiB, as the lock writes it. */
const DECLARED_FIRST = '{"cores":1,"memoryMiB":2048}\n';

/**
 * A declaration that fits beside it on the fake machine (10 cores, 16 GiB, 50% free, a floor of 30%): 4 + 1 cores of the
 * 8 beside two light slots, 1024 of the 3276 MiB above the floor.
 */
const FITTING = ["--cores", "4", "--memory", "1024"] as const;

/** The second heavy place's records in the log of `fake`: each stage, the free memory read and the verdict. */
function secondHeavy(fake: Machine): unknown[] {
  return logged(fake)
    .filter((record) => record["event"] === "second-heavy")
    .map((record) => [record["stage"], record["free"], record["verdict"]]);
}

describe("run, a second heavy slot", () => {
  it("takes the second heavy place while the lock is held, only when the heavy slots' file says 2", async () => {
    const fake = slotted();
    heldBy(fake, fake.lock, 7, DECLARED_FIRST);
    slotsSay(fake, "2\n");
    let inside = false;
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        inside = readFileSync(join(`${fake.lock}.heavy.2`, "pid"), "utf8") === "100\n";
        const started = fake.io.start(command, rest, env, tool);
        fake.end(0);
        return started;
      },
    };
    expect(await run(["p", ...FITTING, "x"], io)).toBe(0);
    expect([inside, placesStarted(fake), existsSync(`${fake.lock}.heavy.2`), existsSync(join(fake.lock, "pid")), fake.sleeps]).toStrictEqual([true, [`${fake.lock}.heavy.2`], false, true, []]);
    expect(fake.commands).toStrictEqual([{ command: ["x"], held: `${fake.lock} 100` }]);
  });

  it("waits for the lock while the heavy slots' file is missing, says 1, or holds what is no count of heavy slots", async () => {
    for (const text of [undefined, "1", "3", "02"]) {
      const fake = slotted();
      heldBy(fake, fake.lock, 7);
      if (text !== undefined) {
        slotsSay(fake, `${text}\n`);
      }
      fake.steps.push(() => {
        rmSync(fake.lock, { recursive: true, force: true });
      });
      expect(await runs(fake, ["x"])).toBe(0);
      const ignored = text === "3" || text === "02" ? [`kiln-gate: ${join(dirname(fake.lock), "heavyslots")} holds no count of heavy slots, 1 or 2 (${text}): ignored`] : [];
      expect([text, placesStarted(fake), waits(fake), fake.err.filter((line) => line.includes("heavy slots"))]).toStrictEqual([text, [fake.lock], [["held", "the places it may take are held"]], ignored]);
      expect(existsSync(`${fake.lock}.heavy.2`)).toBe(false);
    }
  });

  it("never gives the second heavy place to a GPU run: it waits for the lock, whatever the file says", async () => {
    const fake = slotted();
    heldBy(fake, fake.lock, 7);
    slotsSay(fake, "2\n");
    fake.steps.push(() => {
      rmSync(fake.lock, { recursive: true, force: true });
    });
    expect(await runs(fake, ["--heavy", "--gpu", ...FITTING, "x"])).toBe(0);
    expect([placesStarted(fake), waits(fake), existsSync(`${fake.lock}.heavy.2`)]).toStrictEqual([[fake.lock], [["held", "the places it may take are held"]], false]);
  });

  it("refuses a third heavy run: it waits while both heavy places are held, and takes the first one freed", async () => {
    const fake = slotted();
    heldBy(fake, fake.lock, 7, DECLARED_FIRST);
    heldBy(fake, `${fake.lock}.heavy.2`, 8);
    slotsSay(fake, "2\n");
    fake.steps.push(() => {
      rmSync(`${fake.lock}.heavy.2`, { recursive: true, force: true });
    });
    expect(await runs(fake, [...FITTING, "x"])).toBe(0);
    expect([placesStarted(fake), waits(fake), fake.sleeps.length]).toStrictEqual([[`${fake.lock}.heavy.2`], [["held", "the places it may take are held"]], 1]);
  });

  it("holds a measure back while the second heavy place is held, the lock free, whatever the file says now", async () => {
    for (const text of ["2", "1"]) {
      const fake = slotted();
      heldBy(fake, `${fake.lock}.heavy.2`, 8);
      slotsSay(fake, `${text}\n`);
      fake.steps.push(() => {
        rmSync(`${fake.lock}.heavy.2`, { recursive: true, force: true });
      });
      expect(await runs(fake, ["--measure", "x"])).toBe(0);
      expect([text, placesStarted(fake), waits(fake)[0]]).toStrictEqual([text, [fake.lock], ["held", "a heavy run is going"]]);
    }
  });

  it("gives the second heavy place back when a measure entered the room as it took it", async () => {
    const fake = slotted();
    heldBy(fake, fake.lock, 7, DECLARED_FIRST);
    // Its start time beside its pid, so that the run reads the holder by identifying it.
    writeFileSync(join(fake.lock, "holder"), JSON.stringify({ pid: 7, started: "s7" }));
    slotsSay(fake, "2\n");
    fake.started.set(8, "s8");
    let once = true;
    // The lock's holder is read as the run reaps the lock, after its first look at the room and before it checks again holding the second place.
    fake.onIdentify.set(7, () => {
      if (once) {
        once = false;
        mkdirSync(`${fake.lock}.measure`, { recursive: true });
        writeFileSync(join(`${fake.lock}.measure`, "8"), "");
      }
    });
    fake.steps.push(() => {
      rmSync(join(`${fake.lock}.measure`, "8"), { force: true });
    });
    expect(await runs(fake, [...FITTING, "x"])).toBe(0);
    expect([waits(fake), placesStarted(fake), existsSync(`${fake.lock}.heavy.2`)]).toStrictEqual([[["measure", "a measure waits"]], [`${fake.lock}.heavy.2`], false]);
  });

  it("opens the second heavy place only where both runs declared needs that fit, saying why it waits for the lock otherwise", async () => {
    const refused = (why: string): [string, string] => ["held", `the lock is held, and the second heavy place refused: ${why}`];
    const cases = [
      { args: ["x"], first: DECLARED_FIRST, why: "this run does not declare both its cores and its peak memory" },
      { args: ["--cores", "4", "x"], first: DECLARED_FIRST, why: "this run does not declare both its cores and its peak memory" },
      { args: [...FITTING, "x"], first: undefined, why: "the first heavy run did not declare both its cores and its peak memory" },
      { args: [...FITTING, "x"], first: '{"cores":1}\n', why: "the first heavy run did not declare both its cores and its peak memory" },
      { args: [...FITTING, "x"], first: "not a declaration\n", why: "the first heavy run did not declare both its cores and its peak memory" },
      { args: ["--cores", "8", "--memory", "1024", "x"], first: DECLARED_FIRST, why: "9 cores declared, more than the 8 free beside 2 light slots" },
      { args: ["--cores", "4", "--memory", "3277", "x"], first: DECLARED_FIRST, why: "3277 MiB declared, more than the 3276 MiB free above the memory floor" },
    ] as const;
    for (const { args, first, why } of cases) {
      const fake = slotted();
      heldBy(fake, fake.lock, 7, first);
      slotsSay(fake, "2\n");
      fake.steps.push(() => {
        rmSync(fake.lock, { recursive: true, force: true });
      });
      expect(await runs(fake, args)).toBe(0);
      expect([args, first, placesStarted(fake), waits(fake), secondHeavy(fake), existsSync(`${fake.lock}.heavy.2`)]).toStrictEqual([args, first, [fake.lock], [refused(why)], [["admission", 50, why]], false]);
    }
    // The edge: exactly the cores free, and the most whole MiB above the floor, fit.
    const edge = slotted();
    heldBy(edge, edge.lock, 7, DECLARED_FIRST);
    slotsSay(edge, "2\n");
    expect(await runs(edge, ["--cores", "7", "--memory", "3276", "x"])).toBe(0);
    expect([placesStarted(edge), secondHeavy(edge)]).toStrictEqual([[`${edge.lock}.heavy.2`], [["admission", 50, "fits"], ["start", 50, "fits"]]]);
  });

  it("refuses the second heavy place while the machine's cores and memory cannot be read, saying why, and asks for them only there", async () => {
    for (const [size, cause] of [
      [undefined, "sysctl could not start (ENOENT)"],
      ["ten\n", "sysctl printed no cores and memory size ('ten')"],
    ] as const) {
      const fake = slotted();
      heldBy(fake, fake.lock, 7, DECLARED_FIRST);
      slotsSay(fake, "2\n");
      fake.readings.size = size;
      fake.steps.push(() => {
        rmSync(fake.lock, { recursive: true, force: true });
      });
      expect(await runs(fake, [...FITTING, "x"])).toBe(0);
      const why = `the machine's cores and memory cannot be read: ${cause}`;
      expect([size, placesStarted(fake), waits(fake), secondHeavy(fake)]).toStrictEqual([size, [fake.lock], [["held", `the lock is held, and the second heavy place refused: ${why}`]], [["admission", 50, why]]]);
    }
    // The control: a run that never reaches the second place never asks.
    const alone = machine();
    expect(await runs(alone, [...FITTING, "x"])).toBe(0);
    expect(alone.queries.filter((query) => query.includes("hw.memsize"))).toStrictEqual([]);
  });

  it("reads the free memory again once it made the second heavy place, and gives the place back when it cannot, saying why", async () => {
    const fake = slotted();
    heldBy(fake, fake.lock, 7, DECLARED_FIRST);
    writeFileSync(join(fake.lock, "holder"), JSON.stringify({ pid: 7, started: "s7" }));
    slotsSay(fake, "2\n");
    let once = true;
    fake.onIdentify.set(7, () => {
      if (once) {
        once = false;
        fake.readings.free = "lots";
      }
    });
    fake.steps.push(() => {
      fake.readings.free = "50";
      rmSync(fake.lock, { recursive: true, force: true });
    });
    expect(await runs(fake, [...FITTING, "x"])).toBe(0);
    const why = "the free memory cannot be read again: memory_pressure printed no free percentage from 0 to 100 ('System-wide memory free percentage: lots%')";
    expect([placesStarted(fake), waits(fake)[0], secondHeavy(fake).slice(0, 2), existsSync(`${fake.lock}.heavy.2`)]).toStrictEqual([[fake.lock], ["held", `the lock is held, and the second heavy place refused: ${why}`], [["admission", 50, "fits"], ["start", null, why]], false]);
  });

  it("reads the free memory again once it made the second heavy place, and gives the place back when it no longer fits", async () => {
    const fake = slotted();
    heldBy(fake, fake.lock, 7, DECLARED_FIRST);
    // Its start time beside its pid, so that the run reads the holder by identifying it as it reaps the lock.
    writeFileSync(join(fake.lock, "holder"), JSON.stringify({ pid: 7, started: "s7" }));
    slotsSay(fake, "2\n");
    let once = true;
    fake.onIdentify.set(7, () => {
      if (once) {
        once = false;
        fake.readings.free = "31";
      }
    });
    fake.steps.push(() => {
      rmSync(fake.lock, { recursive: true, force: true });
    });
    expect(await runs(fake, [...FITTING, "x"])).toBe(0);
    const why = "1024 MiB declared, more than the 163 MiB free above the memory floor";
    expect([placesStarted(fake), waits(fake)[0], secondHeavy(fake)[0], secondHeavy(fake)[1], existsSync(`${fake.lock}.heavy.2`)]).toStrictEqual([[fake.lock], ["held", `the lock is held, and the second heavy place refused: ${why}`], ["admission", 50, "fits"], ["start", 31, why], false]);
  });

  it("counts the heavy slots' file only while it is strictly younger than its most age, a stale or future one read as 1, said once", async () => {
    const file = (fake: Machine): string => join(dirname(fake.lock), "heavyslots");
    for (const [ageMs, why] of [
      [179_999, undefined],
      [180_000, "is 180 s old, not younger than 180 s"],
      // A minute ahead, well past the fake clock's own steps; the pure rule holds the edge at one ms.
      [-60_000, "is ahead of the clock"],
    ] as const) {
      const fake = slotted();
      heldBy(fake, fake.lock, 7, DECLARED_FIRST);
      slotsSay(fake, "2\n", ageMs);
      // Two polls held, then the lock freed: a stale file is said once however many polls read it.
      fake.steps.push(
        () => undefined,
        () => {
          rmSync(fake.lock, { recursive: true, force: true });
        },
      );
      expect(await runs(fake, [...FITTING, "x"])).toBe(0);
      const said = fake.err.filter((line) => line.includes("heavy slot"));
      expect([ageMs, placesStarted(fake), said]).toStrictEqual(why === undefined ? [ageMs, [`${fake.lock}.heavy.2`], []] : [ageMs, [fake.lock], [`kiln-gate: ${file(fake)} ${why}: read as one heavy slot`]]);
    }
  });

  it("reads a heavy slots' file whose age cannot be read as stale, said once", async () => {
    const fake = slotted();
    heldBy(fake, fake.lock, 7, DECLARED_FIRST);
    const closed = join(dirname(fake.lock), "closed");
    mkdirSync(closed);
    fake.env["KILN_HEAVY_SLOTS_FILE"] = join(closed, "heavyslots");
    chmodSync(closed, 0o000);
    fake.steps.push(() => {
      chmodSync(closed, 0o700);
      rmSync(fake.lock, { recursive: true, force: true });
    });
    try {
      expect(await runs(fake, [...FITTING, "x"])).toBe(0);
    } finally {
      chmodSync(closed, 0o700);
    }
    expect([placesStarted(fake), fake.err.filter((line) => line.includes("heavy slot"))]).toStrictEqual([[fake.lock], [`kiln-gate: ${join(closed, "heavyslots")} cannot be read (EACCES): read as one heavy slot`]]);
  });

  it("never stops or pauses a second heavy run whose file goes stale while it runs: only new admissions read the age", async () => {
    const fake = slotted();
    heldBy(fake, fake.lock, 7, DECLARED_FIRST);
    slotsSay(fake, "2\n");
    const io: RunIo = {
      ...fake.io,
      start: (command, rest, env, tool) => {
        // The governor stopped writing: its file is a day old while the second heavy run's command runs.
        slotsSay(fake, "2\n", 86_400_000);
        const started = fake.io.start(command, rest, env, tool);
        fake.end(0);
        return started;
      },
    };
    expect(await run(["p", ...FITTING, "x"], io)).toBe(0);
    expect([placesStarted(fake), fake.commands.length, fake.err, events(fake)]).toStrictEqual([[`${fake.lock}.heavy.2`], 1, [], ["second-heavy", "second-heavy", "started", "ended"]]);
  });

  it("refuses a heavy slots' file the variable names where the settings give it no most age, before it queues", async () => {
    const fake = machine(INERT_HOOKS, { file: noAgeSettings(), prefix: "KILN_", script: "kiln-gate.sh" });
    fake.env["KILN_HEAVY_SLOTS_FILE"] = join(dirname(fake.lock), "heavyslots");
    expect(await runs(fake, ["x"])).toBe(2);
    expect([fake.err, fake.commands, existsSync(join(fake.state, "queue"))]).toStrictEqual([["error: kiln-gate: KILN_HEAVY_SLOTS_FILE is read only beside heavy_slots_max_age in the settings, so that a file its writer stopped writing goes stale (see: kiln-gate.sh --help)"], [], false]);
  });

  it("writes the declaration of each place it holds for its owner alone, the lock's and the second heavy place's", async () => {
    const modes = (fake: Machine, place: string): RunIo => ({
      ...fake.io,
      start: (command, rest, env, tool) => {
        fake.err.push(`mode ${(statSync(join(place, "declared")).mode & 0o777).toString(8)}`);
        const started = fake.io.start(command, rest, env, tool);
        fake.end(0);
        return started;
      },
    });
    const alone = machine();
    expect(await run(["p", ...FITTING, "x"], modes(alone, alone.lock))).toBe(0);
    const second = slotted();
    heldBy(second, second.lock, 7, DECLARED_FIRST);
    slotsSay(second, "2\n");
    expect(await run(["p", ...FITTING, "x"], modes(second, `${second.lock}.heavy.2`))).toBe(0);
    expect([alone.err, placesStarted(second), second.err]).toStrictEqual([["mode 600"], [`${second.lock}.heavy.2`], ["mode 600"]]);
  });

  it("logs the second heavy place's verdict at admission once while it stays the same, polls apart", async () => {
    const fake = slotted();
    heldBy(fake, fake.lock, 7, DECLARED_FIRST);
    slotsSay(fake, "2\n");
    // Two polls refused for the same cause, then the lock freed.
    fake.steps.push(
      () => undefined,
      () => {
        rmSync(fake.lock, { recursive: true, force: true });
      },
    );
    expect(await runs(fake, ["--cores", "8", "--memory", "1024", "x"])).toBe(0);
    const why = "9 cores declared, more than the 8 free beside 2 light slots";
    expect([fake.sleeps.length, placesStarted(fake), secondHeavy(fake)]).toStrictEqual([2, [fake.lock], [["admission", 50, why]]]);
  });

  it("logs the second heavy place's verdict at its start each time, the same verdict included", async () => {
    const fake = slotted();
    heldBy(fake, fake.lock, 7, DECLARED_FIRST);
    // Its start time beside its pid, so that the run reads the holder by identifying it as it reaps the lock.
    writeFileSync(join(fake.lock, "holder"), JSON.stringify({ pid: 7, started: "s7" }));
    slotsSay(fake, "2\n");
    let reaps = 0;
    // The free memory falls between the poll's reading and the start's at the first two polls, then stays.
    fake.onIdentify.set(7, () => {
      reaps += 1;
      fake.readings.free = reaps <= 2 ? "31" : "50";
    });
    fake.steps.push(
      () => {
        fake.readings.free = "50";
      },
      () => {
        fake.readings.free = "50";
        rmSync(fake.lock, { recursive: true, force: true });
      },
    );
    expect(await runs(fake, [...FITTING, "x"])).toBe(0);
    const why = "1024 MiB declared, more than the 163 MiB free above the memory floor";
    expect([placesStarted(fake), secondHeavy(fake).slice(0, 3), existsSync(`${fake.lock}.heavy.2`)]).toStrictEqual([[fake.lock], [["admission", 50, "fits"], ["start", 31, why], ["start", 31, why]], false]);
  });

  it("says a stale heavy slots' file once while its age grows a digit longer, the age no new cause", async () => {
    const fake = slotted();
    heldBy(fake, fake.lock, 7, DECLARED_FIRST);
    // 999 s old at the first poll, 1000 s or more after its sleep.
    slotsSay(fake, "2\n", 999_000);
    fake.steps.push(
      () => undefined,
      () => {
        rmSync(fake.lock, { recursive: true, force: true });
      },
    );
    expect(await runs(fake, [...FITTING, "x"])).toBe(0);
    const file = join(dirname(fake.lock), "heavyslots");
    expect([fake.sleeps.every((ms) => ms >= 1000), fake.sleeps.length, placesStarted(fake), fake.err.filter((line) => line.includes("heavy slot"))]).toStrictEqual([
      true,
      2,
      [fake.lock],
      [`kiln-gate: ${file} is 999 s old, not younger than 180 s: read as one heavy slot`],
    ]);
  });

  it("never gives the second heavy place to a measure: it waits for the lock, whatever the file says and both declare", async () => {
    const fake = slotted();
    heldBy(fake, fake.lock, 7, DECLARED_FIRST);
    slotsSay(fake, "2\n");
    fake.steps.push(() => {
      rmSync(fake.lock, { recursive: true, force: true });
    });
    expect(await runs(fake, ["--measure", ...FITTING, "x"])).toBe(0);
    expect([placesStarted(fake), waits(fake), secondHeavy(fake), existsSync(`${fake.lock}.heavy.2`)]).toStrictEqual([[fake.lock], [["held", "the places it may take are held"]], [], false]);
  });

  it("refuses a call inside the second heavy place it holds", async () => {
    const fake = slotted();
    heldBy(fake, `${fake.lock}.heavy.2`, 42);
    fake.env["KILN_HELD"] = `${fake.lock} 42`;
    expect(await runs(fake, ["x"])).toBe(2);
    expect([fake.err, fake.commands]).toStrictEqual([["error: kiln-gate: already inside a held lock (pid 42); run the command itself (see: x)"], []]);
  });
});

describe("run, a declaration of cores and memory", () => {
  /** The declaration the ticket of a run of `fake` given `args` holds while it waits for the lock. */
  async function declaredWhileWaiting(fake: Machine, args: readonly string[]): Promise<unknown> {
    heldBy(fake, fake.lock, 7);
    let declared: unknown;
    fake.steps.push(() => {
      const [file] = readdirSync(join(fake.state, "queue"));
      const ticket: unknown = JSON.parse(readFileSync(join(fake.state, "queue", String(file)), "utf8"));
      declared ??= typeof ticket === "object" && ticket !== null && "declared" in ticket ? ticket.declared : ticket;
      rmSync(fake.lock, { recursive: true, force: true });
    });
    expect(await runs(fake, args)).toBe(0);
    return declared;
  }

  it("writes the flags' declaration into the ticket, the variables' where no flag is given, and today's one core and no memory where neither is", async () => {
    expect(await declaredWhileWaiting(machine(), ["--cores", "4", "--memory", "2048", "x"])).toStrictEqual({ cores: 4, memoryMiB: 2048, minutes: 0 });
    expect(await declaredWhileWaiting(machine(), ["x"])).toStrictEqual({ cores: 1, memoryMiB: 0, minutes: 0 });
    const both = machine();
    both.env["KILN_CORES"] = "6";
    both.env["KILN_MEMORY"] = "512";
    expect(await declaredWhileWaiting(both, ["--cores", "3", "x"])).toStrictEqual({ cores: 3, memoryMiB: 512, minutes: 0 });
    const variables = machine();
    variables.env["KILN_CORES"] = "6";
    variables.env["KILN_MEMORY"] = "512";
    expect(await declaredWhileWaiting(variables, ["x"])).toStrictEqual({ cores: 6, memoryMiB: 512, minutes: 0 });
  });

  it("writes what it declared, and only that, into each place it holds, the GPU slot's too, so that it is read once the ticket is gone", async () => {
    for (const [args, places] of [[["--cores", "4", "--memory", "2048", "x"], [""]], [["--light", "--gpu", "x"], [".light.1", ".gpu"]]] as const) {
      const fake = machine();
      let seen: string[] = [];
      const io: RunIo = {
        ...fake.io,
        start: (command, rest, env, tool) => {
          seen = places.map((suffix) => readFileSync(join(`${fake.lock}${suffix}`, "declared"), "utf8"));
          const started = fake.io.start(command, rest, env, tool);
          fake.end(0);
          return started;
        },
      };
      expect(await run(["p", ...args], io)).toBe(0);
      // Only what was declared: memory not declared is unknown, never zero, so that a reader can refuse beside it.
      const declared = args[0] === "--cores" ? '{"cores":4,"memoryMiB":2048}\n' : "{}\n";
      expect([args, seen]).toStrictEqual([args, places.map(() => declared)]);
    }
  });

  it("refuses a variable's declaration that is no number before it queues, the command not run", async () => {
    const fake = machine();
    fake.env["KILN_CORES"] = "0";
    expect(await runs(fake, ["x"])).toBe(2);
    expect([fake.err, fake.commands, existsSync(join(fake.state, "queue"))]).toStrictEqual([["error: kiln-gate: KILN_CORES must be a whole number of cores from 1 to 256, without a leading zero (given: '0') (see: kiln-gate.sh --help)"], [], false]);
  });
});
