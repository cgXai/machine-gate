import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KEEPER, KEEPER_ENV } from "../src/cli/main.ts";
import { identify, type Child } from "../src/lock/child.ts";
import { READ_TIMEOUT_MS } from "../src/lock/query.ts";
import { keep, keeperArgs, keptOf, type Kept, type KeeperIo } from "../src/lock/keeper.ts";
import type { FileText } from "../src/lock/places.ts";

/** The directories made by the tests, removed after each whatever it asserted. */
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A reservation kept: its end at 1000 s, its poll 250 ms, its readings given 2.5 s. */
const KEPT: Kept = { entry: "/room/42", line: "reserved from a until b by s42", child: { pid: 42, started: "s42" }, until: 1000, pollMs: 250, readTimeoutMs: 2500 };

/**
 * A keeper's world: the entry's texts at each reading in turn (the last repeats), the clock and whether the process
 * lives at each sleep in turn (the last repeats); what it slept and removed.
 */
function world(texts: readonly FileText[], clocks: readonly number[], living: readonly boolean[]): { readonly io: KeeperIo; readonly slept: number[]; readonly removed: string[]; readonly given: number[] } {
  const slept: number[] = [];
  const given: number[] = [];
  const removed: string[] = [];
  let reads = 0;
  /** The value of `values` at `index`, the last repeating. */
  const at = <T>(values: readonly T[], index: number, fallback: T): T => values[Math.min(index, values.length - 1)] ?? fallback;
  const io: KeeperIo = {
    read: () => at(texts, reads++, { kind: "absent" }),
    remove: (entry) => {
      removed.push(entry);
    },
    now: () => at(clocks, slept.length, 0),
    lives: (child: Child, timeoutMs: number) => {
      given.push(timeoutMs);
      return child.pid === KEPT.child.pid && at(living, slept.length, false);
    },
    sleep: (ms) => {
      slept.push(ms);
      return Promise.resolve();
    },
  };
  return { io, slept, removed, given };
}

/** The entry's text as the reservation writes it. */
const HELD: FileText = { kind: "text", text: `${KEPT.line}\n` };

describe("a keeper", () => {
  it("gives each reading of its process the time the run gave its readings, never the default", async () => {
    const { io, given } = world([HELD], [0], [true, true, false]);
    // The control: the kept time is not the default, so that a keeper reading the default instead fails here.
    expect(KEPT.readTimeoutMs === READ_TIMEOUT_MS).toBe(false);
    await keep(KEPT, io);
    expect(given).toStrictEqual([2500, 2500, 2500]);
  });

  it("removes the entry once its process ends, reading it again every poll until then", async () => {
    const { io, slept, removed } = world([HELD], [0], [true, true, false]);
    await keep(KEPT, io);
    expect([slept, removed]).toStrictEqual([[250, 250], ["/room/42"]]);
  });

  it("removes the entry at its end exactly, never a millisecond before", async () => {
    const { io, slept, removed } = world([HELD], [999_998, 999_999, 1_000_000], [true]);
    await keep(KEPT, io);
    expect([slept, removed]).toStrictEqual([[250, 250], ["/room/42"]]);
  });

  it("never removes an entry made again since, nor one gone, a directory or any other text: it stops and leaves it", async () => {
    const others: readonly FileText[] = [
      { kind: "text", text: "reserved from c until d by s42\n" },
      { kind: "absent" },
      { kind: "refused", why: "is a directory" },
      { kind: "text", text: KEPT.line },
      { kind: "text", text: `${KEPT.line}\n\n` },
    ];
    for (const other of others) {
      const { io, slept, removed } = world([HELD, other], [0], [true]);
      await keep(KEPT, io);
      expect([other, slept, removed]).toStrictEqual([other, [250], []]);
    }
  });

  it("reads the entry again before it removes it: one made again in between is kept", async () => {
    // Held while it reads the process, made again just before the removal: kept.
    const again = world([HELD, { kind: "text", text: "reserved from c until d by s42\n" }], [0], [false]);
    await keep(KEPT, again.io);
    expect([again.slept, again.removed]).toStrictEqual([[], []]);
  });
});

describe("a keeper's arguments", () => {
  it("are read back as they are written, a pid of 1 and an end of 0 among them", () => {
    const edges: Kept = { ...KEPT, child: { pid: 1, started: "Thu Jan  1 00:00:00 1970" }, until: 0, pollMs: 1, readTimeoutMs: 1 };
    expect([keptOf(keeperArgs(KEPT)), keptOf(keeperArgs(edges))]).toStrictEqual([KEPT, edges]);
  });

  it("refuse any other form, so that a keeper started wrong keeps and removes nothing", () => {
    const good = keeperArgs(KEPT);
    /** The good arguments with the one at `index` replaced by `value`. */
    const replaced = (index: number, value: string): string[] => good.map((one, at) => (at === index ? value : one));
    const bad = [
      good.slice(0, 5),
      good.slice(0, 6),
      [...good, "more"],
      replaced(0, ""),
      replaced(3, ""),
      ...["0", "01", "-1", "1.5", "", "x", " 42", "9007199254740992"].map((pid) => replaced(2, pid)),
      ...["-1", "1e3", "x", "01"].map((until) => replaced(4, until)),
      ...["0", "-5", "x", "1.5"].map((poll) => replaced(5, poll)),
      ...["0", "-5", "x", "1.5", "", "02500"].map((reading) => replaced(6, reading)),
    ];
    expect(bad.map((args) => [args, keptOf(args)])).toStrictEqual(bad.map((args) => [args, undefined]));
  });
});

describe("the keeper's entry", () => {
  it("removes a reservation's entry once its process ends, run by Node as the lock leaves it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keeper-"));
    dirs.push(dir);
    const entry = join(dir, "entry");
    const reserver = spawn("sleep", ["30"]);
    const reserverEnded = new Promise((done) => reserver.once("exit", done));
    const pid = reserver.pid ?? 0;
    let keeper: ReturnType<typeof spawn> | undefined;
    try {
      const reading = identify(pid, READ_TIMEOUT_MS);
      expect(reading.kind).toBe("found");
      const started = reading.kind === "found" ? reading.child.started : "";
      const line = `reserved from a until b by ${started}`;
      writeFileSync(entry, `${line}\n`);
      keeper = spawn(process.execPath, [KEEPER, ...keeperArgs({ entry, line, child: { pid, started }, until: 4_000_000_000, pollMs: 20, readTimeoutMs: READ_TIMEOUT_MS })], { stdio: "ignore", env: KEEPER_ENV });
      const keeperEnded = new Promise((done) => keeper?.once("exit", done));
      expect(existsSync(entry)).toBe(true);
      reserver.kill("SIGKILL");
      await reserverEnded;
      expect([await keeperEnded, existsSync(entry)]).toStrictEqual([0, false]);
    } finally {
      // Killed whatever the test did, so that no failing test or mutant leaves either running.
      reserver.kill("SIGKILL");
      keeper?.kill("SIGKILL");
    }
  });

  it("exits 2 for arguments it does not read, removing nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "keeper-"));
    dirs.push(dir);
    const entry = join(dir, "entry");
    writeFileSync(entry, "x\n");
    const ran = spawnSync(process.execPath, [KEEPER, entry, "x", "0", "s", "1", "1"], { env: KEEPER_ENV, encoding: "utf8" });
    expect([ran.status, ran.stdout, ran.stderr, existsSync(entry)]).toStrictEqual([2, "", "", true]);
  });
});
