/**
 * The real chain, run as a user runs it: this tree's launcher, by `sh`, running its TypeScript entry under the Node that
 * runs the tests, with no fake between. It holds what no test of `main` can see: the entry's wiring, the argument
 * convention (the launcher passes its own path first, which every hint names) and the streams of a real process.
 */

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, type FSWatcher, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { MUTEX_MS } from "../src/lock/run.ts";

/** The launcher of this tree. */
const LAUNCHER = join(dirname(fileURLToPath(import.meta.url)), "..", "machine-gate");

/** This tree's root, which holds the launcher, the build's configuration and the TypeScript compiler. */
const ROOT = dirname(LAUNCHER);

/** Builds this tree as the package ships it into `out`: the compiler's status and streams. */
function build(out: string): readonly [number | null, string, string] {
  const built = spawnSync(process.execPath, [join(ROOT, "node_modules", "typescript", "bin", "tsc"), "-p", join(ROOT, "tsconfig.build.json"), "--outDir", out], { encoding: "utf8" });
  return [built.status, built.stdout, built.stderr];
}

/** The usage's first line, for the entry `entry`. */
const usageLine = (entry: string): string => `usage: ${entry} [--light | --heavy | --measure] [--gpu] [--] <command> [<argument>...]`;

/** The directories the tests made, removed after each. */
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A fresh home, so that no user's settings are read, its links resolved. */
function home(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "entry-")));
  made.push(dir);
  return dir;
}

/** The environment of a run: the Node that runs the tests first on the path, and the home `at`. */
function envAt(at: string): Record<string, string> {
  return { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: at };
}

/** Every usage refusal the launcher gives, each by its arguments and the variables beside them. */
const REFUSALS: readonly (readonly [readonly string[], Readonly<Record<string, string>>])[] = [
  [["--bogus", "true"], {}],
  [["true"], { MACHINE_GATE_CLASS: "quick" }],
  [["--light", "--heavy", "true"], {}],
  [["--gpu", "--gpu", "true"], {}],
  [["--light", "--reserve", "7", "--for", "1h"], {}],
  [["--reserve", "x", "--for", "1h"], {}],
  [["--reserve", "7", "--for", "5h"], {}],
  [["true"], { MACHINE_GATE_POLL: "0" }],
  [["-h", "true"], {}],
  [["--version", "true"], {}],
];

/**
 * The time a test that builds the package and runs the result may take, in ms: a run of the TypeScript compiler, then
 * one or two starts of the built entry. Measured on 2026-12-26 at 745 ms at most locally (one worker, Node 22.23.4) and
 * 3234 ms at most on CI's macOS runner under Node 22.18.0 (46 test files on parallel workers); 10000 ms holds 3.1 times
 * the slowest.
 */
const BUILD_MS = 10_000;

/**
 * The time a keeper may take to see its reserved process end and remove the entry, in ms: a start of the built entry
 * (`START_MS`), the keeper's own start, and its polls of 0.1 s (the test's settings) with a `ps` each. Not measured
 * yet; 5000 ms holds the start bound and about forty polls.
 */
const KEEPER_MS = 5000;

/**
 * The time one start of the real launcher may take, in ms, under a loaded runner: a start is a shell, Node and the
 * entry's modules. Measured on 2026-12-26 at 115 ms a start locally (one worker, Node 22.23.4) and at 368 ms on CI's
 * macOS runner under Node 22.18.0 (46 test files on parallel workers), 214 ms under 26.15.1; 1250 ms holds 3.4 times
 * the slowest of those.
 */
const START_MS = 1250;

describe("the real entry", () => {
  it("prints its usage for --help, exit 0, nothing on stderr, the launcher's own path in its first line", () => {
    const at = home();
    const ran = spawnSync("/bin/sh", [LAUNCHER, "--help"], { env: envAt(at), encoding: "utf8" });
    expect([ran.status, ran.stdout.split("\n")[0], ran.stderr, readdirSync(at)]).toStrictEqual([0, `usage: ${LAUNCHER} [--light | --heavy | --measure] [--gpu] [--] <command> [<argument>...]`, "", []]);
  });

  it("prints for -h the usage --help prints, and for --version the version package.json holds, exit 0, nothing on stderr", () => {
    const at = home();
    const help = spawnSync("/bin/sh", [LAUNCHER, "--help"], { env: envAt(at), encoding: "utf8" });
    const short = spawnSync("/bin/sh", [LAUNCHER, "-h"], { env: envAt(at), encoding: "utf8" });
    const version = spawnSync("/bin/sh", [LAUNCHER, "--version"], { env: envAt(at), encoding: "utf8" });
    const manifest: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const held = typeof manifest === "object" && manifest !== null && "version" in manifest ? manifest.version : undefined;
    expect([short.status, short.stdout, short.stderr, version.status, version.stdout, version.stderr, readdirSync(at)]).toStrictEqual([0, help.stdout, "", 0, `${String(held)}\n`, "", []]);
    expect(typeof held).toBe("string");
  });

  it("refuses an unknown option in one line naming its usage, exit 2, nothing run and nothing made", () => {
    const at = home();
    const ran = spawnSync("/bin/sh", [LAUNCHER, "--bogus", "touch", join(at, "ran")], { env: envAt(at), encoding: "utf8" });
    expect([ran.status, ran.stdout, ran.stderr, readdirSync(at)]).toStrictEqual([2, "", `error: machine-gate: unknown option --bogus (see: ${LAUNCHER} --help)\n`, []]);
  });

  it("gives every usage refusal one line whose hint, run by a shell as written, prints the usage", () => {
    const followed = REFUSALS.map(([args, extra]) => {
      const at = home();
      const ran = spawnSync("/bin/sh", [LAUNCHER, ...args], { env: { ...envAt(at), ...extra }, encoding: "utf8" });
      const hint = /\(see: (.+)\)\n$/u.exec(ran.stderr)?.[1] ?? "";
      // Run as a user runs it: by a shell, from another directory.
      const again = spawnSync("/bin/sh", ["-c", hint], { cwd: at, env: envAt(at), encoding: "utf8" });
      // The hint is found, else the line that holds none is shown whole: a shell given no hint runs nothing and
      // exits 0, which alone would read as a hint followed.
      return [args.join(" "), ran.status, ran.stderr.split("\n").length, hint === "" ? ran.stderr : hint, again.status, again.stdout.split("\n")[0]];
    });
    const usage = `usage: ${LAUNCHER} [--light | --heavy | --measure] [--gpu] [--] <command> [<argument>...]`;
    expect(followed).toStrictEqual(REFUSALS.map(([args]) => [args.join(" "), 2, 2, `${LAUNCHER} --help`, 0, usage]));
    // Each refusal starts the launcher twice: once refused, once as its hint says.
  }, REFUSALS.length * 2 * START_MS);

  it("runs a command through the real lock, bounds that admit at once, exit 0, its output passed on and nothing of the lock left", () => {
    const at = home();
    const settings = join(at, "settings");
    // Every place under the test's own directory, every bound open: the lock admits at once on any machine.
    writeFileSync(settings, `lock = ${join(at, "lock")}\nstate_dir = ${join(at, "state")}\nmemory_floor = 0\nload_ceiling = off\ndisk_floor = 0\npoll = 0.1\n`);
    const ran = spawnSync("/bin/sh", [LAUNCHER, "--light", "/bin/echo", "hi"], { env: { ...envAt(at), MACHINE_GATE_SETTINGS: settings }, encoding: "utf8" });
    expect([ran.status, ran.stdout, ran.stderr, readdirSync(at).filter((name) => name.startsWith("lock")), existsSync(join(at, "state"))]).toStrictEqual([0, "hi\n", "", [], true]);
    // The log is in the settings' state_dir, as the README says: the run's start and its end, exit 0.
    const events: unknown[] = readFileSync(join(at, "state", "log.jsonl"), "utf8").trim().split("\n").map((line): unknown => JSON.parse(line));
    expect(events).toMatchObject([{ event: "started", runClass: "light" }, { event: "ended", code: 0 }]);
  });

  it("builds its entry as the package ships it and runs the result: the built bin.js prints the usage", () => {
    const at = home();
    expect(build(join(at, "dist"))).toStrictEqual([0, "", ""]);
    const ran = spawnSync(process.execPath, [join(at, "dist", "cli", "bin.js"), "kiln", "--help"], { env: envAt(at), encoding: "utf8" });
    expect([ran.status, ran.stdout.split("\n")[0], ran.stderr]).toStrictEqual([0, usageLine("kiln"), ""]);
    // The version from the manifest beside dist/, as an installed package holds it: one the repository's has not.
    const manifest: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    writeFileSync(join(at, "package.json"), JSON.stringify(typeof manifest === "object" && manifest !== null ? { ...manifest, version: "7.6.5-built.2" } : {}));
    const version = spawnSync(process.execPath, [join(at, "dist", "cli", "bin.js"), "kiln", "--version"], { env: envAt(at), encoding: "utf8" });
    expect([version.status, version.stdout, version.stderr]).toStrictEqual([0, "7.6.5-built.2\n", ""]);
  }, BUILD_MS);

  it("passes a TERM sent to it alone on to its command, which ends by it: the command's 143, the place given back", async () => {
    const at = home();
    const settings = join(at, "settings");
    writeFileSync(settings, `lock = ${join(at, "lock")}\nstate_dir = ${join(at, "state")}\nmemory_floor = 0\nload_ceiling = off\ndisk_floor = 0\npoll = 0.1\n`);
    mkdirSync(join(at, "state"));
    const log = join(at, "state", "log.jsonl");
    const gate = spawn("/bin/sh", [LAUNCHER, "--light", "/bin/sleep", "30"], { env: { ...envAt(at), MACHINE_GATE_SETTINGS: settings }, stdio: "ignore" });
    const ended = new Promise<number | null>((done) => gate.once("exit", (code) => {
      done(code);
    }));
    let watcher: FSWatcher | undefined;
    try {
      // Its command's start, seen as the log changes: no timer, the test's own timeout bounds the wait.
      await new Promise<void>((done) => {
        watcher = watch(join(at, "state"), () => {
          if (existsSync(log) && readFileSync(log, "utf8").includes('"event":"started"')) {
            done();
          }
        });
      });
      gate.kill("SIGTERM");
      const events: unknown[] = [];
      expect(await ended).toBe(143);
      events.push(...readFileSync(log, "utf8").trim().split("\n").map((line): unknown => JSON.parse(line)));
      expect([events, readdirSync(at).filter((name) => name.startsWith("lock"))]).toMatchObject([[{ event: "started" }, { event: "ended", code: 143 }], []]);
    } finally {
      watcher?.close();
      gate.kill("SIGKILL");
      // Its command too, by the pid its start logged, so that a failing test or mutant leaves no sleep behind.
      const child = existsSync(log) ? /"child":(\d+)/u.exec(readFileSync(log, "utf8"))?.[1] : undefined;
      if (child !== undefined) {
        spawnSync("/bin/kill", ["-KILL", child]);
      }
    }
  }, 2 * START_MS);

  it("passes no INT sent to it alone on to its command, which runs to its end and gives its own code", async () => {
    const at = home();
    const settings = join(at, "settings");
    writeFileSync(settings, `lock = ${join(at, "lock")}\nstate_dir = ${join(at, "state")}\nmemory_floor = 0\nload_ceiling = off\ndisk_floor = 0\npoll = 0.1\n`);
    mkdirSync(join(at, "state"));
    const log = join(at, "state", "log.jsonl");
    const gate = spawn("/bin/sh", [LAUNCHER, "--light", "/bin/sh", "-c", "sleep 1; exit 7"], { env: { ...envAt(at), MACHINE_GATE_SETTINGS: settings }, stdio: "ignore" });
    const ended = new Promise<number | null>((done) => gate.once("exit", (code) => {
      done(code);
    }));
    let watcher: FSWatcher | undefined;
    try {
      await new Promise<void>((done) => {
        watcher = watch(join(at, "state"), () => {
          if (existsSync(log) && readFileSync(log, "utf8").includes('"event":"started"')) {
            done();
          }
        });
      });
      gate.kill("SIGINT");
      expect(await ended).toBe(7);
      const events: unknown[] = readFileSync(log, "utf8").trim().split("\n").map((line): unknown => JSON.parse(line));
      expect(events).toMatchObject([{ event: "started" }, { event: "ended", code: 7 }]);
    } finally {
      watcher?.close();
      gate.kill("SIGKILL");
    }
  }, 2 * START_MS + 1000);

  it("leaves from the built package a reservation's keeper, which removes the entry once the reserved process ends", async () => {
    const at = home();
    expect(build(join(at, "dist"))).toStrictEqual([0, "", ""]);
    const settings = join(at, "settings");
    writeFileSync(settings, `lock = ${join(at, "lock")}\nstate_dir = ${join(at, "state")}\nmemory_floor = 0\nload_ceiling = off\ndisk_floor = 0\npoll = 0.1\n`);
    const reserver = spawn("sleep", ["30"]);
    const reserverEnded = new Promise((done) => reserver.once("exit", done));
    let watcher: FSWatcher | undefined;
    try {
      const pid = String(reserver.pid ?? 0);
      const ran = spawnSync(process.execPath, [join(at, "dist", "cli", "bin.js"), "kiln", "--reserve", pid, "--for", "1h"], { env: { ...envAt(at), MACHINE_GATE_SETTINGS: settings }, encoding: "utf8" });
      const room = join(at, "lock.measure");
      const entry = join(room, pid);
      // Its one line names the pid; its two times are the clock's.
      expect([ran.status, ran.stdout, ran.stderr.startsWith(`machine-gate: reserved for pid ${pid} from `), ran.stderr.split("\n").length, existsSync(entry)]).toStrictEqual([0, "", true, 2, true]);
      // The entry's removal, seen as the room changes: no timer, the test's own timeout bounds the wait.
      const removed = new Promise<void>((done) => {
        watcher = watch(room, () => {
          if (!existsSync(entry)) {
            done();
          }
        });
      });
      reserver.kill("SIGKILL");
      await reserverEnded;
      await removed;
      expect(existsSync(entry)).toBe(false);
    } finally {
      // Ended whatever the test did: the keeper then ends with the reservation it keeps.
      watcher?.close();
      reserver.kill("SIGKILL");
    }
  }, BUILD_MS + KEEPER_MS);

  it("loads before its guard only the line's writer, which loads only the escaper, every other module inside the try", () => {
    const at = home();
    expect(build(join(at, "dist"))).toStrictEqual([0, "", ""]);
    const statics = (file: string): readonly string[] => [...readFileSync(file, "utf8").matchAll(/^import .* from "([^"]+)";$/gmu)].map((found) => found[1] ?? "");
    expect([statics(join(at, "dist", "cli", "bin.js")), statics(join(at, "dist", "cli", "fatal.js")), statics(join(at, "dist", "escaped.js"))]).toStrictEqual([
      ["node:child_process", "node:fs", "node:crypto", "node:os", "./fatal.js"],
      ["../escaped.js"],
      [],
    ]);
  }, BUILD_MS);

  it("fails closed when a module of the built entry is missing: one line, its path escaped, exit 2, the command not run, no stack trace", () => {
    const at = home();
    // A directory whose name drives a terminal: the cause, Node's own text, quotes the missing file's path.
    const dist = join(at, "d\u001b[2J");
    expect(build(dist)).toStrictEqual([0, "", ""]);
    const missing = join(dist, "lock", "run.js");
    rmSync(missing);
    mkdirSync(join(at, "work"));
    const ran = spawnSync(process.execPath, [join(dist, "cli", "bin.js"), "kiln", "--light", "touch", join(at, "work", "ran")], { env: envAt(at), encoding: "utf8" });
    // Node's text names the missing file; held by its start and its end, the rest Node's.
    const lines = ran.stderr.split("\n");
    const shown = missing.replace("\u001b", "\\u001b");
    expect([ran.status, ran.stdout, lines.length, lines[1], ran.stderr.includes("\u001b"), lines[0]?.startsWith(`error: machine-gate: the lock program cannot load: Cannot find module '${shown}'`), lines[0]?.endsWith("; the command was not run"), readdirSync(join(at, "work"))]).toStrictEqual([2, "", 2, "", false, true, true, []]);
  }, BUILD_MS);

  it("exits 0 with nothing on stderr when its reader closes standard output, as --help | head does", async () => {
    const at = home();
    const child = spawn("/bin/sh", [LAUNCHER, "--help"], { env: envAt(at), stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.destroy();
    let err = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      err += chunk;
    });
    const code = await new Promise<number | null>((done) => {
      child.once("close", done);
    });
    expect([code, err]).toStrictEqual([0, ""]);
  });
});

/** A run of the launcher under the settings file `settings`, its input a pipe its command may read: its process and its end. */
function gateRun(at: string, settings: string, args: readonly string[]): { readonly gate: ChildProcess; readonly ended: Promise<number | null> } {
  const gate = spawn("/bin/sh", [LAUNCHER, ...args], { env: { ...envAt(at), MACHINE_GATE_SETTINGS: settings }, stdio: ["pipe", "ignore", "ignore"] });
  const ended = new Promise<number | null>((done) => gate.once("exit", (code) => {
    done(code);
  }));
  return { gate, ended };
}

/**
 * Resolves once a line of the log `log` is one `holds` accepts: looked for at every change of its directory, and once
 * the watch is set; no timer, the test's own timeout bounds the wait. The watch goes to `watchers`, closed by the test.
 */
function untilLogged(log: string, holds: (line: string) => boolean, watchers: FSWatcher[]): Promise<void> {
  const found = (): boolean => existsSync(log) && readFileSync(log, "utf8").split("\n").some(holds);
  return new Promise<void>((done) => {
    watchers.push(
      watch(dirname(log), () => {
        if (found()) {
          done();
        }
      }),
    );
    if (found()) {
      done();
    }
  });
}

/** The ids of the log's `started` events, in order, each as the pid its ticket's id holds. */
function startsOf(log: string): number[] {
  return [...readFileSync(log, "utf8").matchAll(/"event":"started","id":"[^"]*-(\d+)-[^"]*"/gu)].map((found) => Number(found[1]));
}

/**
 * A run of the launcher as a job of its own, in a group of its own under a shell with job control (`set -m`), so that a
 * stop sent to its group is one Ctrl-Z sends a foreground job, and reaches it: a group whose parent is gone, as a test
 * run's may be, drops a job-control stop. Its pid, the launcher's Node, is read from the shell's first line.
 */
function jobRun(at: string, settings: string, args: readonly string[]): { readonly pid: Promise<number>; readonly ended: Promise<number | null>; readonly shell: ChildProcess } {
  const script = 'set -m; "$0" "$@" & p=$!; echo $p; while kill -0 $p 2>/dev/null; do wait $p; s=$?; kill -0 $p 2>/dev/null || exit $s; sleep 0.1; done';
  const shell = spawn("/bin/sh", ["-c", script, "/bin/sh", LAUNCHER, ...args], { env: { ...envAt(at), MACHINE_GATE_SETTINGS: settings }, stdio: ["ignore", "pipe", "ignore"] });
  const pid = new Promise<number>((done) => {
    shell.stdout.once("data", (chunk: Buffer) => {
      done(Number(chunk.toString("utf8").trim()));
    });
  });
  const ended = new Promise<number | null>((done) => shell.once("exit", (code) => {
    done(code);
  }));
  return { pid, ended, shell };
}

/**
 * Whether `ps` itself reads `pid` as stopped (its state starts with `T`), read apart from the code under test, until it
 * does, at most 2000 times: a stop lands within a few readings.
 */
function stoppedBy(pid: number): boolean {
  for (let tries = 1; tries <= 2000; tries += 1) {
    if (spawnSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim().startsWith("T")) {
      return true;
    }
  }
  return false;
}

describe("a stopped run", () => {
  /** A home whose settings poll every 0.1 s, bounds off: its settings file and its log. */
  function setUp(): { readonly at: string; readonly settings: string; readonly log: string } {
    const at = home();
    const settings = join(at, "settings");
    writeFileSync(settings, `lock = ${join(at, "lock")}\nstate_dir = ${join(at, "state")}\nmemory_floor = 0\nload_ceiling = off\ndisk_floor = 0\npoll = 0.1\n`);
    mkdirSync(join(at, "state"));
    return { at, settings, log: join(at, "state", "log.jsonl") };
  }

  /** Ends every run left, continued first so that a stopped one takes the kill. */
  function ended(runs: readonly Pick<ChildProcess, "kill">[], watchers: readonly FSWatcher[]): void {
    for (const watcher of watchers) {
      watcher.close();
    }
    for (const run of runs) {
      run.kill("SIGCONT");
      run.kill("SIGKILL");
    }
  }

  it.each([
    ["SIGSTOP", "itself"],
    ["SIGTSTP", "its job's group, as Ctrl-Z"],
  ] as const)("is passed over while it waits, stopped by %s sent to %s, a later run taking its turn, and takes it again once continued", async (signal, to) => {
    const { at, settings, log } = setUp();
    const runs: Pick<ChildProcess, "kill">[] = [];
    const watchers: FSWatcher[] = [];
    try {
      const holder = gateRun(at, settings, ["--heavy", "/bin/sh", "-c", "read line"]);
      runs.push(holder.gate);
      await untilLogged(log, (line) => line.includes('"event":"started"'), watchers);
      const job = jobRun(at, settings, ["--heavy", "/usr/bin/true"]);
      runs.push(job.shell);
      const pid = await job.pid;
      // Its gate is no child of this test's: ended by its pid if the test fails.
      runs.push({ kill: (sent: NodeJS.Signals) => spawnSync("/bin/kill", [`-${sent.slice(3)}`, String(pid)]).status === 0 });
      await untilLogged(log, (line) => line.includes('"event":"waiting"') && line.includes(`-${String(pid)}-`), watchers);
      process.kill(to === "itself" ? pid : -pid, signal);
      // The stop is in force before anything is read from it.
      expect(stoppedBy(pid)).toBe(true);
      const later = gateRun(at, settings, ["--heavy", "/usr/bin/true"]);
      runs.push(later.gate);
      await untilLogged(log, (line) => line.includes('"event":"waiting"') && line.includes(`-${String(later.gate.pid)}-`), watchers);
      holder.gate.stdin?.end("go\n");
      expect([await holder.ended, await later.ended]).toStrictEqual([0, 0]);
      // The stopped run has not started meanwhile; continued, it takes its turn.
      const before = startsOf(log);
      process.kill(to === "itself" ? pid : -pid, "SIGCONT");
      expect(await job.ended).toBe(0);
      expect([before, startsOf(log)]).toStrictEqual([
        [holder.gate.pid, later.gate.pid],
        [holder.gate.pid, later.gate.pid, pid],
      ]);
    } finally {
      ended(runs, watchers);
    }
  }, 6 * START_MS + MUTEX_MS);

  it("is passed over while it waits as a measure, a light run going, and never once it holds its place: a light run then waits for its end", async () => {
    const { at, settings, log } = setUp();
    const runs: Pick<ChildProcess, "kill">[] = [];
    const watchers: FSWatcher[] = [];
    try {
      // A light run holds a slot, so that the measure waits for it.
      const light = gateRun(at, settings, ["--light", "/bin/sh", "-c", "read line"]);
      runs.push(light.gate);
      await untilLogged(log, (line) => line.includes('"event":"started"'), watchers);
      const measure = gateRun(at, settings, ["--measure", "/bin/sh", "-c", "read line"]);
      runs.push(measure.gate);
      await untilLogged(log, (line) => line.includes('"event":"waiting"') && line.includes(`-${String(measure.gate.pid)}-`), watchers);
      measure.gate.kill("SIGSTOP");
      // Stopped while it waits: a new light run goes.
      const passing = gateRun(at, settings, ["--light", "/usr/bin/true"]);
      runs.push(passing.gate);
      expect(await passing.ended).toBe(0);
      // Continued, it takes its place once the light run ends, then is stopped while it holds it.
      measure.gate.kill("SIGCONT");
      light.gate.stdin?.end("go\n");
      expect(await light.ended).toBe(0);
      await untilLogged(log, (line) => line.includes('"event":"started"') && line.includes(`-${String(measure.gate.pid)}-`), watchers);
      measure.gate.kill("SIGSTOP");
      const held = gateRun(at, settings, ["--light", "/usr/bin/true"]);
      runs.push(held.gate);
      // The light run waits for the measure, stopped as it is: said as a measure waiting.
      await untilLogged(log, (line) => line.includes('"event":"waiting"') && line.includes(`-${String(held.gate.pid)}-`) && line.includes('"kind":"measure"'), watchers);
      measure.gate.kill("SIGCONT");
      measure.gate.stdin?.end("go\n");
      expect([await measure.ended, await held.ended]).toStrictEqual([0, 0]);
      expect(startsOf(log)).toStrictEqual([light.gate.pid, passing.gate.pid, measure.gate.pid, held.gate.pid]);
    } finally {
      ended(runs, watchers);
    }
  }, 8 * START_MS + MUTEX_MS);
});
