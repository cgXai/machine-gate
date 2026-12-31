import { spawnSync } from "node:child_process";
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Child } from "../src/lock/child.ts";
import { absent, childOf, entries, fileText, holderOf, made, lockParentProblem, MOST_BYTES, ownDirectoryProblem, PAUSE_ROOM_MS, PLACE_NAMES, places, readOptional, remove, removePlace, STALE_MS, waitingMark } from "../src/lock/places.ts";
import { READ_TIMEOUT_MOST_S } from "../src/lock/settings.ts";
import { reservationLine } from "../src/lock/reservation.ts";
import { systemError } from "./system-error.ts";

/** The directories made by the tests, removed after each. */
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A fresh lock path in a fresh directory. */
function lockPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "lock-places-"));
  dirs.push(dir);
  return join(dir, "lock");
}

/** A place made with these files. */
function place(path: string, files: Readonly<Record<string, string>>): void {
  mkdirSync(path, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(path, name), text);
  }
}

/** The clock the places read: a fixed instant, in ms. */
const NOW = 1_900_000_000_000;

/** Makes `path` `ms` old by that clock. */
function aged(path: string, ms: number): void {
  const when = (NOW - ms) / 1000;
  utimesSync(path, when, when);
}

/** The run the places of `at` are this run of, unless a test names another. */
const SELF: Child = { pid: 1000, started: "s1000" };

/**
 * Places on `lock` whose live pids are `live` and live processes `children`, of the run `run`, at the clock `now`;
 * what they said is in `said`.
 */
function at(lock: string, live: readonly number[], children: readonly Child[] = [], pause: () => Promise<void> = () => Promise.resolve(), run: Child = SELF, now: () => number = () => NOW, uid = ME, stopped: readonly number[] = []) {
  const said: string[] = [];
  const seen: number[] = [];
  return {
    said,
    seen,
    places: places(lock, {
      uid,
      self: run,
      now,
      alive: (pid) => live.includes(pid),
      lives: (child) => children.some((known) => known.pid === child.pid && known.started === child.started),
      seen: (child) => {
        seen.push(child.pid);
        const known = children.some((one) => one.pid === child.pid && one.started === child.started);
        return !known ? "gone" : stopped.includes(child.pid) ? "stopped" : "lives";
      },
      pause,
      orphaned: (where, child) => {
        said.push(`${where} ${String(child.pid)}`);
      },
    }),
  };
}


describe("a place's staleness", () => {
  it("stays above the reaper's longest hold: two readings at their ceiling and the room left for a race pause", () => {
    expect([STALE_MS, READ_TIMEOUT_MOST_S, PAUSE_ROOM_MS]).toStrictEqual([60_000, 20, 10_000]);
    expect(STALE_MS > 2 * READ_TIMEOUT_MOST_S * 1000 + PAUSE_ROOM_MS).toBe(true);
  });
});

describe("the files of a place", () => {
  it("read a holder, a child and a text, each absent when it cannot be read", () => {
    const lock = lockPath();
    place(lock, { pid: "42\n", child: '{"pid":43,"started":"Sun"}' });
    expect([holderOf(lock), childOf(lock), readOptional(join(lock, "pid"))]).toStrictEqual([42, { pid: 43, started: "Sun" }, "42\n"]);
    place(`${lock}.b`, { pid: " \n", child: "{" });
    expect([holderOf(`${lock}.b`), childOf(`${lock}.b`), readOptional(join(lock, "none"))]).toStrictEqual([undefined, undefined, undefined]);
    for (const text of ['{"pid":"43","started":"Sun"}', '{"pid":43,"started":7}', '{"pid":43}', '{"started":"Sun"}', "null", "7"]) {
      place(`${lock}.c`, { child: text });
      expect([text, childOf(`${lock}.c`)]).toStrictEqual([text, undefined]);
    }
  });

  it("remove a path whole or nothing when gone, and list an absent directory as empty", () => {
    const lock = lockPath();
    place(join(lock, "a", "b"), { c: "kept" });
    remove(join(lock, "a"));
    remove(join(lock, "a"));
    expect(existsSync(join(lock, "a"))).toBe(false);
    writeFileSync(join(lock, "t"), "text");
    // A directory gives no text to the readers that take a refusal as none (the sweep's records); `fileText` tells it apart.
    expect([readOptional(join(lock, "t")), entries(lock), entries(join(lock, "none")), readOptional(lock)]).toStrictEqual(["text", ["t"], [], undefined]);
  });

  it("read a file as absent, its text, or refused with why: a directory, a FIFO without waiting, an unreadable file, one past MOST_BYTES", () => {
    const dir = lockPath();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "regular"), "42\n");
    writeFileSync(join(dir, "empty"), "");
    writeFileSync(join(dir, "full"), "x".repeat(MOST_BYTES));
    writeFileSync(join(dir, "over"), "x".repeat(MOST_BYTES + 1));
    writeFileSync(join(dir, "closed"), "secret");
    chmodSync(join(dir, "closed"), 0o000);
    writeFileSync(join(dir, "file"), "");
    expect(spawnSync("mkfifo", [join(dir, "fifo")]).status).toBe(0);
    // The emulation first: this user cannot read the file (a root runner could, and the row would prove nothing).
    expect(() => readFileSync(join(dir, "closed"))).toThrow(systemError("EACCES", "open", join(dir, "closed")));
    expect(MOST_BYTES).toBe(65_536);
    expect([
      fileText(join(dir, "none")),
      fileText(join(dir, "file", "under")),
      fileText(join(dir, "regular")),
      fileText(join(dir, "empty")),
      fileText(join(dir, "full")),
      fileText(join(dir, "over")),
      fileText(dir),
      fileText(join(dir, "fifo")),
      fileText(join(dir, "closed")),
    ]).toStrictEqual([
      { kind: "absent" },
      { kind: "absent" },
      { kind: "text", text: "42\n" },
      { kind: "text", text: "" },
      { kind: "text", text: "x".repeat(MOST_BYTES) },
      { kind: "refused", why: "holds more than 65536 bytes" },
      { kind: "refused", why: "is a directory" },
      { kind: "refused", why: "is no regular file" },
      { kind: "refused", why: "EACCES" },
    ]);
    chmodSync(join(dir, "closed"), 0o600);
  });

  it("close the file they open on every path: a text, a directory and a file past MOST_BYTES", () => {
    const dir = lockPath();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "regular"), "42\n");
    writeFileSync(join(dir, "over"), "x".repeat(MOST_BYTES + 1));
    // The system gives the lowest free descriptor (POSIX open), so a descriptor left open moves the next one.
    const lowest = (): number => {
      const fd = openSync(join(dir, "regular"), "r");
      closeSync(fd);
      return fd;
    };
    const before = lowest();
    const kinds = [fileText(join(dir, "regular")), fileText(dir), fileText(join(dir, "over"))].map((read) => read.kind);
    expect([kinds, lowest()]).toStrictEqual([["text", "refused", "refused"], before]);
  });

  it("count a measure's entry it cannot read as one that holds, and remove it once it can be read and its process is gone", () => {
    const lock = lockPath();
    place(`${lock}.measure`, { "77": "" });
    chmodSync(join(`${lock}.measure`, "77"), 0o000);
    const { places: room } = at(lock, []);
    expect([room.measureWaits(1), existsSync(join(`${lock}.measure`, "77"))]).toStrictEqual(["measure", true]);
    chmodSync(join(`${lock}.measure`, "77"), 0o600);
    expect([room.measureWaits(1), existsSync(join(`${lock}.measure`, "77"))]).toStrictEqual([undefined, false]);
  });

  it("hold a place whose pid, holder or child file cannot be read, however old, and reap it once they can be", async () => {
    for (const name of ["pid", "holder", "child"]) {
      const lock = lockPath();
      place(lock, { pid: "42", holder: JSON.stringify({ pid: 42, started: "s42" }), child: JSON.stringify({ pid: 43, started: "s43" }) });
      chmodSync(join(lock, name), 0o000);
      aged(lock, STALE_MS * 100);
      await at(lock, []).places.reap(lock);
      expect([name, existsSync(lock)]).toStrictEqual([name, true]);
      chmodSync(join(lock, name), 0o600);
      await at(lock, []).places.reap(lock);
      expect([name, existsSync(lock)]).toStrictEqual([name, false]);
    }
  });

  it("make a directory only once", () => {
    const lock = lockPath();
    expect([made(lock), made(lock), made(join(lock, "a", "b"))]).toStrictEqual([true, false, false]);
  });
});

describe("stale and reap", () => {
  it("keep a live holder's place, and remove a dead holder's", async () => {
    const lock = lockPath();
    place(lock, { pid: "42" });
    const { places: live } = at(lock, [42]);
    expect(live.stale(lock)).toBe(false);
    await live.reap(lock);
    expect(existsSync(lock)).toBe(true);
    const { places: dead } = at(lock, []);
    expect(dead.stale(lock)).toBe(true);
    await dead.reap(lock);
    expect([existsSync(lock), existsSync(`${lock}.reap`)]).toStrictEqual([false, false]);
  });

  it("judge a holder that wrote its start time by it, a pid given again freeing its place", async () => {
    const lock = lockPath();
    place(lock, { pid: "42", holder: '{"pid":42,"started":"s42"}' });
    const { places: same } = at(lock, [42], [{ pid: 42, started: "s42" }]);
    expect(same.stale(lock)).toBe(false);
    // The pid lives, but another process holds it now.
    const { places: reused } = at(lock, [42], [{ pid: 42, started: "later" }]);
    expect(reused.stale(lock)).toBe(true);
    await reused.reap(lock);
    expect(existsSync(lock)).toBe(false);
    // A holder file that names another pid than the place's, or is no holder, is read as none: the pid alone judges.
    for (const holder of ['{"pid":43,"started":"s42"}', "{", '{"pid":42}']) {
      place(lock, { pid: "42", holder });
      expect([holder, at(lock, [42]).places.stale(lock), at(lock, []).places.stale(lock)]).toStrictEqual([holder, false, true]);
      remove(lock);
    }
  });

  it("keep a place with no holder until it is older than STALE_MS", () => {
    const lock = lockPath();
    place(lock, {});
    const { places: none } = at(lock, []);
    aged(lock, STALE_MS - 5000);
    expect(none.stale(lock)).toBe(false);
    aged(lock, STALE_MS);
    expect(none.stale(lock)).toBe(false);
    aged(lock, STALE_MS + 1);
    expect(none.stale(lock)).toBe(true);
    aged(lock, STALE_MS + 5000);
    expect(none.stale(lock)).toBe(true);
    expect(none.stale(`${lock}.gone`)).toBe(false);
  });

  it("keep a crashed holder's place while its child lives, said once, and free it when the child is gone", async () => {
    const lock = lockPath();
    const child: Child = { pid: 43, started: "Sun Nov 29 9:05:01 2026" };
    place(lock, { pid: "42", child: JSON.stringify(child) });
    const orphan = at(lock, [], [child]);
    expect([orphan.places.stale(lock), orphan.places.stale(lock)]).toStrictEqual([false, false]);
    await orphan.places.reap(lock);
    expect([existsSync(lock), orphan.said]).toStrictEqual([true, [`${lock} 43`]]);
    const reused = at(lock, [], [{ pid: 43, started: "Mon Nov 30 1:00:00 2026" }]);
    expect(reused.places.stale(lock)).toBe(true);
    await reused.places.reap(lock);
    expect(existsSync(lock)).toBe(false);
  });

  it("remove nothing while a live run holds the reaper, however old; break it once its holder is gone, and reap at the next try", async () => {
    const lock = lockPath();
    const holder: Child = { pid: 7, started: "s7" };
    place(lock, { pid: "42" });
    place(`${lock}.reap`, { holder: JSON.stringify(holder) });
    aged(`${lock}.reap`, STALE_MS * 100);
    await at(lock, [], [holder]).places.reap(lock);
    expect([existsSync(lock), readFileSync(join(`${lock}.reap`, "holder"), "utf8")]).toStrictEqual([true, JSON.stringify(holder)]);
    const { places: gone } = at(lock, []);
    await gone.reap(lock);
    expect([existsSync(lock), existsSync(`${lock}.reap`), entries(dirname(lock)).sort()]).toStrictEqual([true, false, ["lock"]]);
    await gone.reap(lock);
    expect([existsSync(lock), existsSync(`${lock}.reap`)]).toStrictEqual([false, false]);
  });

  it("break a reaper that names no holder once older than STALE_MS, never at STALE_MS, and one whose holder is gone at any age", async () => {
    const lock = lockPath();
    place(lock, { pid: "42" });
    mkdirSync(`${lock}.reap`);
    aged(`${lock}.reap`, STALE_MS);
    await at(lock, []).places.reap(lock);
    expect(existsSync(`${lock}.reap`)).toBe(true);
    aged(`${lock}.reap`, STALE_MS + 1);
    await at(lock, []).places.reap(lock);
    expect(existsSync(`${lock}.reap`)).toBe(false);
    place(`${lock}.reap`, { holder: JSON.stringify({ pid: 8, started: "s8" }) });
    aged(`${lock}.reap`, 0);
    await at(lock, []).places.reap(lock);
    expect(existsSync(`${lock}.reap`)).toBe(false);
  });

  it("leave a reaper alone whose holder cannot be read, however old, and the place it guards", async () => {
    const lock = lockPath();
    place(lock, { pid: "42" });
    // A holder that is a directory: no text, so no run reads it gone.
    mkdirSync(join(`${lock}.reap`, "holder"), { recursive: true });
    aged(`${lock}.reap`, STALE_MS * 100);
    await at(lock, []).places.reap(lock);
    expect([existsSync(join(`${lock}.reap`, "holder")), existsSync(lock)]).toStrictEqual([true, true]);
  });

  it("leave a reaper alone whose holder file cannot be read, however old, and the place it guards", async () => {
    const lock = lockPath();
    const gone = JSON.stringify({ pid: 8, started: "s8" });
    place(lock, { pid: "42" });
    place(`${lock}.reap`, { holder: gone });
    const holder = join(`${lock}.reap`, "holder");
    chmodSync(holder, 0o000);
    aged(`${lock}.reap`, STALE_MS * 100);
    // The emulation first: this user cannot read the file (a root runner could, and the test would prove nothing).
    expect(() => readFileSync(holder)).toThrow(systemError("EACCES", "open", holder));
    await at(lock, []).places.reap(lock);
    const kept = [existsSync(holder), existsSync(lock)];
    chmodSync(holder, 0o600);
    expect([kept, readFileSync(holder, "utf8")]).toStrictEqual([[true, true], gone]);
  });

  it("leave a gone holder's reaper where it is when its name aside is taken, and the place it guards", async () => {
    const lock = lockPath();
    place(lock, { pid: "42" });
    place(`${lock}.reap`, { holder: JSON.stringify({ pid: 8, started: "s8" }) });
    // The name it would set the reaper aside under holds a file: no rename lands over it.
    place(`${lock}.reap.broken.${String(SELF.pid)}`, { kept: "x" });
    await at(lock, []).places.reap(lock);
    expect([readFileSync(join(`${lock}.reap`, "holder"), "utf8"), readFileSync(join(`${lock}.reap.broken.${String(SELF.pid)}`, "kept"), "utf8"), existsSync(lock)]).toStrictEqual([JSON.stringify({ pid: 8, started: "s8" }), "x", true]);
  });

  it("leave a gone holder's reaper where it is when its name aside holds a reaper of another run, both kept", async () => {
    const lock = lockPath();
    place(lock, { pid: "42" });
    const gone = JSON.stringify({ pid: 8, started: "s8" });
    const other = JSON.stringify({ pid: 9, started: "s9" });
    place(`${lock}.reap`, { holder: gone });
    // Only names the lock writes, its holder gone: a removal would succeed, were the rename onto it taken as done.
    place(`${lock}.reap.broken.${String(SELF.pid)}`, { holder: other });
    await at(lock, []).places.reap(lock);
    expect([readFileSync(join(`${lock}.reap`, "holder"), "utf8"), readFileSync(join(`${lock}.reap.broken.${String(SELF.pid)}`, "holder"), "utf8"), existsSync(lock)]).toStrictEqual([gone, other, true]);
  });

  it("touch no reaper for a place that is not stale, not even one whose holder is gone", async () => {
    const lock = lockPath();
    place(lock, { pid: "42" });
    const gone = JSON.stringify({ pid: 8, started: "s8" });
    place(`${lock}.reap`, { holder: gone });
    await at(lock, [42]).places.reap(lock);
    expect([existsSync(lock), readFileSync(join(`${lock}.reap`, "holder"), "utf8"), entries(dirname(lock)).sort()]).toStrictEqual([true, gone, ["lock", "lock.reap"]]);
  });

  it("leave a live run's reaper in place while it reads whether its holder lives", async () => {
    const lock = lockPath();
    const holder: Child = { pid: 7, started: "s7" };
    place(lock, { pid: "42" });
    place(`${lock}.reap`, { holder: JSON.stringify(holder) });
    const seen: boolean[] = [];
    const reaping = places(lock, {
      uid: ME,
      self: SELF,
      now: () => NOW,
      alive: () => false,
      lives: () => {
        seen.push(existsSync(`${lock}.reap`));
        return true;
      },
      seen: () => "lives",
      pause: () => Promise.resolve(),
      orphaned: () => undefined,
    });
    await reaping.reap(lock);
    expect([seen, existsSync(lock), readFileSync(join(`${lock}.reap`, "holder"), "utf8")]).toStrictEqual([[true], true, JSON.stringify(holder)]);
  });

  it("write its name in the reaper for this user alone", async () => {
    const lock = lockPath();
    place(lock, { pid: "42" });
    // The control: a file written here with no mode is readable by others, so the mode read below is the code's own.
    writeFileSync(join(dirname(lock), "plain"), "");
    const modes: number[] = [];
    await at(lock, [], [], () => {
      modes.push(statSync(join(`${lock}.reap`, "holder")).mode & 0o777);
      return Promise.resolve();
    }).places.reap(lock);
    expect([statSync(join(dirname(lock), "plain")).mode & 0o044, modes, existsSync(lock)]).toStrictEqual([0o044, [0o600], false]);
  });

  it("leave a reaper alone that holds a name the lock never writes, put back as it was", async () => {
    const lock = lockPath();
    place(lock, { pid: "42" });
    place(`${lock}.reap`, { note: "mine" });
    aged(`${lock}.reap`, STALE_MS + 5000);
    await at(lock, []).places.reap(lock);
    expect([readFileSync(join(`${lock}.reap`, "note"), "utf8"), entries(dirname(lock)).sort(), existsSync(lock)]).toStrictEqual(["mine", ["lock", "lock.reap"], true]);
  });

  it("name this run in the reaper while it holds it, and give it back when what it does inside throws", async () => {
    const lock = lockPath();
    place(lock, { pid: "42" });
    const named: string[] = [];
    await at(lock, [], [], () => {
      named.push(readFileSync(join(`${lock}.reap`, "holder"), "utf8"));
      return Promise.resolve();
    }).places.reap(lock);
    expect([named, existsSync(`${lock}.reap`)]).toStrictEqual([[JSON.stringify(SELF)], false]);
    place(lock, { pid: "42" });
    await expect(at(lock, [], [], () => Promise.reject(new Error("stopped"))).places.reap(lock)).rejects.toThrow(new Error("stopped"));
    expect([existsSync(`${lock}.reap`), existsSync(lock)]).toStrictEqual([false, true]);
  });

  it("give back nothing when its reaper is gone, broken by another run meanwhile, and make none", async () => {
    const lock = lockPath();
    place(lock, { pid: "42" });
    await at(lock, [], [], () => {
      rmSync(`${lock}.reap`, { recursive: true });
      return Promise.resolve();
    }).places.reap(lock);
    expect([existsSync(`${lock}.reap`), existsSync(`${lock}.reap.release.${String(SELF.pid)}`), existsSync(lock)]).toStrictEqual([false, false, false]);
  });

  it("give back only its own reaper: one another run made in its place meanwhile is kept, with what it holds", async () => {
    const lock = lockPath();
    place(lock, { pid: "42" });
    const other = JSON.stringify({ pid: 77, started: "s77" });
    // Inside the reaper, another run takes it over: its own is moved aside as broken and a new one made, named for 77.
    await at(lock, [], [], () => {
      rmSync(`${lock}.reap`, { recursive: true });
      mkdirSync(`${lock}.reap`);
      writeFileSync(join(`${lock}.reap`, "holder"), other);
      return Promise.resolve();
    }).places.reap(lock);
    expect([readFileSync(join(`${lock}.reap`, "holder"), "utf8"), existsSync(`${lock}.reap.release.${String(SELF.pid)}`)]).toStrictEqual([other, false]);
    // The control: its own reaper, left as it was, is removed.
    rmSync(`${lock}.reap`, { recursive: true });
    place(lock, { pid: "42" });
    await at(lock, []).places.reap(lock);
    expect([existsSync(`${lock}.reap`), existsSync(lock)]).toStrictEqual([false, false]);
  });

  it("never lets a second run break a reaper whose live holder outlasts STALE_MS inside it, so that no place taken meanwhile is removed", async () => {
    const lock = lockPath();
    place(lock, { pid: "42" });
    const first: Child = { pid: 1, started: "s1" };
    const second: Child = { pid: 2, started: "s2" };
    let clock = NOW;
    let thirdTook = false;
    // While the first run is stopped inside the reaper past STALE_MS, the second tries twice, then a third takes the lock if it is free.
    const { places: inside } = at(
      lock,
      [],
      [first, second],
      async () => {
        clock += STALE_MS + 1;
        const { places: other } = at(lock, [], [first, second], () => Promise.resolve(), second, () => clock);
        await other.reap(lock);
        await other.reap(lock);
        if (!existsSync(lock)) {
          place(lock, { pid: "43" });
          thirdTook = true;
        }
      },
      first,
      () => clock,
    );
    await inside.reap(lock);
    expect([thirdTook, existsSync(lock), existsSync(`${lock}.reap`)]).toStrictEqual([false, false, false]);
  });

  it("read the place again inside the reaper: one taken again meanwhile is kept", async () => {
    const lock = lockPath();
    place(lock, { pid: "42" });
    let asked = 0;
    const racing = places(lock, {
      uid: ME,
      self: SELF,
      now: () => NOW,
      // Gone at the first read, alive again at the second: another run took the place in between.
      alive: () => {
        asked += 1;
        return asked > 1;
      },
      lives: () => false,
      seen: () => "lives",
      pause: () => Promise.resolve(),
      orphaned: () => undefined,
    });
    await racing.reap(lock);
    expect([existsSync(lock), existsSync(`${lock}.reap`), asked]).toStrictEqual([true, false, 2]);
  });

  it("pause between the second read and the removal", async () => {
    const lock = lockPath();
    place(lock, { pid: "42" });
    const seen: boolean[] = [];
    await at(lock, [], [], () => {
      seen.push(existsSync(lock));
      return Promise.resolve();
    }).places.reap(lock);
    expect([seen, existsSync(lock)]).toStrictEqual([[true], false]);
  });
});

describe("the waiting room, the slots and the holders", () => {
  it("see no measure while the room does not exist, whatever lives", () => {
    const lock = lockPath();
    const everyone = places(lock, { uid: ME, self: SELF, now: () => NOW, alive: () => true, lives: () => true, seen: () => "lives", pause: () => Promise.resolve(), orphaned: () => undefined });
    expect(everyone.measureWaits(7)).toBe(undefined);
  });

  it("see a live measure other than itself, and remove a gone one's entry", () => {
    const lock = lockPath();
    const { places: room } = at(lock, [7, 8]);
    expect(room.measureWaits(7)).toBe(undefined);
    place(room.room, { "7": "", "9": "" });
    expect([room.measureWaits(7), existsSync(join(room.room, "9")), existsSync(join(room.room, "7"))]).toStrictEqual([undefined, false, true]);
    place(room.room, { "8": "" });
    expect(room.measureWaits(7)).toBe("measure");
  });

  it("remove a waiting mark only once its entry is gone and its pid lives no more, never a live waiting measure's", () => {
    const lock = lockPath();
    const measure: Child = { pid: 8, started: "s8" };
    const room = at(lock, [7, 8, 9], [measure], undefined, SELF, undefined, ME).places;
    place(room.room, { "8": "s8\n", "8.waiting": "", "9.waiting": "", "10.waiting": "", "7.waiting": "" });
    expect(room.measureWaits(7)).toBe("measure");
    // 8 waits (its entry stands), 9 lives between its two writes, 7 is the run's own: kept; 10 left: removed.
    expect(["8", "9", "10", "7"].map((pid) => existsSync(waitingMark(room.room, pid)))).toStrictEqual([true, true, false, true]);
  });

  it("remove a left waiting mark whatever the length of its pid, and never the run's own, even reported gone", () => {
    const lock = lockPath();
    // The run's own pid 7 reported gone: its mark is still its own, kept.
    const room = at(lock, [], [], undefined, SELF, undefined, ME).places;
    // Names the lock never writes, beside them, a mark's name inside each: neither counted nor removed.
    place(room.room, { "4242.waiting": "", "7.waiting": "", "x12.waiting": "", "12.waitingx": "", "012.waiting": "" });
    expect(room.measureWaits(7)).toBe(undefined);
    expect(["4242", "7", "x12", "12", "012"].map((pid) => existsSync(waitingMark(room.room, pid)))).toStrictEqual([false, true, true, false, true]);
    expect(existsSync(join(room.room, "12.waitingx"))).toBe(true);
  });

  it("judge a campaign's reservation by its line alone, never asking whether its pid is stopped, marked or not", () => {
    const lock = lockPath();
    const second = NOW / 1000;
    const line = reservationLine(second - 60, second + 3600, "Mon Dec 7 01:17:29 2026");
    // Its pid known both as it started and by the whole line, and stopped: what a reading of its state would see.
    const room = at(lock, [7, 8], [{ pid: 8, started: "Mon Dec 7 01:17:29 2026" }, { pid: 8, started: line }], undefined, SELF, undefined, ME, [8]);
    place(room.places.room, { "8": `${line}\n`, "8.waiting": "" });
    expect([room.places.measureWaits(7), room.seen]).toStrictEqual(["reservation", []]);
  });

  it("read a waiting measure's entry once a pass, marked or not", () => {
    const lock = lockPath();
    const measure: Child = { pid: 8, started: "s8" };
    const room = at(lock, [7, 8], [measure], undefined, SELF, undefined, ME);
    place(room.places.room, { "8": "s8\n" });
    expect(room.places.measureWaits(7)).toBe("measure");
    writeFileSync(waitingMark(room.places.room, 8), "");
    expect(room.places.measureWaits(7)).toBe("measure");
    expect(room.seen).toStrictEqual([8, 8]);
  });

  it("pass over a waiting measure found stopped, its entry kept, and see it again once it runs; never pass over one that holds its place", () => {
    const lock = lockPath();
    const measure = { pid: 8, started: "s8" };
    const stoppedRoom = at(lock, [7, 8], [measure], undefined, SELF, undefined, ME, [8]).places;
    const runningRoom = at(lock, [7, 8], [measure]).places;
    place(stoppedRoom.room, { "8": "s8\n" });
    // Holding its place: no mark, so seen whatever its state.
    expect([stoppedRoom.measureWaits(7), runningRoom.measureWaits(7)]).toStrictEqual(["measure", "measure"]);
    // Waiting: its mark beside its entry. Stopped, it is passed over and its entry and mark are kept; running, seen.
    writeFileSync(waitingMark(stoppedRoom.room, 8), "");
    expect([stoppedRoom.measureWaits(7), existsSync(join(stoppedRoom.room, "8")), existsSync(waitingMark(stoppedRoom.room, 8)), runningRoom.measureWaits(7)]).toStrictEqual([undefined, true, true, "measure"]);
    // A mark that is no regular file is no mark: the measure is seen.
    rmSync(waitingMark(stoppedRoom.room, 8));
    mkdirSync(waitingMark(stoppedRoom.room, 8));
    expect(stoppedRoom.measureWaits(7)).toBe("measure");
    rmSync(waitingMark(stoppedRoom.room, 8), { recursive: true });
    // Gone: its entry and its mark are removed together.
    writeFileSync(waitingMark(stoppedRoom.room, 8), "");
    writeFileSync(join(stoppedRoom.room, "8"), "earlier\n");
    expect([runningRoom.measureWaits(7), existsSync(join(stoppedRoom.room, "8")), existsSync(waitingMark(stoppedRoom.room, 8))]).toStrictEqual([undefined, false, false]);
  });

  it("judge a measure's entry by the start time it holds, an empty one by its pid, as a shell's mkdir leaves it", () => {
    const lock = lockPath();
    const { places: room } = at(lock, [7, 8], [{ pid: 8, started: "s8" }]);
    place(room.room, { "8": "s8\n" });
    expect(room.measureWaits(7)).toBe("measure");
    // Pid 8 lives, but not the measure that wrote its entry: the entry is removed.
    writeFileSync(join(room.room, "8"), "earlier\n");
    expect([room.measureWaits(7), existsSync(join(room.room, "8"))]).toStrictEqual([undefined, false]);
  });

  // Mutants of a Stryker run: an entry with no text to read (gone since the listing, or a
  // directory) was judged by a start time it does not hold, or threw.
  it("hold a measure's entry it cannot read, never removed for what it might say, and keep a directory under a pid's name as no measure's", () => {
    const lock = lockPath();
    const { places: room } = at(lock, [7]);
    place(room.room, { "8": "" });
    chmodSync(join(room.room, "8"), 0o000);
    mkdirSync(join(room.room, "9"));
    expect([room.measureWaits(7), existsSync(join(room.room, "8")), existsSync(join(room.room, "9"))]).toStrictEqual(["measure", true, true]);
    chmodSync(join(room.room, "8"), 0o600);
  });

  // A campaign's reservation: it holds the door while its end is to come and its pid
  // lives, started when it says; otherwise, or malformed, it is removed.
  it("see a campaign's reservation until its end, its pid alive as it started, and remove it after", () => {
    const lock = lockPath();
    const { places: room } = at(lock, [7, 8, 9], [{ pid: 8, started: "Mon Dec 7 01:17:29 2026" }]);
    const second = NOW / 1000;
    place(room.room, { "8": `${reservationLine(second - 60, second + 1, "Mon Dec 7 01:17:29 2026")}\n` });
    expect([room.measureWaits(7), existsSync(join(room.room, "8"))]).toStrictEqual(["reservation", true]);
    // Its own entry is never its door.
    expect(room.measureWaits(8)).toBe(undefined);
    // At its end: removed, its pid alive.
    writeFileSync(join(room.room, "8"), `${reservationLine(second - 60, second, "Mon Dec 7 01:17:29 2026")}\n`);
    expect([room.measureWaits(7), existsSync(join(room.room, "8"))]).toStrictEqual([undefined, false]);
    // Its pid given again to another process: removed before its end.
    place(room.room, { "8": `${reservationLine(second - 60, second + 3600, "Sun Dec 6 23:00:00 2026")}\n` });
    expect([room.measureWaits(7), existsSync(join(room.room, "8"))]).toStrictEqual([undefined, false]);
    // Its pid gone: removed. Pid 9 lives, but a reservation is judged by its start time, never by its pid alone.
    place(room.room, { "9": `${reservationLine(second - 60, second + 3600, "Mon Dec 7 01:17:29 2026")}\n` });
    expect([room.measureWaits(7), existsSync(join(room.room, "9"))]).toStrictEqual([undefined, false]);
    // Malformed: removed, though its pid lives.
    place(room.room, { "8": "reserved until tomorrow\n" });
    expect([room.measureWaits(7), existsSync(join(room.room, "8"))]).toStrictEqual([undefined, false]);
  });

  it("say a reservation before a measure when both hold, as the reason a run waits", () => {
    const lock = lockPath();
    const { places: room } = at(lock, [7, 8, 9], [{ pid: 9, started: "Mon Dec 7 01:17:29 2026" }]);
    const second = NOW / 1000;
    place(room.room, { "8": "", "9": `${reservationLine(second - 60, second + 60, "Mon Dec 7 01:17:29 2026")}\n` });
    expect(room.measureWaits(7)).toBe("reservation");
    rmSync(join(room.room, "9"));
    expect(room.measureWaits(7)).toBe("measure");
  });

  it("pass over an entry of the room removed by another run between the listing and its look", () => {
    const lock = lockPath();
    let removed = false;
    const room = places(lock, {
      uid: ME,
      self: SELF,
      now: () => NOW,
      // The first entry read removes the other, as a run ending its measure would: whichever the listing gives first.
      alive: (pid) => {
        if (!removed) {
          removed = true;
          rmSync(join(`${lock}.measure`, pid === 8 ? "9" : "8"));
        }
        return true;
      },
      lives: () => false,
      seen: () => "lives",
      pause: () => Promise.resolve(),
      orphaned: () => undefined,
    });
    place(room.room, { "8": "", "9": "" });
    expect([room.measureWaits(7), entries(room.room).length, removed]).toStrictEqual(["measure", 1, true]);
  });

  it("remove a gone measure's entry without a fault when another run removed it first", () => {
    const lock = lockPath();
    const asked: number[] = [];
    const room = places(lock, {
      uid: ME,
      self: SELF,
      now: () => NOW,
      // Read gone, and removed meanwhile by the other run that read it gone too.
      alive: (pid) => {
        asked.push(pid);
        rmSync(join(`${lock}.measure`, String(pid)));
        return false;
      },
      lives: () => false,
      seen: () => "lives",
      pause: () => Promise.resolve(),
      orphaned: () => undefined,
    });
    place(room.room, { "9": "" });
    expect([room.measureWaits(7), existsSync(join(room.room, "9")), asked]).toStrictEqual([undefined, false, [9]]);
  });

  it("tell a held light slot, its stale ones reaped", async () => {
    const lock = lockPath();
    const { places: lights } = at(lock, [5]);
    expect(lights.slots).toStrictEqual([1, 2, 3, 4, 5, 6, 7, 8].map((slot) => `${lock}.light.${String(slot)}`));
    expect(await lights.lightsRun()).toBe(false);
    place(`${lock}.light.2`, { pid: "6" });
    expect([await lights.lightsRun(), existsSync(`${lock}.light.2`)]).toStrictEqual([false, false]);
    place(`${lock}.light.2`, { pid: "5" });
    expect(await lights.lightsRun()).toBe(true);
    // A slot past the two of the default count is seen too: a measure waits for it whatever the count now.
    rmSync(`${lock}.light.2`, { recursive: true });
    place(`${lock}.light.8`, { pid: "5" });
    expect(await lights.lightsRun()).toBe(true);
    rmSync(`${lock}.light.8`, { recursive: true });
  });

  it("tell whether a pid holds the lock or a slot, alive or crashed with its command running, never a stale place", () => {
    const lock = lockPath();
    const { places: held } = at(lock, [4, 5], [{ pid: 9, started: "s9" }]);
    place(`${lock}.light.1`, { pid: "5" });
    place(lock, { pid: "4" });
    // Holder 7 crashed, its command 9 runs; holder 8 crashed, its command gone.
    place(`${lock}.light.2`, { pid: "7", child: '{"pid":9,"started":"s9"}' });
    expect([4, 5, 6, 7].map((pid) => held.holds(pid))).toStrictEqual([true, true, false, true]);
    writeFileSync(join(`${lock}.light.2`, "pid"), "8");
    writeFileSync(join(`${lock}.light.2`, "child"), '{"pid":10,"started":"s10"}');
    expect(held.holds(8)).toBe(false);
  });
});

describe("absent", () => {
  it("is a file system's error of a path not there or under no directory, never another error nor a value that is no Error", () => {
    const coded = (code: string): Error => Object.assign(new Error(code), { code });
    expect([coded("ENOENT"), coded("ENOTDIR")].map(absent)).toStrictEqual([true, true]);
    expect([coded("EACCES"), new Error("ENOENT"), { code: "ENOENT" }, "ENOENT", undefined].map(absent)).toStrictEqual([false, false, false, false, false]);
  });
});

describe("a place's removal", () => {
  it("removes a place of the lock's own names only, each name the lock writes", () => {
    const lock = lockPath();
    place(lock, { pid: "1", command: "x", class: "heavy", holder: "{}", child: "{}" });
    mkdirSync(join(lock, "orphan"));
    expect([PLACE_NAMES, removePlace(lock, ME), existsSync(lock)]).toStrictEqual([["pid", "command", "class", "holder", "child", "orphan"], "removed", false]);
    expect(removePlace(lock, ME)).toBe("gone");
  });

  it("never removes a directory it did not make: a name the lock never writes keeps the place and all it holds", () => {
    for (const foreign of ["keep.txt", "src", ".git"]) {
      const lock = lockPath();
      place(lock, { pid: "1" });
      writeFileSync(join(lock, foreign), "the user's data\n");
      expect([foreign, removePlace(lock, ME)]).toStrictEqual([foreign, { refused: `holds ${foreign}, which the lock never writes` }]);
      expect([readFileSync(join(lock, foreign), "utf8"), readFileSync(join(lock, "pid"), "utf8")]).toStrictEqual(["the user's data\n", "1"]);
    }
  });

  it("refuses a file, a link and an orphan mark that is no empty directory, each left as it was", () => {
    const file = lockPath();
    writeFileSync(file, "notes\n");
    const target = lockPath();
    place(target, { pid: "1" });
    const link = lockPath();
    symlinkSync(target, link);
    const marked = lockPath();
    place(marked, { pid: "1" });
    place(join(marked, "orphan"), { data: "x" });
    expect([removePlace(file, ME), removePlace(link, ME), removePlace(marked, ME)]).toStrictEqual([
      { refused: "is no directory the lock made" },
      { refused: "is no directory the lock made" },
      { refused: "holds orphan, which the lock never writes" },
    ]);
    expect([readFileSync(file, "utf8"), lstatSync(link).isSymbolicLink(), existsSync(join(target, "pid")), existsSync(join(marked, "orphan", "data"))]).toStrictEqual(["notes\n", true, true, true]);
  });

  it("refuses an orphan mark that is a file, or a link to an empty directory, each left as it was", () => {
    const filed = lockPath();
    place(filed, { pid: "1", orphan: "" });
    const linked = lockPath();
    place(linked, { pid: "1" });
    const empty = lockPath();
    mkdirSync(empty);
    symlinkSync(empty, join(linked, "orphan"));
    expect([removePlace(filed, ME), removePlace(linked, ME)]).toStrictEqual([
      { refused: "holds orphan, which the lock never writes" },
      { refused: "holds orphan, which the lock never writes" },
    ]);
    expect([lstatSync(join(filed, "orphan")).isFile(), lstatSync(join(linked, "orphan")).isSymbolicLink(), existsSync(join(filed, "pid")), existsSync(join(linked, "pid")), existsSync(empty)]).toStrictEqual([true, true, true, true, true]);
  });

  it("reaps an old directory holding a user's file at the lock's path never, and says why", async () => {
    const lock = lockPath();
    place(lock, { "keep.txt": "mine" });
    aged(lock, STALE_MS + 1);
    const { places: old } = at(lock, []);
    expect([old.stale(lock), await old.reap(lock), readFileSync(join(lock, "keep.txt"), "utf8"), existsSync(`${lock}.reap`)]).toStrictEqual([true, "holds keep.txt, which the lock never writes", "mine", false]);
  });

  it("removes from the waiting room only entries named by a pid that are regular files, and leaves any other, an empty directory included", () => {
    const lock = lockPath();
    const { places: room } = at(lock, []);
    place(room.room, { "9": "", notes: "x" });
    mkdirSync(join(room.room, "10"));
    place(join(room.room, "11"), { data: "x" });
    symlinkSync(lockPath(), join(room.room, "12"));
    expect([room.measureWaits(7), entries(room.room).sort()]).toStrictEqual([undefined, ["10", "11", "12", "notes"]]);
  });

  it("counts and removes from the waiting room no entry whose name holds a pid among other characters, before or after it", () => {
    const lock = lockPath();
    const { places: room } = at(lock, []);
    place(room.room, { x9: "", "9x": "" });
    expect([room.measureWaits(7), entries(room.room).sort()]).toStrictEqual([undefined, ["9x", "x9"]]);
  });
});

/** This user's id, as the lock reads it. */
const ME = process.getuid?.() ?? -1;

describe("a lock's directory", () => {
  it("is accepted when it is this user's and no one else may write in it", () => {
    const own = dirname(lockPath());
    chmodSync(own, 0o700);
    const open = dirname(lockPath());
    chmodSync(open, 0o755);
    const linked = join(dirname(lockPath()), "via");
    symlinkSync(own, linked);
    expect([lockParentProblem(join(own, "lock"), ME, []), lockParentProblem(join(open, "lock"), ME, []), lockParentProblem(join(linked, "lock"), ME, [])]).toStrictEqual([undefined, undefined, undefined]);
  });

  it("is accepted in a shared directory a policy names only when it is the system's sticky one, and refused there by any other policy", () => {
    const open = dirname(lockPath());
    chmodSync(open, 0o777);
    const tmp = realpathSync("/tmp");
    expect([lockParentProblem("/tmp/x.lock", ME, [tmp]), lockParentProblem("/tmp/x.lock", ME, []), lockParentProblem("/tmp/x.lock", ME, ["/tmp"]), lockParentProblem(join(open, "lock"), ME, [open])]).toStrictEqual([
      undefined,
      `its directory ${tmp} is owned by another user`,
      `its directory ${tmp} is owned by another user`,
      `its directory ${open} is writable by others`,
    ]);
  });

  it("is accepted in a shared directory only when the system owns it and it is sticky: this user's sticky one and the system's plain one refused", () => {
    const sticky = dirname(lockPath());
    chmodSync(sticky, 0o1777);
    // The control: /usr is the system's own directory, no link, and not sticky.
    const usr = lstatSync("/usr");
    expect([usr.isSymbolicLink(), usr.uid, usr.mode & 0o1000, statSync(sticky).mode & 0o1777]).toStrictEqual([false, 0, 0, 0o1777]);
    expect([lockParentProblem(join(sticky, "lock"), ME, [sticky]), lockParentProblem("/usr/x.lock", ME, ["/usr"])]).toStrictEqual([`its directory ${sticky} is writable by others`, "its directory /usr is owned by another user"]);
    chmodSync(sticky, 0o700);
  });

  it("is refused in the system's shared sticky directory, where another account could make the lock's name first", () => {
    // The control: /tmp is a link the system owns to a sticky directory the system owns, writable by every account.
    expect([lstatSync("/tmp").isSymbolicLink(), statSync("/tmp").uid, statSync("/tmp").mode & 0o1777]).toStrictEqual([true, 0, 0o1777]);
    expect(lockParentProblem("/tmp/x.lock", ME, [])).toBe(`its directory ${realpathSync("/tmp")} is owned by another user`);
  });

  it("is refused when others may write in it and it is not the system's sticky one, each mode", () => {
    for (const mode of [0o777, 0o1777, 0o775, 0o757, 0o722]) {
      const dir = dirname(lockPath());
      chmodSync(dir, mode);
      expect([mode, lockParentProblem(join(dir, "lock"), ME, [])]).toStrictEqual([mode, `its directory ${dir} is writable by others`]);
      chmodSync(dir, 0o700);
    }
  });

  it("is refused when another user owns it, or a link to it, and when it is a file or missing", () => {
    const dir = dirname(lockPath());
    const linked = join(dirname(lockPath()), "via");
    symlinkSync(dir, linked);
    const file = lockPath();
    writeFileSync(file, "");
    expect([
      lockParentProblem(join(dir, "lock"), ME + 1, []),
      lockParentProblem(join(linked, "lock"), ME + 1, []),
      lockParentProblem(join(file, "lock"), ME, []),
      lockParentProblem(join(dir, "missing", "lock"), ME, []),
    ]).toStrictEqual([
      `its directory ${dir} is owned by another user`,
      `its directory ${linked} is a link another user owns`,
      `its directory ${file} is no directory`,
      `its directory ${join(dir, "missing")} does not exist`,
    ]);
  });

  it("is refused at the end of a chain of links longer than eight", () => {
    const base = dirname(lockPath());
    let end = base;
    for (let hop = 0; hop < 9; hop += 1) {
      const next = join(base, `l${String(hop)}`);
      symlinkSync(end, next);
      end = next;
    }
    expect([lockParentProblem(join(join(base, "l7"), "lock"), ME, []), lockParentProblem(join(end, "lock"), ME, [])]).toStrictEqual([undefined, `its directory ${end} is a chain of links longer than 8`]);
  });
});

describe("the lock's places, made and owned", () => {
  it("are made for this user alone, and a place another user owns is never removed", () => {
    const lock = lockPath();
    expect([made(lock), statSync(lock).mode & 0o777]).toStrictEqual([true, 0o700]);
    writeFileSync(join(lock, "pid"), "1");
    expect([removePlace(lock, ME + 1), existsSync(join(lock, "pid")), removePlace(lock, ME)]).toStrictEqual([{ refused: "is owned by another user" }, true, "removed"]);
  });

  it("say the first of them that is no directory this user owns: a link planted at its path, its target kept", () => {
    const lock = lockPath();
    const { places: own } = at(lock, []);
    expect(own.unowned()).toBe(undefined);
    const target = dirname(lockPath());
    writeFileSync(join(target, "keep.txt"), "mine");
    symlinkSync(target, own.room);
    expect([own.unowned(), readFileSync(join(target, "keep.txt"), "utf8")]).toStrictEqual([{ place: own.room, refused: "is no directory the lock made" }, "mine"]);
  });

  it("say a directory at its path that another user owns", () => {
    const lock = lockPath();
    mkdirSync(lock, { recursive: true });
    const { places: theirs } = at(lock, [], [], undefined, SELF, () => NOW, ME + 1);
    expect(theirs.unowned()).toStrictEqual({ place: lock, refused: "is owned by another user" });
  });
});


describe("a place whose pid file is no pid", () => {
  it("is held while the holder it names by its start time lives, however old, and judged by its age once it is gone", () => {
    const lock = lockPath();
    for (const pid of ["12a", "-1", "0", "4 2", "0x2a"]) {
      place(lock, { pid, holder: '{"pid":42,"started":"s42"}' });
      aged(lock, STALE_MS + 5000);
      // The control first: holderOf reads none from it, so that the rule below is the one judging.
      expect([pid, holderOf(lock), at(lock, [42], [{ pid: 42, started: "s42" }]).places.stale(lock), at(lock, []).places.stale(lock)]).toStrictEqual([pid, undefined, false, true]);
      aged(lock, STALE_MS - 5000);
      expect([pid, at(lock, []).places.stale(lock)]).toStrictEqual([pid, false]);
      remove(lock);
    }
  });
});

describe("a directory of the user's own (the store, the waiting room)", () => {
  it("is accepted when it is this user's directory and no one else may write in it", () => {
    const dir = dirname(lockPath());
    for (const mode of [0o700, 0o755, 0o750]) {
      chmodSync(dir, mode);
      expect([mode, ownDirectoryProblem(dir, ME)]).toStrictEqual([mode, undefined]);
    }
    chmodSync(dir, 0o700);
  });

  it("is refused when others may write in it, when another user owns it, when it is a link, a file or missing", () => {
    const dir = dirname(lockPath());
    for (const mode of [0o777, 0o1777, 0o775, 0o722]) {
      chmodSync(dir, mode);
      expect([mode, ownDirectoryProblem(dir, ME)]).toStrictEqual([mode, `${dir} is writable by others`]);
    }
    chmodSync(dir, 0o700);
    const linked = join(dirname(lockPath()), "via");
    symlinkSync(dir, linked);
    const file = join(dirname(lockPath()), "f");
    writeFileSync(file, "");
    expect([ownDirectoryProblem(dir, ME + 1), ownDirectoryProblem(linked, ME), ownDirectoryProblem(file, ME), ownDirectoryProblem(join(dir, "none"), ME)]).toStrictEqual([
      `${dir} is owned by another user`,
      `${linked} is no directory of its own (a link, or another kind of file)`,
      `${file} is no directory of its own (a link, or another kind of file)`,
      `${join(dir, "none")} does not exist`,
    ]);
  });
});
