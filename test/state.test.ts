import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Ticket } from "../src/lock/admission.ts";
import type { Grant, UsedGrant } from "../src/lock/grant-records.ts";
import { StateError, directoryState, jsonEntries, parseTicket, validId } from "../src/lock/state.ts";
import { pidMost } from "../src/lock/child.ts";
import { systemError } from "./system-error.ts";

/** What `run` throws, as `String(error)` gives it, and whether it is a StateError. */
function thrown(run: () => unknown): readonly [string, boolean] {
  try {
    run();
  } catch (error) {
    return [String(error), error instanceof StateError];
  }
  return ["nothing thrown", false];
}

/** The directories made by the tests, removed after each. */
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A fresh, empty store directory. */
function root(): string {
  const dir = mkdtempSync(join(tmpdir(), "lock-state-"));
  made.push(dir);
  return dir;
}

/** A ticket of `id`, every field differing from a default. */
function ticket(id: string): Ticket {
  return { id, session: "s1", runClass: "heavy", enqueuedAt: 4242, waiter: { host: "h1", pid: 41, started: "Sun Nov 29 9:05:01 2026" } };
}

/** A clock that returns `times` in turn, and its last one after; `effects` run at the call of their index. */
function scripted(times: readonly number[], effects: ReadonlyMap<number, () => void> = new Map()): () => number {
  let call = 0;
  return () => {
    const index = call;
    call += 1;
    effects.get(index)?.();
    return times[Math.min(index, times.length - 1)] ?? 0;
  };
}

/** Writes a mutex directory as another holder would, expiring at `expires`, the directory made at `madeMs` by the tests' clocks. */
/**
 * A mutex the store did not write, holding `expires`, its directory made within the millisecond `madeMs`: a quarter of
 * one into it, since a time given in seconds is stored with a float's error (1.001 s reads back as 1000.999 ms).
 */
function foreignMutex(dir: string, expires: string, madeMs = 0): void {
  mkdirSync(join(dir, "mutex"));
  writeFileSync(join(dir, "mutex", "expires"), expires);
  utimesSync(join(dir, "mutex"), (madeMs + 0.25) / 1000, (madeMs + 0.25) / 1000);
}

describe("jsonEntries", () => {
  // Mutants of a Stryker run: the filter and the sort removed, and the suffix emptied, survived,
  // since every listing the store's tests make is already sorted and holds only *.json files.
  it("keeps only the store's *.json files, sorted whatever order the listing gives", () => {
    expect(jsonEntries(["c.json", "a.json.tmp", "b.json", "json", "a.json", ".json.x"])).toStrictEqual(["a.json", "b.json", "c.json"]);
    expect(jsonEntries([])).toStrictEqual([]);
  });
});

describe("validId", () => {
  it("accepts a plain file name up to 128 characters and refuses every other", () => {
    expect(["a", "run-1.x_2", "x".repeat(128)].filter((id) => !validId(id))).toStrictEqual([]);
    expect(["", ".", "..", "x".repeat(129), "a/b", "a b", "é"].filter((id) => validId(id))).toStrictEqual([]);
  });
});

describe("parseTicket", () => {
  it("take back exactly what was written", () => {
    expect(parseTicket(JSON.parse(JSON.stringify(ticket("t1"))))).toStrictEqual(ticket("t1"));
    for (const runClass of ["light", "heavy", "measure"] as const) {
      const edge: Ticket = { ...ticket("edge"), runClass, enqueuedAt: 0, waiter: { host: "h", pid: 1, started: "x" } };
      expect(parseTicket(JSON.parse(JSON.stringify(edge)))).toStrictEqual(edge);
    }
    const granted: Ticket = { ...ticket("t2"), first: "grant-1" };
    expect(parseTicket(JSON.parse(JSON.stringify(granted)))).toStrictEqual(granted);
    // A priority at either end of its range reads back as written.
    const charges = [0, 100].map((priority) => ({ ...ticket("t4"), priority }));
    expect(charges.map((one) => parseTicket(JSON.parse(JSON.stringify(one))))).toStrictEqual(charges);
    // A ticket not ready reads back as written.
    expect(parseTicket(JSON.parse(JSON.stringify({ ...ticket("t5"), ready: false })))).toStrictEqual({ ...ticket("t5"), ready: false });
  });

  it("takes back a ticket an earlier version wrote with its declaration, leaving out the field it does not know", () => {
    const earlier = { ...ticket("t3"), declared: { cores: 1, memoryMiB: 0, minutes: 0 } };
    expect(parseTicket(JSON.parse(JSON.stringify(earlier)))).toStrictEqual(ticket("t3"));
  });

  it("name what is missing or wrong, field by field", () => {
    const good = ticket("t1");
    const cases: readonly (readonly [unknown, string])[] = [
      [null, "not an object"],
      [[good], "not an object"],
      ["ticket", "not an object"],
      [5, "not an object"],
      [true, "not an object"],
      [undefined, "not an object"],
      [{ ...good, id: "a/b" }, "no valid id"],
      [{ ...good, id: 7 }, "no valid id"],
      [{ ...good, session: "" }, "no session"],
      [{ ...good, session: 1 }, "no session"],
      [{ ...good, runClass: "huge" }, "no run class"],
      [{ ...good, enqueuedAt: -1 }, "no arrival time"],
      [{ ...good, enqueuedAt: "4242" }, "no arrival time"],
      [{ ...good, waiter: null }, "no valid waiter"],
      [{ ...good, waiter: { ...good.waiter, host: "" } }, "no valid waiter"],
      [{ ...good, waiter: { ...good.waiter, host: 3 } }, "no valid waiter"],
      [{ ...good, waiter: { ...good.waiter, pid: 0 } }, "no valid waiter"],
      [{ ...good, waiter: { ...good.waiter, pid: 1.5 } }, "no valid waiter"],
      // Above macOS's largest pid (99999), which no process has and its ps refuses: a ticket naming one would hold the queue for good.
      [{ ...good, waiter: { ...good.waiter, pid: 100_000 } }, "no valid waiter"],
      [{ ...good, waiter: { ...good.waiter, pid: 2 ** 31 } }, "no valid waiter"],
      [{ ...good, waiter: { ...good.waiter, pid: "41" } }, "no valid waiter"],
      [{ ...good, waiter: { ...good.waiter, started: "" } }, "no valid waiter"],
      [{ ...good, waiter: { ...good.waiter, started: 9 } }, "no valid waiter"],
      [{ ...good, first: "" }, "no valid grant"],
      [{ ...good, first: "a/b" }, "no valid grant"],
      [{ ...good, first: 1 }, "no valid grant"],
      [{ ...good, first: null }, "no valid grant"],
      [{ ...good, gpu: false }, "no valid GPU mark"],
      [{ ...good, gpu: "yes" }, "no valid GPU mark"],
      [{ ...good, gpu: 1 }, "no valid GPU mark"],
      [{ ...good, ready: true }, "no valid readiness"],
      [{ ...good, ready: "no" }, "no valid readiness"],
      [{ ...good, ready: 0 }, "no valid readiness"],
      [{ ...good, priority: -1 }, "no valid priority"],
      [{ ...good, priority: 101 }, "no valid priority"],
      [{ ...good, priority: 1.5 }, "no valid priority"],
      [{ ...good, priority: "80" }, "no valid priority"],
      [{ ...good, priority: null }, "no valid priority"],
      [{ ...good, priority: Number.NaN }, "no valid priority"],
      [{ ...good, gpu: null }, "no valid GPU mark"],
    ];
    expect(cases.map(([value]) => parseTicket(value))).toStrictEqual(cases.map(([, reason]) => reason));
    expect(parseTicket({ ...good, gpu: true })).toStrictEqual({ ...good, gpu: true });
    expect(parseTicket({ ...good, waiter: { ...good.waiter, pid: 99_999 } })).toStrictEqual({ ...good, waiter: { ...good.waiter, pid: 99_999 } });
    // On Linux, whose pids go up to the kernel's limit, a waiter above macOS's largest is valid, and one past the limit is none.
    const linux = pidMost("linux");
    expect([100_000, 4_194_303, 4_194_304].map((pid) => parseTicket({ ...good, waiter: { ...good.waiter, pid } }, linux))).toStrictEqual([
      { ...good, waiter: { ...good.waiter, pid: 100_000 } },
      { ...good, waiter: { ...good.waiter, pid: 4_194_303 } },
      "no valid waiter",
    ]);
  });
});

describe("directoryState", () => {
  it("writes each ticket with the declaration of the shared format: one core, no memory, no time", () => {
    const dir = root();
    directoryState(dir, () => 0, 1000).change((_snapshot, edit) => {
      edit.enqueue({ ...ticket("t1"), first: "g1", gpu: true });
    });
    const written: unknown = JSON.parse(readFileSync(join(dir, "queue", "t1.json"), "utf8"));
    expect(written).toStrictEqual({ ...ticket("t1"), first: "g1", gpu: true, declared: { cores: 1, memoryMiB: 0, minutes: 0 } });
  });

  it("reads a ticket that declares other needs as the same ticket, the declaration left out", () => {
    const dir = root();
    mkdirSync(join(dir, "queue"));
    writeFileSync(join(dir, "queue", "t1.json"), JSON.stringify({ ...ticket("t1"), declared: { cores: 4, memoryMiB: 2048, minutes: 30 } }));
    expect(directoryState(dir, () => 0, 1000).queued()).toStrictEqual([ticket("t1")]);
  });

  it("reads the queue without its mutex, a held one included, in the order of its files, leaving out a file that does not parse", () => {
    const dir = root();
    const state = directoryState(dir, () => 0, 1000);
    expect(state.queued()).toStrictEqual([]);
    state.change((_snapshot, edit) => {
      edit.enqueue(ticket("t2"));
      edit.enqueue(ticket("t1"));
    });
    writeFileSync(join(dir, "queue", "bad.json"), "{");
    writeFileSync(join(dir, "queue", "t3.json.tmp"), JSON.stringify(ticket("t3")));
    foreignMutex(dir, "1000 other");
    expect([state.queued(), existsSync(join(dir, "mutex")), state.change(() => "changed")]).toStrictEqual([[ticket("t1"), ticket("t2")], true, undefined]);
  });

  it("keeps tickets across stores of the same directory, and releases each by its id alone", () => {
    const dir = root();
    directoryState(dir, scripted([1]), 1000).change((_snapshot, edit) => {
      edit.enqueue(ticket("t2"));
      edit.enqueue(ticket("t1"));
    });
    const other = directoryState(dir, scripted([2]), 1000);
    expect(other.change((snapshot) => [...snapshot.queue].sort((first, second) => (first.id < second.id ? -1 : 1)))).toStrictEqual([ticket("t1"), ticket("t2")]);
    other.change((_snapshot, edit) => {
      edit.release("t1");
    });
    expect(other.change((snapshot) => snapshot)).toStrictEqual({ queue: [ticket("t2")], grants: [], used: [], refused: [] });
    other.change((_snapshot, edit) => {
      edit.release("t2");
    });
    expect(other.change((snapshot) => snapshot)).toStrictEqual({ queue: [], grants: [], used: [], refused: [] });
  });

  it("keeps grants across stores, a grant used turning into its record, and drops each kind by its id alone", () => {
    const dir = root();
    const grant: Grant = { id: "grant-1", checkout: "/work/m/one", madeAt: 100, expiresAt: 200, by: "operator" };
    const other: Grant = { ...grant, id: "grant-2" };
    const state = directoryState(dir, () => 0, 1000);
    state.change((_snapshot, edit) => {
      edit.grant(grant);
      edit.grant(other);
    });
    const again = directoryState(dir, () => 0, 1000);
    expect(again.change((snapshot) => [...snapshot.grants].sort((first, second) => (first.id < second.id ? -1 : 1)))).toStrictEqual([grant, other]);
    const used: UsedGrant = { grant, usedAt: 150, ticket: "t1" };
    again.change((_snapshot, edit) => {
      edit.use(used);
    });
    expect(again.change((snapshot) => [snapshot.grants, snapshot.used])).toStrictEqual([[other], [used]]);
    again.change((_snapshot, edit) => {
      edit.dropGrant("grant-2");
      edit.dropUsed("grant-1");
    });
    expect(again.change((snapshot) => [snapshot.grants, snapshot.used])).toStrictEqual([[], []]);
    expect([readdirSync(join(dir, "grants")), readdirSync(join(dir, "grants-used"))]).toStrictEqual([[], []]);
    // A second run dropping the same files (two breakers of a stale mutex) finds them gone, without an error.
    expect(again.change((_snapshot, edit) => {
      edit.dropGrant("grant-2");
      edit.dropUsed("grant-1");
      return "dropped again";
    })).toBe("dropped again");
    // Using a grant whose file is gone throws: the claim that read it is suspect.
    expect(thrown(() => again.change((_snapshot, edit) => {
      edit.use({ grant: other, usedAt: 150, ticket: "t2" });
    }))).toStrictEqual([`Error: ENOENT: no such file or directory, lstat '${join(dir, "grants", "grant-2.json")}'`, false]);
  });

  it("refuses a grant file it does not write by its name alone, or a grant's id that is no file name", () => {
    const dir = root();
    const state = directoryState(dir, () => 0, 1000);
    const good = { id: "grant-1", checkout: "/c", madeAt: 1, expiresAt: 2, by: "m" };
    writeFileSync(join(dir, "grants", "grant-1.json"), JSON.stringify(good));
    writeFileSync(join(dir, "grants", "bad.json"), '{"id": "bad"}');
    writeFileSync(join(dir, "grants-used", "bad.json"), "{");
    expect(state.change((snapshot) => [snapshot.grants, snapshot.used, snapshot.refused])).toStrictEqual([
      [good],
      [],
      [
        { file: join(dir, "grants", "bad.json"), reason: "no absolute checkout" },
        { file: join(dir, "grants-used", "bad.json"), reason: "not JSON" },
      ],
    ]);
    rmSync(join(dir, "grants", "grant-1.json"));
    rmSync(join(dir, "grants", "bad.json"));
    rmSync(join(dir, "grants-used", "bad.json"));
    expect(thrown(() => state.change((_snapshot, edit) => {
      edit.dropGrant("../x");
    }))).toStrictEqual([`StateError: ${join(dir, "grants")}: refused id "../x"`, true]);
    expect(thrown(() => state.change((_snapshot, edit) => {
      edit.dropUsed("../x");
    }))).toStrictEqual([`StateError: ${join(dir, "grants-used")}: refused id "../x"`, true]);
  });

  it("appends each event to the log, stamped with the clock", () => {
    const dir = root();
    const state = directoryState(dir, scripted([10, 20, 30, 40, 50, 60]), 1000);
    state.change((_snapshot, edit) => {
      edit.log({ event: "take", id: "t1" });
    });
    state.change((_snapshot, edit) => {
      edit.log({ event: "release", id: "t1" });
    });
    const lines = readFileSync(join(dir, "log.jsonl"), "utf8").split("\n");
    expect(lines).toStrictEqual(['{"at":20,"event":"take","id":"t1"}', '{"at":40,"event":"release","id":"t1"}', ""]);
  });

  it("appends an event to the log without its mutex, a held one included, stamped with the clock, one whole line each", () => {
    const dir = root();
    const state = directoryState(dir, scripted([70, 80]), 1000);
    foreignMutex(dir, "1000 other");
    state.append({ event: "ended", id: "t1" });
    state.append({ event: "ended", id: "t2" });
    expect(readFileSync(join(dir, "log.jsonl"), "utf8")).toBe('{"at":70,"event":"ended","id":"t1"}\n{"at":80,"event":"ended","id":"t2"}\n');
    rmSync(join(dir, "log.jsonl"));
    mkdirSync(join(dir, "log.jsonl"));
    expect(() => {
      state.append({ event: "lost" });
    }).toThrow(systemError("EISDIR", "open", join(dir, "log.jsonl")));
  });

  it("writes its log and its mutex for this user alone", () => {
    const dir = root();
    const mask = process.umask(0o022);
    try {
      // The emulation first: a file written with no mode is readable by others under this mask.
      writeFileSync(join(dir, "control"), "");
      expect(statSync(join(dir, "control")).mode & 0o777).toBe(0o644);
      const store = directoryState(join(dir, "store"), () => 1000, 10_000);
      store.append({ event: "x" });
      const mutexMode = store.change(() => statSync(join(dir, "store", "mutex")).mode & 0o777);
      expect([statSync(join(dir, "store", "log.jsonl")).mode & 0o777, mutexMode]).toStrictEqual([0o600, 0o700]);
    } finally {
      process.umask(mask);
    }
  });

  it("closes the file of its mutex's time, leaving no file open after a change", () => {
    const store = directoryState(root(), () => 1000, 10_000);
    const open = (): number => readdirSync("/dev/fd").length;
    const before = open();
    expect([store.change(() => "changed"), store.change(() => "again"), open()]).toStrictEqual(["changed", "again", before]);
  });

  it("throws the write's own refusal when its mutex was removed before its cleanup, never the removal's", () => {
    const dir = root();
    const full = systemError("ENOSPC", "write");
    const store = directoryState(dir, () => 1000, 10_000, () => {
      // Another cleaner removed the store's own mutex as its time was written, then the disk filled.
      for (const name of readdirSync(dir).filter((one) => one.startsWith("mutex."))) {
        rmSync(join(dir, name), { recursive: true });
      }
      throw full;
    });
    expect(() => store.change(() => true)).toThrow(full);
    expect(readdirSync(dir).sort()).toStrictEqual(["grants", "grants-used", "queue"]);
  });

  it("releases a ticket already gone as done, so that a run whose ticket another released leaves at once", () => {
    const dir = root();
    const store = directoryState(dir, () => 1000, 10_000);
    expect([
      store.change((_snapshot, edit) => {
        edit.release("absent");
        return true;
      }),
      readdirSync(join(dir, "queue")),
    ]).toStrictEqual([true, []]);
  });

  it("leaves no mutex and no temporary file behind a change, a failing one included", () => {
    const dir = root();
    const state = directoryState(dir, scripted([1]), 1000);
    state.change((_snapshot, edit) => {
      edit.enqueue(ticket("t1"));
    });
    expect(() => {
      state.change(() => {
        throw new Error("the change failed");
      });
    }).toThrow(new Error("the change failed"));
    expect(readdirSync(dir).sort()).toStrictEqual(["grants", "grants-used", "queue"]);
    expect(readdirSync(join(dir, "queue"))).toStrictEqual(["t1.json"]);
  });

  it("refuses a change while the mutex is held, inside a change too", () => {
    const dir = root();
    const state = directoryState(dir, scripted([1]), 1000);
    expect(state.change(() => state.change(() => "nested"))).toBeUndefined();
    foreignMutex(dir, "1001 other");
    expect(state.change(() => "held")).toBeUndefined();
    expect(readFileSync(join(dir, "mutex", "expires"), "utf8")).toBe("1001 other");
    expect(readdirSync(dir).sort()).toStrictEqual(["grants", "grants-used", "mutex", "queue"]);
  });

  it("breaks a mutex at its expiry exactly; one it cannot read at its directory's time and the mutex's span, exactly", () => {
    const dir = root();
    foreignMutex(dir, "100 dead");
    expect(directoryState(dir, scripted([99]), 1000).change(() => "before")).toBeUndefined();
    expect(directoryState(dir, scripted([100]), 1000).change(() => "broken")).toBe("broken");
    expect(readdirSync(dir).sort()).toStrictEqual(["grants", "grants-used", "queue"]);
    // An empty time, as a power loss leaves it (the time is not flushed to the disk), and a foreign one: by the
    // directory's age, so that neither holds the store past it.
    for (const unreadable of ["", "soon other"]) {
      rmSync(join(dir, "mutex"), { recursive: true, force: true });
      foreignMutex(dir, unreadable, 50_000);
      expect(Math.floor(statSync(join(dir, "mutex")).mtimeMs)).toBe(50_000);
      expect([unreadable, directoryState(dir, scripted([50_999]), 1000).change(() => "broken"), directoryState(dir, scripted([51_000]), 1000).change(() => "broken")]).toStrictEqual([unreadable, undefined, "broken"]);
    }
  });

  it("never judges a mutex made after its clock's reading: one made again during the check is never set aside", () => {
    const dir = root();
    // A live mutex whose time cannot be read, made at 4500: held until 5500, so not stale at 5000.
    foreignMutex(dir, "", 4500);
    let reads = 0;
    // The clock's second read is the stale check's: there the mutex is released and made again, a millisecond after
    // the clock's reading. Judged by what it read before the clock (the live one), the check sets nothing aside, so
    // the new one's holder can release it; judged by the new one's directory, it would read as made ahead of the clock.
    const clock = (): number => {
      reads += 1;
      if (reads === 2) {
        rmSync(join(dir, "mutex"), { recursive: true });
        foreignMutex(dir, "", 5001);
      }
      return 5000;
    };
    expect([directoryState(dir, clock, 1000).change(() => "taken"), reads]).toStrictEqual([undefined, 2]);
    expect([readdirSync(dir).sort(), Math.floor(statSync(join(dir, "mutex")).mtimeMs)]).toStrictEqual([["grants", "grants-used", "mutex", "queue"], 5001]);
  });

  it("breaks at once a mutex whose time is further ahead than the mutex's span, as a clock stepped back leaves it", () => {
    const dir = root();
    foreignMutex(dir, "2000 ahead", 1000);
    expect(directoryState(dir, scripted([1000]), 1000).change(() => "broken")).toBeUndefined();
    rmSync(join(dir, "mutex"), { recursive: true, force: true });
    foreignMutex(dir, "2001 ahead", 1000);
    expect(directoryState(dir, scripted([1000]), 1000).change(() => "broken")).toBe("broken");
    // The same of a time read from the directory: one made in the clock's future.
    rmSync(join(dir, "mutex"), { recursive: true, force: true });
    foreignMutex(dir, "", 1000);
    expect(directoryState(dir, scripted([1000]), 1000).change(() => "broken")).toBeUndefined();
    rmSync(join(dir, "mutex"), { recursive: true, force: true });
    foreignMutex(dir, "", 1001);
    expect(directoryState(dir, scripted([1000]), 1000).change(() => "broken")).toBe("broken");
    // A directory made within the clock's own millisecond is not ahead of it: the file system keeps fractions of one.
    rmSync(join(dir, "mutex"), { recursive: true, force: true });
    foreignMutex(dir, "", 1000.5);
    const madeMs = statSync(join(dir, "mutex")).mtimeMs;
    expect([Math.floor(madeMs), madeMs > 1000, directoryState(dir, scripted([1000]), 1000).change(() => "broken")]).toStrictEqual([1000, true, undefined]);
  });

  it("leaves the store as it was when its mutex cannot be written, and throws what the file system threw", () => {
    const dir = root();
    const state = directoryState(dir, () => 1, 1000, () => {
      throw new Error("ENOSPC: no space left on device, write");
    });
    const before = readdirSync(dir).sort();
    expect(() => state.change(() => "changed")).toThrow(new Error("ENOSPC: no space left on device, write"));
    expect(readdirSync(dir).sort()).toStrictEqual(before);
  });

  it("writes its mutex's time before it places it, once a change, its whole time and token", () => {
    const dir = root();
    const written: string[] = [];
    const state = directoryState(dir, () => 1, 1000, (fd, text) => {
      written.push(text);
      expect(readdirSync(dir).filter((name) => name === "mutex")).toStrictEqual([]);
      writeSync(fd, text);
    });
    expect([state.change(() => "one"), state.change(() => "two"), written.map((text) => text.split(" ")[0])]).toStrictEqual(["one", "two", ["1001", "1001"]]);
  });

  it("holds its mutex until its own time, set ahead of its clock, against another store", () => {
    const dir = root();
    const late = directoryState(dir, scripted([1000]), 1000);
    expect(directoryState(dir, scripted([1]), 1000).change(() => late.change(() => "broke a fresh mutex"))).toBeUndefined();
    expect(directoryState(dir, scripted([1]), 1000).change(() => directoryState(dir, scripted([1001]), 1000).change(() => "broke it at its time"))).toBe("broke it at its time");
  });

  it("reads a mutex's time only from the whole line it writes, any other text by its directory's time", () => {
    const dir = root();
    // Read as 100, each would be broken at 200; by its directory's time, made at 150, it is held until 1150.
    for (const written of ["x100 dead", "100 dead extra", "100", " 100 dead"]) {
      rmSync(join(dir, "mutex"), { recursive: true, force: true });
      foreignMutex(dir, written, 150);
      expect([written, directoryState(dir, scripted([200]), 1000).change(() => "broken")]).toStrictEqual([written, undefined]);
    }
  });

  it("gives back a stale mutex that cannot be read once renamed", () => {
    const dir = root();
    foreignMutex(dir, "100 dead");
    // The clock's second read comes after the stale time was read, before the rename: the holder spoils it there.
    const spoiled = new Map([
      [
        1,
        () => {
          writeFileSync(join(dir, "mutex", "expires"), "garbage");
        },
      ],
    ]);
    expect(directoryState(dir, scripted([0, 100, 100], spoiled), 1000).change(() => "taken")).toBeUndefined();
    expect(readFileSync(join(dir, "mutex", "expires"), "utf8")).toBe("garbage");
  });

  it("releases only its own mutex, never one that replaced it", () => {
    const dir = root();
    const state = directoryState(dir, scripted([1]), 1000);
    state.change(() => {
      writeFileSync(join(dir, "mutex", "expires"), "5000 other");
    });
    expect(readFileSync(join(dir, "mutex", "expires"), "utf8")).toBe("5000 other");
    expect(readdirSync(dir).toSorted()).toStrictEqual(["grants", "grants-used", "mutex", "queue"]);
  });

  it("gives its mutex back leaving nothing behind it, never removing it in place", () => {
    const dir = root();
    const state = directoryState(dir, scripted([1]), 1000);
    expect(state.change(() => "done")).toBe("done");
    expect(readdirSync(dir).toSorted()).toStrictEqual(["grants", "grants-used", "queue"]);
  });

  it("ends a change whose mutex is gone (broken, and its breaker done) without an error, and takes the next", () => {
    const dir = root();
    const state = directoryState(dir, scripted([1]), 1000);
    expect(
      state.change(() => {
        rmSync(join(dir, "mutex"), { recursive: true, force: true });
        return "done";
      }),
    ).toBe("done");
    expect(state.change(() => "next")).toBe("next");
  });

  it("gives back a fresh mutex that replaced the stale one before its rename", () => {
    // Calls of the clock: the token, the stale check (100: expired), the check after the rename (99).
    const dir = root();
    foreignMutex(dir, "100 dead");
    expect(directoryState(dir, scripted([0, 100, 99]), 1000).change(() => "taken")).toBeUndefined();
    expect(readFileSync(join(dir, "mutex", "expires"), "utf8")).toBe("100 dead");
    expect(readdirSync(dir).sort()).toStrictEqual(["grants", "grants-used", "mutex", "queue"]);
  });

  it("gives up when the stale mutex is gone before its rename, or a new one is placed before its own", () => {
    const gone = root();
    foreignMutex(gone, "100 dead");
    const removed = new Map([[1, () => { rmSync(join(gone, "mutex"), { recursive: true, force: true }); }]]);
    expect(directoryState(gone, scripted([0, 100, 100], removed), 1000).change(() => "taken")).toBeUndefined();
    expect(readdirSync(gone).sort()).toStrictEqual(["grants", "grants-used", "queue"]);
    const raced = root();
    foreignMutex(raced, "100 dead");
    const placedFirst = new Map([[2, () => { foreignMutex(raced, "7000 racer"); }]]);
    expect(directoryState(raced, scripted([0, 100, 100], placedFirst), 1000).change(() => "taken")).toBeUndefined();
    expect(readFileSync(join(raced, "mutex", "expires"), "utf8")).toBe("7000 racer");
    expect(readdirSync(raced).sort()).toStrictEqual(["grants", "grants-used", "mutex", "queue"]);
  });

  it("refuses a malformed file by its name alone, the others read, and an id that is no file name", () => {
    const dir = root();
    const state = directoryState(dir, scripted([1]), 1000);
    const bad = join(dir, "queue", "bad.json");
    writeFileSync(bad, "{");
    expect(state.change((snapshot) => [snapshot.queue, snapshot.refused])).toStrictEqual([[], [{ file: bad, reason: "not JSON" }]]);
    writeFileSync(bad, "{}");
    expect(state.change((snapshot) => snapshot.refused)).toStrictEqual([{ file: bad, reason: "no valid id" }]);
    rmSync(bad);
    writeFileSync(join(dir, "grants", "bad.json"), "[]");
    expect(state.change((snapshot) => [snapshot.grants, snapshot.refused])).toStrictEqual([[], [{ file: join(dir, "grants", "bad.json"), reason: "not an object" }]]);
    rmSync(join(dir, "grants", "bad.json"));
    expect(state.change((snapshot) => snapshot.refused)).toStrictEqual([]);
    writeFileSync(join(dir, "queue", "notes.txt"), "not a ticket");
    expect(state.change((snapshot) => snapshot.queue)).toStrictEqual([]);
    const enqueue = (id: string) => () =>
      state.change((_snapshot, edit) => {
        edit.enqueue({ ...ticket("t1"), id });
      });
    expect(thrown(enqueue("../escape"))).toStrictEqual([`StateError: ${join(dir, "queue")}: refused id "../escape"`, true]);
    expect(existsSync(join(dir, "escape.json"))).toBe(false);
    // An id is quoted bounded: 140 characters of its JSON, so 139 of a long id after its quote.
    expect(thrown(enqueue("/".repeat(300)))).toStrictEqual([`StateError: ${join(dir, "queue")}: refused id "${"/".repeat(139)}`, true]);
  });
});
