/**
 * A run under the policy's data files its settings name, each read at every poll: the heartbeat whose age alone closes
 * the floors, the priorities file and its urgent tier, and the list of prefixes heavy runs may start under.
 */

import { mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { MUTEX_MS } from "../src/lock/run.ts";
import { foreign, logged, machine, queued, runs, START, waits, type Machine } from "./machine.ts";

/** The waiting line's readings on a machine at rest, the memory floor at `floor`. */
const rest = (floor: number): string => `free memory 50% of at least ${String(floor)}%, free disk 50.00 GiB of at least 12 GiB, load 1.0 of at most 15, lock held by: nobody`;

/** A fake machine under a settings file of the invented project's prefix and name, and the keys `lines` give for its directory. */
function under(lines: (dir: string) => readonly string[]): { readonly fake: Machine; readonly dir: string } {
  const fake = machine();
  const dir = dirname(fake.lock);
  const file = join(dir, "policy.settings");
  writeFileSync(file, ["prefix = KILN_", "name = kiln-gate", ...lines(dir), ""].join("\n"));
  fake.env["MACHINE_GATE_SETTINGS"] = file;
  return { fake, dir };
}

/** Sets `file`'s last change `ageMs` before the fake machine's clock now, as the heartbeat's writer would. */
function touched(file: string, fake: Machine, ageMs: number): void {
  writeFileSync(file, "");
  const seconds = (fake.io.now() - ageMs) / 1000;
  utimesSync(file, seconds, seconds);
}

/** The records of the event `event` in the log of `fake`. */
function records(fake: Machine, event: string): Record<string, unknown>[] {
  return logged(fake).filter((record) => record["event"] === event);
}

describe("a stale heartbeat", () => {
  /** A fake machine whose heartbeat may be 180 s old, under `stale_floor = <floor>` (unset: its default); the heartbeat's path. */
  function beating(floor: "closed" | "ignore" | undefined): { readonly fake: Machine; readonly beat: string; readonly dir: string } {
    const { fake, dir } = under((at) => [`heartbeat_file = ${join(at, "heartbeat")}`, "heartbeat_max_age = 180", ...(floor === undefined ? [] : [`stale_floor = ${floor}`])]);
    return { fake, beat: join(dir, "heartbeat"), dir };
  }

  it("at its most age is fresh: the run starts at once, nothing logged of it", async () => {
    const { fake, beat } = beating("closed");
    touched(beat, fake, 180_000);
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect([fake.commands.map((one) => one.command), fake.err, records(fake, "stale")]).toStrictEqual([[["x"]], [], []]);
  });

  it("one second past it closes the memory floor at 100%, logged once with its age, until it is touched again", async () => {
    const { fake, beat } = beating(undefined);
    touched(beat, fake, 181_000);
    fake.steps.push(
      () => undefined,
      () => {
        touched(beat, fake, 0);
      },
    );
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    const why = `the heartbeat ${beat} is stale: the memory floor reads as 100%`;
    expect(fake.err).toStrictEqual([`kiln-gate: waiting, light (${why}, ${rest(100)})`]);
    expect(records(fake, "stale").map((record) => [record["heartbeat"], record["ageMs"], record["why"]])).toStrictEqual([[beat, 181_000, `the heartbeat ${beat} is stale`]]);
    expect([waits(fake), fake.sleeps, fake.commands.length]).toStrictEqual([[["memory", why]], [5000, 5000], 1]);
  });

  it("missing closes the floor too, said as missing, a heavy run and a measure held alike", async () => {
    for (const runClass of ["--heavy", "--measure"]) {
      const { fake, beat } = beating("closed");
      fake.steps.push(() => {
        touched(beat, fake, 0);
      });
      expect(await runs(fake, [runClass, "x"])).toBe(0);
      const why = `the heartbeat ${beat} is missing: the memory floor reads as 100%`;
      expect([runClass, waits(fake), records(fake, "stale").map((record) => record["ageMs"])]).toStrictEqual([runClass, [["memory", why]], [null]]);
    }
  });

  it("is logged again each time it turns stale after it was fresh", async () => {
    const { fake, beat } = beating("closed");
    touched(beat, fake, 200_000);
    fake.steps.push(
      () => {
        touched(beat, fake, 0);
        // A slot held for one poll keeps the run waiting while the heartbeat is fresh.
        fake.readings.free = "10";
      },
      () => {
        touched(beat, fake, 190_000);
        fake.readings.free = "50";
      },
      () => {
        touched(beat, fake, 0);
      },
    );
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect(records(fake, "stale").map((record) => record["ageMs"])).toStrictEqual([200_000, 190_000]);
  });

  it("touched more than 5 seconds ahead of the clock closes the floor as stale, logged once, until it is touched at the clock", async () => {
    const { fake, beat } = beating(undefined);
    touched(beat, fake, -5001);
    fake.steps.push(() => {
      touched(beat, fake, 0);
    });
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    const why = `the heartbeat ${beat} is ahead of the clock: the memory floor reads as 100%`;
    expect(fake.err).toStrictEqual([`kiln-gate: waiting, light (${why}, ${rest(100)})`]);
    expect(records(fake, "stale").map((record) => [record["ageMs"], record["why"]])).toStrictEqual([[-5001, `the heartbeat ${beat} is ahead of the clock`]]);
    expect([waits(fake), fake.commands.length]).toStrictEqual([[["memory", why]], 1]);
  });

  it("under stale_floor = ignore leaves the floors as their files say: stale or missing, the run starts at once", async () => {
    for (const age of [181_000, undefined]) {
      const { fake, beat } = beating("ignore");
      if (age !== undefined) {
        touched(beat, fake, age);
      }
      expect(await runs(fake, ["--light", "x"])).toBe(0);
      expect([age, fake.err, fake.commands.length, records(fake, "stale")]).toStrictEqual([age, [], 1, []]);
    }
  });

  it("is read on the heartbeat alone: a floor file far older than the most age but a fresh heartbeat reads as written", async () => {
    for (const [given, waited] of [
      ["40", false],
      ["60", true],
    ] as const) {
      const { fake, beat, dir } = beating("closed");
      touched(beat, fake, 0);
      const floor = join(dir, "minmem");
      writeFileSync(floor, `${given}\n`);
      // Written last a day and more ago: the floors' writer writes them only when their value changes.
      utimesSync(floor, 1, 1);
      fake.steps.push(() => {
        touched(beat, fake, 0);
        writeFileSync(floor, "40\n");
      });
      expect(await runs(fake, ["--light", "x"])).toBe(0);
      expect([given, fake.err, records(fake, "stale")]).toStrictEqual([given, waited ? [`kiln-gate: waiting, light (free memory under its floor, ${rest(60)})`] : [], []]);
    }
  });
});

describe("the priorities file", () => {
  /** A fake machine whose priorities file holds `table`, under the settings' lines `more` too. */
  function ranked(table: string, more: readonly string[] = []): { readonly fake: Machine; readonly file: string } {
    const { fake, dir } = under((at) => [`priorities_file = ${join(at, "priorities.json")}`, ...more]);
    const file = join(dir, "priorities.json");
    writeFileSync(file, table);
    fake.started.set(700, "start 700");
    return { fake, file };
  }

  it("ranks a heavy run behind a later one charged higher, read again at every poll", async () => {
    const { fake, file } = ranked('{"/w/high": 80, "/w/low": 20}');
    fake.env["KILN_SESSION"] = "/w/low-2";
    // Charged by its own run, as that run's settings read: 80.
    queued(fake, foreign("high", 700, "heavy", { session: "/w/high", enqueuedAt: START + 1, priority: 80 }));
    fake.steps.push(() => {
      writeFileSync(file, '{"/w/high": 80, "/w/low": 90}');
    });
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect([fake.err, fake.sleeps.length, records(fake, "started").map((record) => record["session"])]).toStrictEqual([[`kiln-gate: waiting, heavy (1 queued ahead, ${rest(30)})`], 1, ["/w/low"]]);
  });

  it("charges another run's ticket as that run wrote it, never by this run's file, so that two runs never each rank the other first", async () => {
    // This run's file would put the later run at 80; that run's own settings gave it 0, and its ticket says so.
    const { fake } = ranked('{"/w/high": 80}');
    fake.env["KILN_SESSION"] = "/w/low";
    queued(fake, foreign("high", 700, "heavy", { session: "/w/high", enqueuedAt: START + 1, priority: 0 }));
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "high.json"));
    });
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect([fake.err, fake.sleeps.length]).toStrictEqual([[], 0]);
  });

  it("puts this run behind a later ticket its own run charged higher, though this run's file charges it at nothing", async () => {
    const { fake } = ranked("{}");
    fake.env["KILN_SESSION"] = "/w/low";
    queued(fake, foreign("high", 700, "heavy", { session: "/w/high", enqueuedAt: START + 1, priority: 80 }));
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "high.json"));
    });
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect([fake.err, fake.sleeps.length]).toStrictEqual([[`kiln-gate: waiting, heavy (1 queued ahead, ${rest(30)})`], 1]);
  });

  it("counts an earlier ticket whose waiter ps cannot read, as a waiting one: a hung or refused ps changes no order", async () => {
    const { fake } = ranked("{}");
    queued(fake, foreign("first", 700, "heavy", { enqueuedAt: START - 1 }));
    fake.unread.add(700);
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "first.json"));
    });
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect(fake.sleeps.length).toBe(1);
  });

  it("passes over an earlier ticket whose waiter is stopped, and waits behind it again once it runs", async () => {
    for (const stopped of [true, false]) {
      const { fake } = ranked("{}");
      queued(fake, foreign("first", 700, "heavy", { enqueuedAt: START - 1 }));
      if (stopped) {
        fake.stopped.add(700);
      }
      fake.steps.push(() => {
        rmSync(join(fake.state, "queue", "first.json"));
      });
      expect(await runs(fake, ["--heavy", "x"])).toBe(0);
      expect([stopped, fake.sleeps.length]).toStrictEqual([stopped, stopped ? 0 : 1]);
    }
  });

  it("passes over an earlier ticket not ready, and marks its own not ready while it is outside its own bounds", async () => {
    for (const ready of [false, undefined] as const) {
      const { fake } = ranked("{}");
      queued(fake, foreign("first", 700, "heavy", { enqueuedAt: START - 1, ...(ready === undefined ? {} : { ready }) }));
      fake.steps.push(() => {
        rmSync(join(fake.state, "queue", "first.json"));
      });
      expect(await runs(fake, ["--heavy", "x"])).toBe(0);
      expect([ready, fake.sleeps.length]).toStrictEqual([ready, ready === false ? 0 : 1]);
    }
    // Its own ticket, while its load is over its ceiling, then once it is under it.
    const { fake: own } = ranked("{}");
    own.readings.load = "99.0";
    const written: unknown[] = [];
    own.steps.push(() => {
      written.push(...readdirSync(join(own.state, "queue")).map((name): unknown => {
        const parsed: unknown = JSON.parse(readFileSync(join(own.state, "queue", name), "utf8"));
        return Reflect.get(Object(parsed), "ready");
      }));
      own.readings.load = "1.0";
    });
    expect(await runs(own, ["--heavy", "x"])).toBe(0);
    expect(written).toStrictEqual([false]);
  });

  it("says a malformed file once, naming its line, and ranks every run alike: the earlier goes first", async () => {
    const { fake, file } = ranked('{\n"/w/high": 80.0}');
    fake.env["KILN_SESSION"] = "/w/low";
    queued(fake, foreign("high", 700, "heavy", { session: "/w/high", enqueuedAt: START + 1 }));
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect([fake.err, fake.sleeps.length]).toStrictEqual([[`kiln-gate: ${file}:2: '80.0' is not a priority: a whole number from 0 to 100: digits only, no sign, point, exponent or leading zero: ignored`], 0]);
    expect(records(fake, "no priority for this checkout: the lowest").map((record) => record["session"])).toStrictEqual(["/w/low"]);
  });

  it("puts a light run charged at the urgent floor before an earlier light run, one slot open; without the floor it waits its turn", async () => {
    for (const [more, waited] of [
      [["urgent_floor = 70"], 0],
      [[], 1],
    ] as const) {
      const { fake } = ranked('{"/w/urgent": 70}', more);
      writeFileSync(join(dirname(fake.lock), "lightslots"), "1\n");
      fake.env["KILN_SESSION"] = "/w/urgent";
      queued(fake, foreign("plain", 700, "light", { session: "/w/plain", enqueuedAt: START - 1 }));
      fake.steps.push(() => {
        rmSync(join(fake.state, "queue", "plain.json"));
      });
      expect(await runs(fake, ["--light", "x"])).toBe(0);
      expect([more, fake.sleeps.length]).toStrictEqual([more, waited]);
    }
  });
});

describe("the hold list of heavy runs", () => {
  /** A fake machine whose hold list holds `text`; the list's path and the run's directory. */
  function holding(text: string | undefined): { readonly fake: Machine; readonly file: string; readonly dir: string } {
    const { fake, dir } = under((at) => [`hold_heavy_file = ${join(at, "heavy-prefixes")}`]);
    const file = join(dir, "heavy-prefixes");
    if (text !== undefined) {
      writeFileSync(file, text);
    }
    return { fake, file, dir };
  }

  /** Plants another run's mutex in the store of `fake`, fresh for the whole span the store allows from now. */
  function foreignMutex(fake: Machine): void {
    mkdirSync(join(fake.state, "mutex"), { recursive: true, mode: 0o700 });
    writeFileSync(join(fake.state, "mutex", "expires"), `${String(fake.io.now() + MUTEX_MS)} other`);
  }

  it("never changes the store for a run held out before it ever queued, a busy store included", async () => {
    const { fake } = holding("/elsewhere\n");
    foreignMutex(fake);
    fake.steps.push(() => {
      fake.signal?.(143);
    });
    expect(await runs(fake, ["--heavy", "x"])).toBe(143);
    expect([fake.pauses, fake.err.at(-1), fake.commands.length]).toStrictEqual([[], "kiln-gate: ended by a signal while it waited; the command was not run", 0]);
  });

  it("leaves the queue once when held out, and has nothing left to take out at its end", async () => {
    const { fake, file, dir } = holding("");
    writeFileSync(file, `${dir}\n`);
    fake.readings.free = "10";
    fake.steps.push(
      () => {
        writeFileSync(file, "/elsewhere\n");
      },
      () => {
        // Its ticket left at the poll before: a store busy now changes nothing for it.
        foreignMutex(fake);
        fake.signal?.(143);
      },
    );
    expect(await runs(fake, ["--heavy", "x"])).toBe(143);
    expect([fake.pauses, readdirSync(join(fake.state, "queue"))]).toStrictEqual([[], []]);
  });

  it("keeps its ticket to take out again when the store was busy as it was held out, and takes it out at its end", async () => {
    const { fake, file, dir } = holding("");
    writeFileSync(file, `${dir}\n`);
    fake.readings.free = "10";
    fake.steps.push(
      () => {
        writeFileSync(file, "/elsewhere\n");
        foreignMutex(fake);
      },
      () => {
        rmSync(join(fake.state, "mutex"), { recursive: true });
        fake.signal?.(143);
      },
    );
    expect(await runs(fake, ["--heavy", "x"])).toBe(143);
    expect([readdirSync(join(fake.state, "queue")), fake.pauses]).toStrictEqual([[], []]);
  });

  it("lets a heavy run start under a prefix it lists, its own directory or one above it", async () => {
    for (const prefix of ["dir", "parent"] as const) {
      const made = holding(undefined);
      writeFileSync(made.file, `# approved\n${prefix === "dir" ? made.dir : dirname(made.dir)}\n`);
      expect(await runs(made.fake, ["--heavy", "x"])).toBe(0);
      expect([prefix, made.fake.err, made.fake.sleeps.length]).toStrictEqual([prefix, [], 0]);
    }
  });

  it("holds a heavy run outside every prefix out of the queue, said once, and starts it at the poll that reads it listed", async () => {
    const { fake, file, dir } = holding("/elsewhere\n");
    /** The queue's tickets at each poll. */
    const seen: number[] = [];
    fake.steps.push(
      () => {
        seen.push(readdirSync(join(fake.state, "queue")).length);
      },
      () => {
        seen.push(readdirSync(join(fake.state, "queue")).length);
        writeFileSync(file, `/elsewhere\n${dir}\n`);
      },
    );
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    const why = `${dir} is under no prefix of ${file}`;
    expect([fake.err, waits(fake), seen, fake.commands.length]).toStrictEqual([[`kiln-gate: waiting, heavy (${why}, ${rest(30)})`], [["held", why]], [0, 0], 1]);
    const id = records(fake, "started")[0]?.["id"];
    expect([...records(fake, "held"), ...records(fake, "rejoined")].map((record) => [record["event"], record["id"], record["why"]])).toStrictEqual([
      ["held", id, why],
      ["rejoined", id, undefined],
    ]);
  });

  it("takes a heavy run out of the queue when the list stops naming its directory, and back in when it names it again", async () => {
    const { fake, file, dir } = holding("");
    writeFileSync(file, `${dir}\n`);
    fake.readings.free = "10";
    const seen: number[] = [];
    fake.steps.push(
      () => {
        seen.push(readdirSync(join(fake.state, "queue")).length);
        writeFileSync(file, "/elsewhere\n");
      },
      () => {
        seen.push(readdirSync(join(fake.state, "queue")).length);
        writeFileSync(file, `${dir}\n`);
        fake.readings.free = "50";
      },
    );
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect([seen, waits(fake).map(([kind]) => kind), fake.commands.length]).toStrictEqual([[1, 0], ["memory", "held"], 1]);
    expect([records(fake, "held").length, records(fake, "rejoined").length]).toStrictEqual([1, 1]);
  });

  it("keeps a held heavy run's arrival: held past the ageing, it goes first once listed, ahead of a later run charged higher", async () => {
    const { fake, file, dir } = holding("/elsewhere\n");
    const priorities = join(dir, "priorities.json");
    writeFileSync(priorities, '{"/w/high": 80}');
    writeFileSync(join(dir, "policy.settings"), ["prefix = KILN_", "name = kiln-gate", `hold_heavy_file = ${file}`, `priorities_file = ${priorities}`, ""].join("\n"));
    fake.env["KILN_POLL"] = "3600";
    fake.env["KILN_SESSION"] = "/w/low";
    fake.started.set(700, "start 700");
    /** An hour a poll: the later run comes at two hours, and the list names the run's directory at four, past the ageing. */
    fake.steps.push(
      () => undefined,
      () => {
        queued(fake, foreign("high", 700, "heavy", { session: "/w/high", enqueuedAt: START + 2 * 3_600_000 }));
      },
      () => undefined,
      () => {
        writeFileSync(file, `${dir}\n`);
      },
    );
    expect(await runs(fake, ["--heavy", "x"])).toBe(0);
    expect([fake.sleeps, waits(fake).map(([kind]) => kind), records(fake, "started").map((record) => record["session"])]).toStrictEqual([[3_600_000, 3_600_000, 3_600_000, 3_600_000], ["held"], ["/w/low"]]);
    expect([records(fake, "held").length, records(fake, "rejoined").length]).toStrictEqual([1, 1]);
  });

  it("lets a light run and a measure outside every prefix go on", async () => {
    for (const runClass of ["--light", "--measure"]) {
      const { fake } = holding("/elsewhere\n");
      expect(await runs(fake, [runClass, "x"])).toBe(0);
      expect([runClass, fake.sleeps.length, fake.commands.length]).toStrictEqual([runClass, 0, 1]);
    }
  });

  it("holds every heavy run while the list is malformed or missing, said once, and none once it is mended", async () => {
    for (const [text, said] of [
      ["/w/a\nrelative\n", (file: string) => `${file}:2: 'relative' is not an absolute path, written without blanks around it, . or .. parts, a doubled or a trailing /`],
      [undefined, (file: string) => `${file} does not exist`],
    ] as const) {
      const { fake, file, dir } = holding(text);
      fake.steps.push(
        () => undefined,
        () => {
          writeFileSync(file, `${dir}\n`);
        },
      );
      expect(await runs(fake, ["--heavy", "x"])).toBe(0);
      const why = `the hold list ${file} cannot be used, so every heavy run is held`;
      expect([fake.err, waits(fake), fake.commands.length]).toStrictEqual([[`kiln-gate: ${said(file)}: every heavy run is held`, `kiln-gate: waiting, heavy (${why}, ${rest(30)})`], [["held", why]], 1]);
    }
  });
});
