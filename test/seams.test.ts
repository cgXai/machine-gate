/**
 * The run's hooks, each given by a fake written from its type alone: what the run asks of a grant's hook, a keep
 * file's hook, a priorities' hook and a sweep, and what it does with each answer, without any policy of the lock's own.
 */

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUSY_MS, MUTEX_MS, RETRY_MS, type GrantHooks, type Hooks, type Priorities } from "../src/lock/run.ts";
import { foreign, logged, machine, queued, runs, START, type Machine } from "./machine.ts";

/** The usage a fake grant's hook names in its hints. */
const GRANT_HELP = ["kiln-grant", "--help"];

/** A grant's hook that refuses the ids `refused` maps to their reason and grants every other, recording each id asked. */
function grantsOf(refused: Readonly<Record<string, string>>, asked: string[]): GrantHooks {
  return {
    help: GRANT_HELP,
    claim: (id) => {
      asked.push(id);
      return refused[id];
    },
    drop: () => undefined,
  };
}

/** Runs `args` on a fresh machine given `hooks`, its class variable `variable`; the machine and the exit code. */
async function given(hooks: Hooks, args: readonly string[], variable?: string): Promise<{ readonly fake: Machine; readonly code: number }> {
  const fake = machine(hooks);
  const { env } = fake;
  env["KILN_CLASS"] = variable;
  return { fake, code: await runs(fake, args) };
}

describe("a run given a grant's hook", () => {
  it("refuses --first anywhere but right after --heavy, twice, or without an id, exit 2, asking the hook nothing and running nothing", async () => {
    const hint = `(see: ${GRANT_HELP.join(" ")})`;
    const cases: readonly (readonly [readonly string[], string | undefined, string])[] = [
      [["--light", "--first", "g1", "x"], undefined, `error: kiln-gate: --first goes right after --heavy, here after --light ${hint}`],
      [["--heavy", "--gpu", "--first", "g1", "x"], undefined, `error: kiln-gate: --first goes right after --heavy, here after --gpu ${hint}`],
      [["--first", "g1", "--heavy", "x"], undefined, `error: kiln-gate: --first goes right after --heavy, here before the class ${hint}`],
      [["--first", "g1", "x"], "heavy", `error: kiln-gate: --first goes right after --heavy, here with no class flag ${hint}`],
      [["--heavy", "--first", "a", "--first", "b", "x"], undefined, `error: kiln-gate: --first given twice; give it once ${hint}`],
      [["--heavy", "--first"], undefined, `error: kiln-gate: --first needs a grant's id ${hint}`],
      [["--heavy", "--first", "", "x"], undefined, `error: kiln-gate: --first needs a grant's id ${hint}`],
    ];
    for (const [args, variable, line] of cases) {
      const asked: string[] = [];
      const { fake, code } = await given({ sharedParents: [], grants: grantsOf({}, asked) }, args, variable);
      expect([args, code, fake.err, fake.commands, asked]).toStrictEqual([args, 2, [line], [], []]);
    }
  });

  it("runs the command once the hook grants the id, and refuses it with the hook's reason, exit 2, the command not run", async () => {
    const asked: string[] = [];
    const grants = grantsOf({ "g-no": "the grant g-no is spent" }, asked);
    const granted = await given({ sharedParents: [], grants }, ["--heavy", "--first", "g-yes", "x"]);
    const refused = await given({ sharedParents: [], grants }, ["--heavy", "--first", "g-no", "x"]);
    expect([granted.code, granted.fake.commands.map((started) => started.command), refused.code, refused.fake.err, refused.fake.commands, asked]).toStrictEqual([
      0,
      [["x"]],
      2,
      [`error: kiln-gate: the grant g-no is spent; the command was not run (see: ${GRANT_HELP.join(" ")})`],
      [],
      ["g-yes", "g-no"],
    ]);
  });

  it("refuses the turn when the store stays busy through BUSY_MS of retries of the claim, exit 2, the hook never asked and the command not run", async () => {
    const asked: string[] = [];
    const fake = machine({ sharedParents: [], grants: grantsOf({}, asked) });
    // Another holder keeps the mutex from the start, its time set again at each pause, within the mutex's span.
    const hold = (): void => {
      mkdirSync(join(fake.state, "mutex"), { recursive: true });
      writeFileSync(join(fake.state, "mutex", "expires"), `${String(fake.io.now() + MUTEX_MS / 2)} other`);
    };
    hold();
    fake.steps.push(hold, hold);
    expect([BUSY_MS, MUTEX_MS + MUTEX_MS / 10]).toStrictEqual([11_000, 11_000]);
    expect([await runs(fake, ["--heavy", "--first", "g1", "x"]), fake.commands, asked, fake.err.at(-1)]).toStrictEqual([
      2,
      [],
      [],
      `error: kiln-gate: the store stayed busy for 11 s, so the turn could not be claimed; the command was not run (see: ${GRANT_HELP.join(" ")})`,
    ]);
    expect(fake.pauses).toStrictEqual(Array.from({ length: BUSY_MS / RETRY_MS }, () => RETRY_MS));
  });

  it("ends at a signal that comes while the claim waits for a busy store, with its code, the command not run", async () => {
    const asked: string[] = [];
    const fake = machine({ sharedParents: [], grants: grantsOf({}, asked) });
    const hold = (): void => {
      mkdirSync(join(fake.state, "mutex"), { recursive: true });
      writeFileSync(join(fake.state, "mutex", "expires"), `${String(fake.io.now() + MUTEX_MS / 2)} other`);
    };
    hold();
    fake.steps.push(() => {
      hold();
      fake.signal?.(130);
    });
    expect([await runs(fake, ["--heavy", "--first", "g1", "x"]), fake.commands, asked, fake.pauses, fake.err.at(-1)]).toStrictEqual([
      130,
      [],
      [],
      [RETRY_MS],
      "kiln-gate: ended by a signal while it waited; the command was not run",
    ]);
  });

  it("gives the hook this run's host, pid, ticket, checkout and time, and queues the ticket with the grant's id", async () => {
    const claims: unknown[] = [];
    const drops: unknown[] = [];
    const firsts: unknown[] = [];
    const fake = machine({
      sharedParents: [],
      grants: {
        help: GRANT_HELP,
        claim: (_id, _snapshot, _edit, context) => {
          claims.push(context);
          return undefined;
        },
        drop: (snapshot, _edit, context) => {
          drops.push(context);
          firsts.push(...snapshot.queue.filter((ticket) => ticket.waiter.pid === 100).map((ticket) => ticket.first));
        },
      },
    });
    // Short of memory at the first poll, so that a second poll reads the ticket the first one queued.
    fake.readings.free = "5";
    fake.steps.push(() => {
      fake.readings.free = "50";
    });
    expect(await runs(fake, ["--heavy", "--first", "g1", "x"])).toBe(0);
    const at = { host: "host one", pid: 100, now: START };
    expect([claims, drops.slice(0, 1), firsts]).toStrictEqual([[{ host: "host one", pid: 100, ticket: "host_one-100-token1", checkout: fake.io.cwd, now: START }], [at], ["g1"]]);
  });

  it("asks the hook once the store's mutex is free, pausing while another holds it", async () => {
    const asked: string[] = [];
    const fake = machine({ sharedParents: [], grants: grantsOf({}, asked) });
    mkdirSync(join(fake.state, "mutex"), { recursive: true });
    writeFileSync(join(fake.state, "mutex", "expires"), `${String(START + MUTEX_MS)} other`);
    fake.steps.push(() => {
      rmSync(join(fake.state, "mutex"), { recursive: true });
    });
    expect(await runs(fake, ["--heavy", "--first", "g1", "x"])).toBe(0);
    expect([fake.pauses, asked]).toStrictEqual([[RETRY_MS], ["g1"]]);
  });
});

describe("a run given a keep file's hook", () => {
  it("hands --keep and the words after it to the hook, with the store's directory and the settings, and exits with its code", async () => {
    const calls: unknown[] = [];
    const fake = machine({
      sharedParents: [],
      keep: {
        form: () => ({ why: "--keep form", help: ["k"] }),
        run: async (args, script, _io, place) => {
          calls.push([args, script, place.stateDir, place.settings.name]);
          return Promise.resolve(7);
        },
      },
    });
    expect(await runs(fake, ["--keep", "add", "/k"])).toBe(7);
    expect([calls, fake.commands]).toStrictEqual([[[["--keep", "add", "/k"], fake.script, fake.state, "kiln-gate"]], []]);
  });

  it("leaves a run that does not open with --keep to the lock, the hook not asked", async () => {
    const calls: unknown[] = [];
    const fake = machine({
      sharedParents: [],
      keep: {
        form: () => ({ why: "--keep form", help: ["k"] }),
        run: async (args) => {
          calls.push(args);
          return Promise.resolve(7);
        },
      },
    });
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect([calls, fake.commands.map((started) => started.command)]).toStrictEqual([[], [["x"]]]);
  });
});

describe("a run given a priorities' hook", () => {
  /** A priorities' hook charging `other` to priority 5 and nothing else, saying `said`. */
  const prioritiesOf = (said: string | undefined): Priorities => ({ said, charge: (session) => (session === "other" ? { prefix: "other", priority: 5 } : undefined) });

  it("lets a waiting run of higher priority go first, logs its own run as of the lowest, and says the hook's flaw once", async () => {
    const fake = machine({ sharedParents: [], priorities: () => prioritiesOf("the priorities file is not JSON") });
    fake.started.set(55, "start 55");
    // Queued after this run, so that only its priority puts it ahead: 5, as its own run charges it under the same hook.
    queued(fake, foreign("first", 55, "heavy", { enqueuedAt: START + 1, priority: 5 }));
    fake.steps.push(() => undefined);
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "first.json"));
    });
    expect(await runs(fake, ["x"])).toBe(0);
    const flaws = fake.err.filter((line) => line === "kiln-gate: the priorities file is not JSON: ignored");
    const lowest = logged(fake).filter((event) => event["event"] === "no priority for this checkout: the lowest");
    expect([flaws.length, lowest.length, fake.err.filter((line) => line.startsWith("kiln-gate: waiting"))]).toStrictEqual([1, 1, ["kiln-gate: waiting, heavy (1 queued ahead, free memory 50% of at least 30%, free disk 50.00 GiB of at least 12 GiB, load 1.0 of at most 15, lock held by: nobody)"]]);
  });

  it("says the hook's flaw once while it stays, and nothing more once it is gone", async () => {
    const flaws = ["the priorities file is not JSON", "the priorities file is not JSON", undefined, undefined];
    const fake = machine({ sharedParents: [], priorities: () => prioritiesOf(flaws.shift()) });
    fake.started.set(55, "start 55");
    queued(fake, foreign("first", 55, "heavy", { enqueuedAt: START + 1, priority: 5 }));
    fake.steps.push(() => undefined);
    fake.steps.push(() => undefined);
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "first.json"));
    });
    expect(await runs(fake, ["x"])).toBe(0);
    expect([fake.err.filter((line) => line.endsWith(": ignored")), flaws]).toStrictEqual([["kiln-gate: the priorities file is not JSON: ignored"], []]);
  });

  it("logs nothing of the lowest for a run its priorities charge", async () => {
    const fake = machine({ sharedParents: [], priorities: () => prioritiesOf(undefined) });
    const { env } = fake;
    env["KILN_SESSION"] = "other";
    expect(await runs(fake, ["x"])).toBe(0);
    expect(logged(fake).filter((event) => event["event"] === "no priority for this checkout: the lowest")).toStrictEqual([]);
  });

  it("lets the same later ticket wait behind it without the hook: the control", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    queued(fake, foreign("first", 55, "heavy", { enqueuedAt: START + 1 }));
    expect(await runs(fake, ["x"])).toBe(0);
    expect([fake.err.filter((line) => line.startsWith("kiln-gate: waiting")), fake.commands.map((started) => started.command)]).toStrictEqual([[], [["x"]]]);
  });
});

describe("a run given a sweep", () => {
  it("ends at a signal that comes while it sweeps, before it takes a place, its command not run", async () => {
    const holder: { fake?: Machine } = {};
    // The sweep's `record` is called once a place is taken: a run that went on to the slots would call it.
    let records = 0;
    const fake = machine({
      sharedParents: [],
      sweep: () => ({
        record: () => {
          records += 1;
        },
        ifLow: async () => {
          holder.fake?.signal?.(130);
          return Promise.resolve();
        },
      }),
    });
    holder.fake = fake;
    expect(await runs(fake, ["--light", "true"])).toBe(130);
    expect([fake.commands, records, fake.err]).toStrictEqual([[], 0, ["kiln-gate: ended by a signal while it waited; the command was not run"]]);
  });

  it("records the sweep's start once, before the run waits", async () => {
    let records = 0;
    const fake = machine({
      sharedParents: [],
      sweep: () => ({
        record: () => {
          records += 1;
        },
        ifLow: async () => Promise.resolve(),
      }),
    });
    expect(await runs(fake, ["--light", "true"])).toBe(0);
    expect(records).toBe(1);
  });
});
