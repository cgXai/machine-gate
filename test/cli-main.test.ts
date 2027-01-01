import type { SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { alive, ioOf, KEEPER, main, manifestVersion, SIGNALS, type Policy, type Process } from "../src/cli/main.ts";
import { keptOf } from "../src/lock/keeper.ts";
import { INERT_HOOKS } from "../src/lock/run.ts";
import { wakeOf } from "../src/lock/sleep.ts";
import { dirs, KILN_SETTINGS, machine, SELF, type Machine } from "./machine.ts";

/** A child the fake spawn gives: a real `EventEmitter`, so that its events behave as Node's. */
class FakeChild extends EventEmitter {
  /** Its pid. */
  readonly pid: number | undefined;
  /** Whether it was let go (`unref`). */
  unrefd = false;
  /** The signals sent to it, in their order. */
  readonly signals: NodeJS.Signals[] = [];

  /** A child of pid `pid`. */
  constructor(pid: number | undefined) {
    super();
    this.pid = pid;
  }

  /** Lets it go. */
  unref(): this {
    this.unrefd = true;
    return this;
  }

  /** Sends it `signal`: kept, as a real child is told it. */
  kill(signal: NodeJS.Signals): boolean {
    this.signals.push(signal);
    return true;
  }
}

/** A stream that keeps what is written to it: a real `EventEmitter`, so that its `error` events behave as Node's. */
class FakeOutput extends EventEmitter {
  /** What was written, call by call. */
  readonly written: string[] = [];

  /** Keeps `text`. */
  readonly write = (text: string): boolean => {
    this.written.push(text);
    return true;
  };
}

/** What a fake process did: its spawns, its signal handlers, its streams. */
interface Seen {
  /** Each spawn, with the child it gave. */
  readonly spawns: { readonly command: string; readonly args: readonly string[]; readonly options: SpawnOptions; readonly child: FakeChild }[];
  /** The handlers registered for each signal. */
  readonly handlers: Map<string, () => void>;
  /** Standard output. */
  readonly stdout: FakeOutput;
  /** Standard error. */
  readonly stderr: FakeOutput;
  /** How many timers were cancelled. */
  cancelled: number;
}

/** The policy of these tests: no hook, the settings the machine's environment names, no race pause. */
const POLICY: Policy = { hooks: INERT_HOOKS, settingsFile: undefined, wire: (env) => ({ env, racePauseMs: 0 }) };

/** A process on the fake `fake`, run as `args` after its script, with the parts `over` replaces; and what it did. */
function processOf(fake: Machine, args: readonly string[], over: Partial<Process> = {}): { readonly proc: Process; readonly seen: Seen } {
  const seen: Seen = { spawns: [], handlers: new Map(), stdout: new FakeOutput(), stderr: new FakeOutput(), cancelled: 0 };
  const proc: Process = {
    argv: [fake.script, ...args],
    env: fake.env,
    pid: fake.io.pid,
    uid: fake.io.uid,
    // The user database's entry: the fake's home, or none where a test sets none.
    userInfo: () => {
      if (fake.home === undefined) {
        throw new Error("ENOENT: no such file or directory, uv_os_get_passwd");
      }
      return { homedir: fake.home };
    },
    platform: fake.io.platform,
    version: fake.io.version,
    // No Node of the machine's: the keeper is only started here, never run.
    execPath: "/opt/test/node",
    host: fake.io.host,
    cwd: fake.io.cwd,
    now: fake.io.now,
    after: (ms, done) => {
      void fake.io.sleep(ms, wakeOf(new Promise<undefined>(() => undefined))).then(done);
      return () => {
        seen.cancelled += 1;
      };
    },
    probe: (pid) => {
      if (!fake.io.alive(pid)) {
        throw Object.assign(new Error(`kill ESRCH ${String(pid)}`), { code: "ESRCH" });
      }
    },
    spawn: (command, given, options) => {
      const child = new FakeChild(4242);
      seen.spawns.push({ command, args: given, options, child });
      return child;
    },
    identify: (pid, timeoutMs) => fake.io.identify(pid, timeoutMs),
    query: fake.io.query,
    on: (signal, handler) => {
      seen.handlers.set(signal, handler);
    },
    signalNumber: (signal) => constants.signals[signal],
    token: fake.io.token,
    stdout: seen.stdout,
    stderr: seen.stderr,
    ...over,
  };
  return { proc, seen };
}

/** Waits until `seen` holds a spawn, the run's own work between; at most 50 turns of the event loop. */
async function spawned(seen: Seen): Promise<void> {
  for (let turn = 0; turn < 50 && seen.spawns.length === 0; turn += 1) {
    await new Promise<void>((done) => {
      setImmediate(done);
    });
  }
}

describe("the entry's main", () => {
  it("runs the command and gives its code, a signal's as 128 plus its number, the child started inheriting the streams", async () => {
    for (const [end, code] of [[(child: FakeChild) => child.emit("exit", 3, null), 3], [(child: FakeChild) => child.emit("exit", null, "SIGTERM"), 143], [(child: FakeChild) => child.emit("exit", null, null), 1]] as const) {
      const fake = machine();
      const { proc, seen } = processOf(fake, ["--heavy", "make", "it"]);
      const ran = main(proc, POLICY);
      await spawned(seen);
      const [first] = seen.spawns;
      if (first !== undefined) {
        end(first.child);
      }
      expect([await ran, seen.spawns.map(({ command, args, options }) => [command, args, options.stdio]), seen.stderr.written]).toStrictEqual([code, [["make", ["it"], "inherit"]], []]);
    }
  });

  it("refuses a command the spawn refuses at once as a shell does, 127 for one not found and 126 otherwise, the command not run", async () => {
    for (const [cause, code] of [["ENOENT", 127], ["ENOTDIR", 126], ["EACCES", 126]] as const) {
      const fake = machine();
      const { proc, seen } = processOf(fake, ["--heavy", "make"], {
        spawn: () => {
          throw Object.assign(new Error(`spawn make ${cause}`), { code: cause });
        },
      });
      expect([await main(proc, POLICY), seen.stderr.written]).toStrictEqual([code, [`error: kiln-gate: cannot start make: spawn make ${cause}\n`]]);
    }
  });

  it("refuses a command whose spawn reports it cannot start, and one that throws what is no error, never as one that ran", async () => {
    const fake = machine();
    const { proc, seen } = processOf(fake, ["--heavy", "make"]);
    const ran = main(proc, POLICY);
    await spawned(seen);
    seen.spawns[0]?.child.emit("error", Object.assign(new Error("spawn make ENOENT"), { code: "ENOENT" }));
    expect([await ran, seen.stderr.written]).toStrictEqual([127, ["error: kiln-gate: cannot start make: spawn make ENOENT\n"]]);
    const odd = machine();
    const thrown = processOf(odd, ["--heavy", "make"], {
      spawn: () => {
        // A value no spawn throws, so that the entry's reading of it is total: thrown as what a catch receives.
        const value: unknown = Object.freeze({ toString: () => "odd\u001b" });
        throw value;
      },
    });
    expect([await main(thrown.proc, POLICY), thrown.seen.stderr.written]).toStrictEqual([126, ["error: kiln-gate: cannot start make: odd\\u001b\n"]]);
  });

  it("says a launcher's variable refused in its one line, exit 2, nothing run", async () => {
    const { proc, seen } = processOf(machine(), ["--heavy", "make"]);
    expect([await main(proc, { ...POLICY, wire: () => ({ error: "error: kiln-gate: KILN_X is wrong" }) }), seen.stderr.written, seen.spawns]).toStrictEqual([2, ["error: kiln-gate: KILN_X is wrong\n"], []]);
  });

  it("refuses a race pause the places leave no room for, past PAUSE_ROOM_MS or no number of ms, in one line, exit 2, nothing run", async () => {
    const paused = async (racePauseMs: number): Promise<readonly unknown[]> => {
      const { proc, seen } = processOf(machine(), ["--heavy", "make"]);
      return [await main(proc, { ...POLICY, wire: (env) => ({ env, racePauseMs }) }), seen.stderr.written, seen.spawns];
    };
    const refused = (shown: string): readonly unknown[] => [2, [`error: kiln-gate: the race pause ${shown} ms is not a number of ms from 0 to 10000, the room the places leave it; the command was not run\n`], []];
    expect(await Promise.all([10_001, -1, Number.NaN, Number.POSITIVE_INFINITY].map(paused))).toStrictEqual([refused("10001"), refused("-1"), refused("NaN"), refused("Infinity")]);
  });

  it("runs under a race pause at the room the places leave it, and under none", async () => {
    const ran = await Promise.all([10_000, 0].map(async (racePauseMs) => {
      const { proc, seen } = processOf(machine(), ["--heavy", "make"]);
      const running = main(proc, { ...POLICY, wire: (env) => ({ env, racePauseMs }) });
      await spawned(seen);
      seen.spawns[0]?.child.emit("exit", 0, null);
      return [await running, seen.spawns.length, seen.stderr.written];
    }));
    expect(ran).toStrictEqual([[0, 1, []], [0, 1, []]]);
  });

  it("ends a failure before the command starts with one line under the settings' name, exit 2, and the default name when they cannot be read", async () => {
    const fake = machine();
    const unread = processOf(fake, ["--heavy", "make"], { identify: () => ({ kind: "unread", why: "ps\nfailed" }) });
    // A /bin/ps that cannot read the run's start time is a refusal of its own, its cause escaped, not the lock's failure.
    expect([await main(unread.proc, POLICY), unread.seen.stderr.written]).toStrictEqual([
      2,
      [`error: kiln-gate: /bin/ps cannot read this run's start time (pid ${String(fake.io.pid)}): ps\\u000afailed; a run needs /bin/ps, to tell its own place from one a reused pid holds; the command was not run\n`],
    ]);
    const throwing: Policy = {
      ...POLICY,
      wire: () => {
        throw new Error("wired wrong");
      },
    };
    const named = processOf(machine(), ["--heavy", "make"]);
    const nameless = processOf(machine(), ["--heavy", "make"], { env: { MACHINE_GATE_SETTINGS: "/no/such/settings" } });
    expect([await main(named.proc, throwing), named.seen.stderr.written, await main(nameless.proc, throwing), nameless.seen.stderr.written]).toStrictEqual([
      2,
      ["error: kiln-gate: the lock program failed: wired wrong; the command was not run\n"],
      2,
      ["error: machine-gate: the lock program failed: wired wrong; the command was not run\n"],
    ]);
    // An environment that throws on every read: the settings cannot be read either, so the default name.
    const unreadable = processOf(machine(), ["--heavy", "make"], {
      env: new Proxy<Record<string, string>>({}, {
        get: () => {
          throw new Error("env read");
        },
      }),
    });
    expect([await main(unreadable.proc, throwing), unreadable.seen.stderr.written]).toStrictEqual([2, ["error: machine-gate: the lock program failed: wired wrong; the command was not run\n"]]);
  });

  it("ends a failure after the command started with one line, exit 1", async () => {
    const fake = machine();
    let broken = false;
    const { proc, seen } = processOf(fake, ["--heavy", "make"], {
      now: () => {
        if (broken) {
          throw new Error("clock gone");
        }
        return fake.io.now();
      },
    });
    const ran = main(proc, POLICY);
    await spawned(seen);
    broken = true;
    seen.spawns[0]?.child.emit("exit", 0, null);
    expect([await ran, seen.stderr.written.at(-1)]).toStrictEqual([1, "error: kiln-gate: the lock program failed while its command ran: clock gone\n"]);
  });

  it("ends a wait at each signal it answers with 128 plus its number, the command not run", async () => {
    for (const signal of SIGNALS) {
      const fake = machine();
      fake.readings.free = "10";
      const { proc, seen } = processOf(fake, ["--heavy", "make"]);
      fake.steps.push(() => {
        seen.handlers.get(signal)?.();
      });
      expect([await main(proc, POLICY), [...seen.handlers.keys()], seen.stderr.written.at(-1), seen.spawns, seen.cancelled]).toStrictEqual([
        128 + constants.signals[signal],
        [...SIGNALS],
        "kiln-gate: ended by a signal while it waited; the command was not run\n",
        [],
        1,
      ]);
    }
  });

  it("ignores a closed standard output, so that --help | head exits 0, and says any other failure of it in one line", async () => {
    const { proc, seen } = processOf(machine(), ["--help"]);
    expect(await main(proc, POLICY)).toBe(0);
    seen.stdout.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    expect([seen.stdout.written.length, seen.stderr.written]).toStrictEqual([1, []]);
    seen.stdout.emit("error", Object.assign(new Error("write EIO"), { code: "EIO" }));
    expect(seen.stderr.written).toStrictEqual(["error: kiln-gate: the lock program failed: write EIO; the command was not run\n"]);
  });

  it("leaves a reservation's keeper detached under this process's Node, given the settings' read_timeout, and says in one line one that cannot be left, the reservation kept", async () => {
    // The invented project's settings with a read_timeout of 15 s, not the default 10, its disturbers by their full path.
    const dir = mkdtempSync(join(tmpdir(), "lock-keeper-"));
    dirs.push(dir);
    const kiln = readFileSync(KILN_SETTINGS, "utf8");
    const slow = kiln.replace("read_timeout = 10\n", "read_timeout = 15\n").replace("disturbers_file = kiln.disturbers\n", `disturbers_file = ${join(dirname(KILN_SETTINGS), "kiln.disturbers")}\n`);
    expect([kiln.includes("read_timeout = 10\n"), slow.includes("read_timeout = 15\n"), slow.includes("= kiln.disturbers")]).toStrictEqual([true, true, false]);
    writeFileSync(join(dir, "slow.settings"), slow);
    const fake = machine(undefined, { file: join(dir, "slow.settings"), prefix: "KILN_", script: "kiln-gate.sh" });
    const { proc, seen } = processOf(fake, ["--reserve", String(SELF), "--for", "1h"]);
    expect(await main(proc, POLICY)).toBe(0);
    const [keeper] = seen.spawns;
    const entry = `${fake.lock}.measure/${String(SELF)}`;
    expect([keeper?.command, keeper?.args[0], keptOf(keeper?.args.slice(1) ?? []), keeper?.options, keeper?.child.unrefd]).toStrictEqual([
      "/opt/test/node",
      KEEPER,
      { entry, line: readFileSync(entry, "utf8").slice(0, -1), child: { pid: SELF, started: fake.started.get(SELF) }, until: Math.floor(fake.io.now() / 1000) + 3600, pollMs: 5000, readTimeoutMs: 15_000 },
      { detached: true, stdio: "ignore", env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } },
      true,
    ]);
    keeper?.child.emit("error", new Error("spawn /opt/test/node EAGAIN"));
    expect(seen.stderr.written.at(-1)).toBe("kiln-gate: the reservation's keeper could not be left (spawn /opt/test/node EAGAIN): the reservation stays until a later run finds its process gone\n");
  });
});

describe("the run's world on the process", () => {
  it("reads no process for no pid, never asking the system, and pauses on the process's own timer for the span asked", async () => {
    const asked: (number | undefined)[] = [];
    const timers: number[] = [];
    const { proc } = processOf(machine(), ["--heavy", "make"], {
      identify: (pid) => {
        asked.push(pid);
        return { kind: "none" };
      },
      after: (ms, done) => {
        timers.push(ms);
        done();
        return () => undefined;
      },
    });
    const io = ioOf(proc, {}, 25, () => undefined, () => "kiln-gate");
    expect([io.identify(undefined, 2500), asked]).toStrictEqual([{ kind: "none" }, []]);
    await io.pause(37);
    expect(timers).toStrictEqual([37]);
  });

  it("passes TERM and HUP on to the command while it runs, never INT, which a terminal already sends the whole job, and nothing once it ended", () => {
    const { proc, seen } = processOf(machine(), ["--heavy", "make"]);
    const io = ioOf(proc, {}, 25, () => undefined, () => "kiln-gate");
    const codes: number[] = [];
    io.onSignal((code) => codes.push(code));
    const send = (signal: NodeJS.Signals): void => {
      seen.handlers.get(signal)?.();
    };
    send("SIGTERM");
    void io.start("make", [], {}, "kiln-gate");
    const child = seen.spawns[0]?.child;
    send("SIGTERM");
    send("SIGINT");
    send("SIGHUP");
    const during = [...(child?.signals ?? [])];
    child?.emit("exit", null, "SIGTERM");
    send("SIGTERM");
    send("SIGHUP");
    expect([during, child?.signals, codes]).toStrictEqual([["SIGTERM", "SIGHUP"], ["SIGTERM", "SIGHUP"], [143, 143, 130, 129, 143, 129]]);
  });

  it("asks whether a pid lives through the process's own probe", () => {
    const probed: number[] = [];
    const { proc } = processOf(machine(), ["--heavy", "make"], {
      probe: (pid) => {
        probed.push(pid);
        if (pid === 9) {
          throw Object.assign(new Error("kill ESRCH 9"), { code: "ESRCH" });
        }
      },
    });
    const io = ioOf(proc, {}, 25, () => undefined, () => "kiln-gate");
    expect([io.alive(8), io.alive(9), probed]).toStrictEqual([true, false, [8, 9]]);
  });
});

describe("whether a process lives", () => {
  it("lives when the probe passes or is refused for another user's, never for a pid that is no pid", () => {
    const refusing = (code: string) => (): void => {
      throw Object.assign(new Error(code), { code });
    };
    expect([
      alive(7, () => undefined),
      alive(7, refusing("EPERM")),
      alive(7, refusing("ESRCH")),
      alive(7, () => {
        throw new Error("no code");
      }),
      ...[0, -1, 1.5, Number.NaN, 2 ** 53].map((pid) => alive(pid, () => undefined)),
    ]).toStrictEqual([true, true, false, false, false, false, false, false, false]);
  });
});

describe("manifestVersion", () => {
  it("reads the version string of a manifest, and refuses one without, naming what it found, escaped", () => {
    expect(manifestVersion('{"name": "x", "version": "1.2.3-rc.4"}')).toBe("1.2.3-rc.4");
    const refusals = ['{"name": "x"}', '{"version": 3}', "null", '["version"]', '{"version": ["\\u001b[2J"]}'].map((text) => {
      try {
        return manifestVersion(text);
      } catch (error: unknown) {
        return error;
      }
    });
    expect(refusals).toStrictEqual([
      new Error("the package's manifest holds no version string (found: undefined)"),
      new Error("the package's manifest holds no version string (found: 3)"),
      new Error("the package's manifest holds no version string (found: undefined)"),
      new Error("the package's manifest holds no version string (found: undefined)"),
      new Error("the package's manifest holds no version string (found: \\u001b[2J)"),
    ]);
  });
});
