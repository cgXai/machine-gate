import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { reservationLine } from "../src/lock/reservation.ts";
import type { WaitKind } from "../src/lock/run.ts";
import { calmed, dirs, foreign, machine, queued, runs, SELF, START, waits, type Machine } from "./machine.ts";
import { systemError } from "./system-error.ts";

afterAll(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The tail of a waiting line on the fake machine at rest: its readings, within every bound, and no holder. */
const TAIL = "free memory 50% of at least 30%, free disk 50.00 GiB of at least 12 GiB, load 1.0 of at most 15, lock held by: nobody";

/**
 * One way a run comes to wait: what it is run with, how the fake is set so that it waits, and the step that lets it go;
 * then the whole first line it says and the one `waiting` record it logs (its kind and words), `undefined` where the
 * record is not written.
 */
interface WaitPath {
  /** What the path is, as the test's title names it. */
  readonly name: string;
  /** The run's arguments. */
  readonly args: readonly string[];
  /** Puts the fake in the wait, and schedules its end at the first sleep. */
  readonly set: (fake: Machine) => void;
  /** The waiting line the run says. */
  readonly line: string;
  /** The kind and words of the wait the log holds, or `undefined` where none is written. */
  readonly logged: readonly [string, string] | undefined;
}

/** Holds `place` under the live fake pid 7, with `command` when given. */
function held(fake: Machine, place: string, command?: string): void {
  fake.started.set(7, "s7");
  mkdirSync(place, { recursive: true });
  writeFileSync(join(place, "pid"), "7");
  if (command !== undefined) {
    writeFileSync(join(place, "command"), `${command}\n`);
  }
}

/** The fake's light slots allowed: `count`, through the slots file the fake names. */
function slots(fake: Machine, count: number): void {
  writeFileSync(fake.env[`${fake.prefix}LIGHT_SLOTS_FILE`] ?? "", `${String(count)}\n`);
}

/** A measure of pid 8 in the room, written by `entry`, and the step that ends it. */
function roomed(fake: Machine, entry: string): void {
  fake.started.set(8, "s8");
  mkdirSync(`${fake.lock}.measure`, { recursive: true });
  writeFileSync(join(`${fake.lock}.measure`, "8"), entry);
  fake.steps.push(() => {
    rmSync(join(`${fake.lock}.measure`, "8"));
  });
}

/** The entry of a reservation by pid 8 for the next hour. */
const RESERVED = `${reservationLine(START / 1000 - 60, START / 1000 + 3600, "s8")}\n`;

/** A room entry written as the run takes its slot (the identify of the queued waiter 55), after its first look at the room. */
function enteredAsTaken(fake: Machine, entry: string): void {
  fake.started.set(8, "s8");
  fake.started.set(55, "s55");
  queued(fake, foreign("other", 55, "heavy", { waiter: { host: "host one", pid: 55, started: "s55" } }));
  let once = true;
  fake.onIdentify.set(55, () => {
    if (once) {
      once = false;
      mkdirSync(`${fake.lock}.measure`, { recursive: true });
      writeFileSync(join(`${fake.lock}.measure`, "8"), entry);
    }
  });
  fake.onIdentify.set(SELF, () => undefined);
  fake.steps.push(() => {
    rmSync(join(`${fake.lock}.measure`, "8"));
  });
}

/**
 * Every path to every wait kind, keyed by the kind so that a kind added to `WaitKind` does not compile without its
 * paths; the paths of one kind are each place in the run that produces it.
 */
const PATHS: Readonly<Record<WaitKind, readonly WaitPath[]>> = {
  calm: [
    {
      name: "a measure while the calm process runs",
      args: ["--measure", "x"],
      set: (fake) => {
        Object.assign(fake.readings, { calm: true });
        fake.steps.push(() => {
          Object.assign(fake.readings, { calm: false });
        });
      },
      line: `kiln-gate: waiting, measure (calmtest is running, ${TAIL})`,
      logged: ["calm", "calmtest is running"],
    },
  ],
  unseen: [
    {
      name: "a measure while the processes cannot be listed",
      args: ["--measure", "x"],
      set: (fake) => {
        Object.assign(fake.readings, { listStatus: 1 });
        fake.steps.push(() => {
          Object.assign(fake.readings, { listStatus: 0 });
        });
      },
      line: `kiln-gate: waiting, measure (the processes cannot be seen: ps exited 1, ${TAIL})`,
      logged: ["unseen", "the processes cannot be seen: ps exited 1"],
    },
  ],
  lights: [
    {
      name: "a measure while a light run goes",
      args: ["--measure", "x"],
      set: (fake) => {
        held(fake, `${fake.lock}.light.2`);
        fake.steps.push(
          () => {
            rmSync(`${fake.lock}.light.2`, { recursive: true });
          },
          // The guard's sleep while the command runs: the light run is gone already.
          () => undefined,
        );
      },
      line: `kiln-gate: waiting, measure (a light run is going, ${TAIL})`,
      logged: ["lights", "a light run is going"],
    },
  ],
  measure: [
    {
      name: "a heavy run at its look at the room",
      args: ["--heavy", "x"],
      set: (fake) => {
        roomed(fake, "");
      },
      line: `kiln-gate: waiting, heavy (a measure waits, ${TAIL})`,
      logged: ["measure", "a measure waits"],
    },
    {
      name: "a light run at its second look, holding its slot",
      args: ["--light", "x"],
      set: (fake) => {
        enteredAsTaken(fake, "");
      },
      line: `kiln-gate: waiting, light (a measure waits, ${TAIL})`,
      logged: ["measure", "a measure waits"],
    },
  ],
  reservation: [
    {
      name: "a heavy run at its look at the room",
      args: ["--heavy", "x"],
      set: (fake) => {
        roomed(fake, RESERVED);
      },
      line: `kiln-gate: waiting, heavy (a reservation holds, ${TAIL})`,
      logged: ["reservation", "a reservation holds"],
    },
    {
      name: "a light run at its second look, holding its slot",
      args: ["--light", "x"],
      set: (fake) => {
        enteredAsTaken(fake, RESERVED);
      },
      line: `kiln-gate: waiting, light (a reservation holds, ${TAIL})`,
      logged: ["reservation", "a reservation holds"],
    },
  ],
  store: [
    {
      name: "a heavy run while its store's disk is full",
      args: ["--heavy", "x"],
      set: (fake) => {
        fake.writeRefusals.push(systemError("ENOSPC", "write"));
      },
      line: `kiln-gate: waiting, heavy (the store cannot be written (ENOSPC), ${TAIL})`,
      logged: ["store", "the store cannot be written (ENOSPC)"],
    },
    {
      name: "a heavy run while its store's quota is reached",
      args: ["--heavy", "x"],
      set: (fake) => {
        fake.writeRefusals.push(systemError("EDQUOT", "write"));
      },
      line: `kiln-gate: waiting, heavy (the store cannot be written (EDQUOT), ${TAIL})`,
      logged: ["store", "the store cannot be written (EDQUOT)"],
    },
    {
      name: "a heavy run whose store was removed while it waited",
      args: ["--heavy", "x"],
      set: (fake) => {
        // Removed as its first poll reads the queue's other waiter, before it takes the store's mutex: made again at
        // that poll, which waits, and the next goes.
        queued(fake, foreign("other", 55, "heavy", { waiter: { host: "host one", pid: 55, started: "s55" } }));
        let once = true;
        fake.onIdentify.set(55, () => {
          if (once) {
            once = false;
            rmSync(fake.state, { recursive: true });
          }
        });
      },
      line: `kiln-gate: waiting, heavy (the store was gone and is made again, ${TAIL})`,
      logged: ["store", "the store was gone and is made again"],
    },
  ],
  changing: [
    {
      name: "a heavy run while the store's mutex is held",
      args: ["--heavy", "x"],
      set: (fake) => {
        mkdirSync(join(fake.state, "mutex"), { recursive: true });
        // Within the mutex's span, so that it is held, not broken as one set too far ahead.
        writeFileSync(join(fake.state, "mutex", "expires"), `${String(START + 5_000)} other`);
        fake.steps.push(() => {
          rmSync(join(fake.state, "mutex"), { recursive: true });
        });
      },
      line: `kiln-gate: waiting, heavy (the queue is being changed, ${TAIL})`,
      // The log is appended outside the store's mutex, so the record is kept while that mutex is held.
      logged: ["changing", "the queue is being changed"],
    },
  ],
  queue: [
    {
      name: "a heavy run behind a ticket ahead",
      args: ["--heavy", "x"],
      set: (fake) => {
        fake.started.set(55, "start 55");
        queued(fake, foreign("ahead", 55, "heavy", { enqueuedAt: START - 3_600_000 }));
        fake.steps.push(() => {
          rmSync(join(fake.state, "queue", "ahead.json"));
        });
      },
      line: `kiln-gate: waiting, heavy (1 queued ahead, ${TAIL})`,
      logged: ["queue", "1 queued ahead"],
    },
  ],
  gpu: [
    {
      name: "a light GPU run while the GPU slot is held",
      args: ["--light", "--gpu", "x"],
      set: (fake) => {
        held(fake, `${fake.lock}.gpu`, "cargo test -p kiln-gpu");
        fake.steps.push(() => {
          rmSync(`${fake.lock}.gpu`, { recursive: true });
        });
      },
      line: `kiln-gate: waiting, light on the GPU (a GPU run is going, ${TAIL}, GPU held by: cargo test -p kiln-gpu)`,
      logged: ["gpu", "a GPU run is going"],
    },
    {
      name: "a heavy GPU run while the GPU slot is held",
      args: ["--heavy", "--gpu", "x"],
      set: (fake) => {
        held(fake, `${fake.lock}.gpu`, "cargo test -p kiln-gpu");
        fake.steps.push(() => {
          rmSync(`${fake.lock}.gpu`, { recursive: true });
        });
      },
      line: `kiln-gate: waiting, heavy on the GPU (a GPU run is going, ${TAIL}, GPU held by: cargo test -p kiln-gpu)`,
      logged: ["gpu", "a GPU run is going"],
    },
  ],
  memory: [
    {
      name: "a heavy run under the memory floor",
      args: ["--heavy", "x"],
      set: (fake) => {
        Object.assign(fake.readings, { free: "5" });
        fake.steps.push(() => {
          Object.assign(fake.readings, { free: "50" });
        });
      },
      line: "kiln-gate: waiting, heavy (free memory under its floor, free memory 5% of at least 30%, free disk 50.00 GiB of at least 12 GiB, load 1.0 of at most 15, lock held by: nobody)",
      logged: ["memory", "free memory under its floor"],
    },
    {
      name: "a heavy run whose free memory cannot be read",
      args: ["--heavy", "x"],
      set: (fake) => {
        Object.assign(fake.readings, { free: "x" });
        fake.steps.push(() => {
          Object.assign(fake.readings, { free: "50" });
        });
      },
      line: "kiln-gate: waiting, heavy (free memory unread, free memory ?% of at least 30% (it cannot be read: memory_pressure printed no free percentage from 0 to 100 ('System-wide memory free percentage: x%')), free disk 50.00 GiB of at least 12 GiB, load 1.0 of at most 15, lock held by: nobody)",
      logged: ["memory", "free memory unread (memory_pressure printed no free percentage from 0 to 100 ('System-wide memory free percentage: x%'))"],
    },
  ],
  load: [
    {
      name: "a heavy run over the load ceiling",
      args: ["--heavy", "x"],
      set: (fake) => {
        Object.assign(fake.readings, { load: "20.0" });
        fake.steps.push(() => {
          Object.assign(fake.readings, { load: "1.0" });
        });
      },
      line: "kiln-gate: waiting, heavy (load over its ceiling, free memory 50% of at least 30%, free disk 50.00 GiB of at least 12 GiB, load 20.0 of at most 15, lock held by: nobody)",
      logged: ["load", "load over its ceiling"],
    },
    {
      name: "a heavy run whose load cannot be read, told how to set the bound off",
      args: ["--heavy", "x"],
      set: (fake) => {
        // No number where sysctl gives the load: unread.
        Object.assign(fake.readings, { load: "x" });
        fake.steps.push(() => {
          Object.assign(fake.readings, { load: "1.0" });
        });
      },
      line: "kiln-gate: waiting, heavy (load unread, free memory 50% of at least 30%, free disk 50.00 GiB of at least 12 GiB, load ? of at most 15 (it cannot be read: sysctl printed no load ('{ x 1.00 1.00 }'); every run waits until it can, unless the load bound is off: load_ceiling = off in the settings, or KILN_LOAD_CEILING=off), lock held by: nobody)",
      logged: ["load", "load unread (sysctl printed no load ('{ x 1.00 1.00 }'))"],
    },
  ],
  disk: [
    {
      name: "a heavy run under the disk floor",
      args: ["--heavy", "x"],
      set: (fake) => {
        Object.assign(fake.readings, { kib: 1_048_576 });
        fake.steps.push(() => {
          Object.assign(fake.readings, { kib: 50 * 1_048_576 });
        });
      },
      line: "kiln-gate: waiting, heavy (free disk under its floor, free memory 50% of at least 30%, free disk 1.00 GiB of at least 12 GiB, load 1.0 of at most 15, lock held by: nobody)",
      logged: ["disk", "free disk under its floor"],
    },
    {
      name: "a heavy run whose free disk cannot be read, said unread and never as none",
      args: ["--heavy", "x"],
      set: (fake) => {
        // No number where df gives the free disk: unread.
        Object.assign(fake.readings, { kib: Number.NaN });
        fake.steps.push(() => {
          Object.assign(fake.readings, { kib: 50 * 1_048_576 });
        });
      },
      line: "kiln-gate: waiting, heavy (free disk unread, free memory 50% of at least 30%, free disk ? GiB of at least 12 GiB (it cannot be read: df printed no free space of / ('Filesystem 1024-blocks Used Available Capacity Mounted on\\u000a/dev/disk3s1 100000000…')), load 1.0 of at most 15, lock held by: nobody)",
      logged: ["disk", "free disk unread (df printed no free space of / ('Filesystem 1024-blocks Used Available Capacity Mounted on\\u000a/dev/disk3s1 100000000…'))"],
    },
  ],
  held: [
    {
      name: "a light run with every slot it may take held",
      args: ["--light", "x"],
      set: (fake) => {
        held(fake, `${fake.lock}.light.1`);
        held(fake, `${fake.lock}.light.2`);
        fake.steps.push(() => {
          rmSync(`${fake.lock}.light.2`, { recursive: true });
        });
      },
      line: `kiln-gate: waiting, light (2 of 2 light slots are taken, ${TAIL})`,
      logged: ["held", "2 of 2 light slots are taken"],
    },
    {
      name: "a heavy run with the lock held",
      args: ["--heavy", "x"],
      set: (fake) => {
        held(fake, fake.lock, "cargo test");
        fake.steps.push(() => {
          rmSync(fake.lock, { recursive: true });
        });
      },
      line: "kiln-gate: waiting, heavy (the places it may take are held, free memory 50% of at least 30%, free disk 50.00 GiB of at least 12 GiB, load 1.0 of at most 15, lock held by: cargo test)",
      logged: ["held", "the places it may take are held"],
    },
  ],
};

describe("every wait kind, by every path to it", () => {
  it("says the whole line and logs its kind and words, each path driven to its wait", async () => {
    let driven = 0;
    for (const [kind, paths] of Object.entries(PATHS)) {
      for (const path of paths) {
        const fake = path.args.includes("--measure") ? calmed() : machine();
        path.set(fake);
        const code = await runs(fake, path.args);
        driven += 1;
        // Its waiting lines alone: a path can also say why its settings' rules could not be read, as `ps` failing does.
        const said = fake.err.filter((line) => line.startsWith("kiln-gate: waiting, "));
        expect([kind, path.name, code, said, waits(fake)]).toStrictEqual([kind, path.name, 0, [path.line], path.logged === undefined ? [] : [path.logged]]);
      }
    }
    // The control: every path of the table ran, 22 in all (one per row above).
    expect(driven).toBe(22);
  });
});

describe("the light slots' count, changed while a run waits", () => {
  it("says the wait again in the new count's words, the line and the log, once each", async () => {
    const fake = machine();
    slots(fake, 2);
    held(fake, `${fake.lock}.light.1`);
    held(fake, `${fake.lock}.light.2`);
    fake.steps.push(() => {
      slots(fake, 3);
      held(fake, `${fake.lock}.light.3`);
    });
    fake.steps.push(() => undefined);
    fake.steps.push(() => {
      rmSync(`${fake.lock}.light.3`, { recursive: true });
    });
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect([fake.err, waits(fake), fake.commands.length]).toStrictEqual([
      [`kiln-gate: waiting, light (2 of 2 light slots are taken, ${TAIL})`, `kiln-gate: waiting, light (3 of 3 light slots are taken, ${TAIL})`],
      [["held", "2 of 2 light slots are taken"], ["held", "3 of 3 light slots are taken"]],
      1,
    ]);
  });
});

describe("the light slots, at each edge of their count", () => {
  // The count's domain is 1 to 8; each holds every slot, says so in the count's own words, then takes the one freed.
  for (const count of [1, 2, 8]) {
    it(`waits with all ${String(count)} taken, then takes the slot freed`, async () => {
      const fake = machine();
      slots(fake, count);
      const all = Array.from({ length: count }, (_slot, index) => index + 1);
      for (const slot of all) {
        held(fake, `${fake.lock}.light.${String(slot)}`);
      }
      fake.steps.push(() => {
        rmSync(`${fake.lock}.light.${String(count)}`, { recursive: true });
      });
      expect(await runs(fake, ["--light", "x"])).toBe(0);
      expect([fake.err, waits(fake), fake.commands.length]).toStrictEqual([
        [`kiln-gate: waiting, light (${String(count)} of ${String(count)} light slots are taken, ${TAIL})`],
        [["held", `${String(count)} of ${String(count)} light slots are taken`]],
        1,
      ]);
    });
  }
});
