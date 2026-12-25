import { describe, expect, it } from "vitest";
import { byCodeUnits, ordered } from "../src/lock/admission.ts";
import type { Policy, RunClass, Ticket } from "../src/lock/admission.ts";

/** One minute, in ms. */
const MINUTE = 60_000;

/** The clock of every case: an arbitrary instant, far from 0 so that no rule can lean on it. */
const NOW = 1_000_000_000;

/** Sessions a, b and c in that order of priority; ageing at 3 hours. */
const POLICY: Policy = { priorities: new Map([["a", 3], ["b", 2], ["c", 1]]), lowest: 0, ageingMs: 180 * MINUTE };

/** A ticket, its fields given or defaulted to a light run of session c that has not waited. */
function ticket(id: string, fields: { readonly session?: string; readonly runClass?: RunClass; readonly waited?: number; readonly first?: string } = {}): Ticket {
  return {
    id,
    session: fields.session ?? "c",
    runClass: fields.runClass ?? "light",
    enqueuedAt: NOW - (fields.waited ?? 0),
    waiter: { host: "h", pid: 7, started: "Sun Nov 29 9:05:01 2026" },
    ...(fields.first === undefined ? {} : { first: fields.first }),
  };
}

/** The ids of `queue` in the order `ordered` gives. */
function ids(queue: readonly Ticket[], now = NOW): string[] {
  return ordered(queue, POLICY, now).map((queued) => queued.id);
}

describe("ordered", () => {
  it("orders by priority, then by arrival, an unlisted session last", () => {
    const queue = [ticket("c-old", { session: "c", runClass: "heavy", waited: 30 * MINUTE }), ticket("x", { session: "unlisted", runClass: "heavy", waited: 60 * MINUTE }), ticket("a", { session: "a", runClass: "heavy" }), ticket("c-new", { session: "c", runClass: "heavy", waited: MINUTE })];
    expect(ordered(queue, POLICY, NOW).map((queued) => queued.id)).toStrictEqual(["a", "c-old", "c-new", "x"]);
  });

  it("orders light runs by arrival alone, whatever their sessions' priorities, and measures by priority", () => {
    const light = [ticket("a-new", { session: "a", waited: MINUTE }), ticket("unlisted-old", { session: "unlisted", waited: 60 * MINUTE }), ticket("c-mid", { session: "c", waited: 30 * MINUTE })];
    expect(ordered(light, POLICY, NOW).map((queued) => queued.id)).toStrictEqual(["unlisted-old", "c-mid", "a-new"]);
    expect(ordered([...light].reverse(), POLICY, NOW).map((queued) => queued.id)).toStrictEqual(["unlisted-old", "c-mid", "a-new"]);
    const measures = [ticket("c-old", { session: "c", runClass: "measure", waited: 60 * MINUTE }), ticket("a-new", { session: "a", runClass: "measure", waited: MINUTE })];
    expect(ordered(measures, POLICY, NOW).map((queued) => queued.id)).toStrictEqual(["a-new", "c-old"]);
  });

  it("puts a ticket aged past three hours before every other, aged ones among themselves by arrival", () => {
    const queue = [ticket("a", { session: "a", runClass: "heavy" }), ticket("aged-late", { session: "c", runClass: "heavy", waited: 180 * MINUTE + 1 }), ticket("at-limit", { session: "c", runClass: "heavy", waited: 180 * MINUTE }), ticket("aged-early", { session: "unlisted", runClass: "heavy", waited: 240 * MINUTE })];
    expect(ordered(queue, POLICY, NOW).map((queued) => queued.id)).toStrictEqual(["aged-early", "aged-late", "a", "at-limit"]);
  });

  it("puts an aged ticket before a ticket of higher priority, whatever the input order", () => {
    const high = ticket("high", { session: "a", runClass: "heavy" });
    const aged = ticket("aged", { session: "c", runClass: "heavy", waited: 181 * MINUTE });
    expect(ordered([high, aged], POLICY, NOW).map((queued) => queued.id)).toStrictEqual(["aged", "high"]);
    expect(ordered([aged, high], POLICY, NOW).map((queued) => queued.id)).toStrictEqual(["aged", "high"]);
  });

  it("keeps the input order of two tickets alike in all it compares, the same id included", () => {
    const first = { ...ticket("same"), session: "c" };
    const second = { ...ticket("same"), session: "unlisted-but-c" };
    const policy: Policy = { ...POLICY, priorities: new Map([["c", 1], ["unlisted-but-c", 1]]) };
    expect(ordered([first, second], policy, NOW)).toStrictEqual([first, second]);
    expect(ordered([second, first], policy, NOW)).toStrictEqual([second, first]);
  });

  it("breaks a tie of the same arrival by id, whatever the input order", () => {
    const queue = [ticket("b2"), ticket("b1")];
    expect(ordered(queue, POLICY, NOW).map((queued) => queued.id)).toStrictEqual(["b1", "b2"]);
    expect(ordered([...queue].reverse(), POLICY, NOW).map((queued) => queued.id)).toStrictEqual(["b1", "b2"]);
  });
});

describe("ordered, with grants", () => {
  it("puts a granted ticket before an aged one, a higher priority and an earlier arrival, each alone and all at once", () => {
    const granted = ticket("granted", { session: "unlisted", first: "grant-1" });
    const rivals = [ticket("aged", { session: "c", runClass: "heavy", waited: 181 * MINUTE }), ticket("high", { session: "a", runClass: "heavy" }), ticket("early", { session: "unlisted", runClass: "heavy", waited: 60 * MINUTE })];
    for (const rival of rivals) {
      expect(ids([rival, granted])).toStrictEqual(["granted", rival.id]);
      expect(ids([granted, rival])).toStrictEqual(["granted", rival.id]);
    }
    expect(ids([...rivals, granted])).toStrictEqual(["granted", "aged", "high", "early"]);
  });

  it("orders granted tickets among themselves by arrival only, never by priority, ties by id", () => {
    // Heavy, so that their sessions' priorities differ: light runs all share the lowest.
    const early = ticket("early-low", { session: "unlisted", runClass: "heavy", waited: 10 * MINUTE, first: "g1" });
    const late = ticket("late-high", { session: "a", runClass: "heavy", first: "g2" });
    expect(ids([late, early])).toStrictEqual(["early-low", "late-high"]);
    expect(ids([ticket("t2", { first: "g3" }), ticket("t1", { first: "g4" })])).toStrictEqual(["t1", "t2"]);
  });

  it("breaks a tie by the ids' code units, where a collation would order them otherwise: capitals before small letters, a hyphen before an underscore", () => {
    // Under ICU's English collation these pairs go the other way: "ax-1" before "Bx-1", "host_one" before "host-one".
    expect([ids([ticket("ax-1"), ticket("Bx-1")]), ids([ticket("host_one-1"), ticket("host-one-1")])]).toStrictEqual([
      ["Bx-1", "ax-1"],
      ["host-one-1", "host_one-1"],
    ]);
    // The control: the collation does order both pairs the other way, so that this test tells the two orders apart.
    expect(["ax-1".localeCompare("Bx-1", "en"), "host_one-1".localeCompare("host-one-1", "en"), byCodeUnits("ax-1", "Bx-1"), byCodeUnits("x", "x")]).toStrictEqual([-1, -1, 1, 0]);
  });

  it("over seeded random queues, puts every granted ticket first by arrival, and leaves the others in the order they have without the granted ones", () => {
    let seed = 20_261_130;
    const random = (below: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % below;
    };
    const sessions = ["a", "b", "c", "unlisted"];
    let grantedSeen = 0;
    for (let round = 0; round < 300; round += 1) {
      const queue = Array.from({ length: 1 + random(8) }, (_unused, index) =>
        ticket(`t${String(index)}`, { session: String(sessions[random(4)]), waited: random(5) * 60 * MINUTE, ...(random(3) === 0 ? { first: `g${String(index)}` } : {}) }),
      );
      const order = ordered(queue, POLICY, NOW);
      const granted = order.filter((queued) => queued.first !== undefined);
      const others = order.filter((queued) => queued.first === undefined);
      grantedSeen += granted.length;
      expect(order.slice(0, granted.length)).toStrictEqual(granted);
      const byArrival = [...granted].sort((one, two) => (one.enqueuedAt === two.enqueuedAt ? (one.id < two.id ? -1 : 1) : one.enqueuedAt - two.enqueuedAt));
      expect(granted).toStrictEqual(byArrival);
      expect(others).toStrictEqual(ordered(queue.filter((queued) => queued.first === undefined), POLICY, NOW));
    }
    // The control: the rounds did draw granted tickets, so the law was tested where it applies.
    expect(grantedSeen).toBeGreaterThan(100);
  });
});

describe("ordered, with an urgent floor", () => {
  /** Sessions a to e at 90, 70, 69, 50 and 0, the urgent floor at 70; ageing at 3 hours. */
  const URGENT: Policy = { priorities: new Map([["a", 90], ["b", 70], ["c", 69], ["d", 50], ["e", 0]]), lowest: 0, ageingMs: 180 * MINUTE, urgent: 70 };

  /** The same policy without its urgent floor. */
  const PLAIN: Policy = { priorities: URGENT.priorities, lowest: URGENT.lowest, ageingMs: URGENT.ageingMs };

  /** The ids of `queue` in the order `ordered` gives under `policy`. */
  const under = (policy: Policy, queue: readonly Ticket[]): string[] => ordered(queue, policy, NOW).map((queued) => queued.id);

  it("puts a light run charged at the floor or above before every light run taken by arrival, one below it among them", () => {
    const early = ticket("early", { session: "unlisted", waited: 60 * MINUTE });
    const below = ticket("below", { session: "c", waited: 30 * MINUTE });
    const at = ticket("at", { session: "b" });
    expect(under(URGENT, [early, below, at])).toStrictEqual(["at", "early", "below"]);
    expect(under(URGENT, [at, below, early])).toStrictEqual(["at", "early", "below"]);
    // The control: without the floor, the same runs go by arrival alone.
    expect(under(PLAIN, [early, below, at])).toStrictEqual(["early", "below", "at"]);
  });

  it("ranks urgent light runs among themselves by priority, then by arrival", () => {
    const queue = [ticket("b-old", { session: "b", waited: 20 * MINUTE }), ticket("a-new", { session: "a" }), ticket("b-new", { session: "b", waited: MINUTE })];
    expect(under(URGENT, queue)).toStrictEqual(["a-new", "b-old", "b-new"]);
  });

  it("still puts a granted and an aged light run before an urgent one", () => {
    const urgent = ticket("urgent", { session: "a" });
    const aged = ticket("aged", { session: "unlisted", waited: 180 * MINUTE + 1 });
    const granted = ticket("granted", { session: "unlisted", first: "g" });
    expect(under(URGENT, [urgent, aged, granted])).toStrictEqual(["granted", "aged", "urgent"]);
    // At the ageing's edge a plain light run is not aged yet: the urgent one goes first.
    expect(under(URGENT, [ticket("edge", { session: "unlisted", waited: 180 * MINUTE }), urgent])).toStrictEqual(["urgent", "edge"]);
  });

  it("makes no unlisted session urgent, even under a floor of 0, and changes nothing of the heavy runs' order", () => {
    const zero: Policy = { ...URGENT, urgent: 0 };
    expect(under(zero, [ticket("unlisted", { session: "unlisted", waited: MINUTE }), ticket("e", { session: "e" }), ticket("d", { session: "d" })])).toStrictEqual(["d", "unlisted", "e"]);
    const heavy = [ticket("c", { session: "c", runClass: "heavy", waited: MINUTE }), ticket("a", { session: "a", runClass: "heavy" }), ticket("x", { session: "unlisted", runClass: "heavy", waited: 9 * MINUTE })];
    expect([under(URGENT, heavy), under(PLAIN, heavy)]).toStrictEqual([
      ["a", "c", "x"],
      ["a", "c", "x"],
    ]);
  });

  /**
   * The rule written once more, apart from `ordered`, in the form the private lock this package came from writes it
   * (its `ordered`, from its urgent floor on): each ticket's key, compared field by field. Granted first, then aged,
   * then the rest by priority (a light run's its session's only at the floor or above, else the lowest), each tier by
   * arrival, then id by code units.
   */
  function model(queue: readonly Ticket[], policy: Policy): string[] {
    const key = (one: Ticket): readonly [number, number, number, string] => {
      if (one.first !== undefined) {
        return [0, 0, one.enqueuedAt, one.id];
      }
      if (NOW - one.enqueuedAt > policy.ageingMs) {
        return [1, 0, one.enqueuedAt, one.id];
      }
      // The private lock's rule as it reads there: a session's own priority, the lowest when unlisted, and a light run
      // below the floor at the lowest; with no floor, every light run at the lowest.
      const own = policy.priorities.get(one.session) ?? policy.lowest;
      const priority = one.runClass === "light" && (policy.urgent === undefined || own < policy.urgent) ? policy.lowest : own;
      return [2, -priority, one.enqueuedAt, one.id];
    };
    return [...queue]
      .sort((one, two) => {
        const [first, second] = [key(one), key(two)];
        for (let index = 0; index < 3; index += 1) {
          const difference = Number(first[index]) - Number(second[index]);
          if (difference !== 0) {
            return difference;
          }
        }
        return first[3] < second[3] ? -1 : first[3] > second[3] ? 1 : 0;
      })
      .map((one) => one.id);
  }

  it("over seeded random queues of every class, urgent, plain, aged and granted, orders as the rule's model does", () => {
    // A 32-bit linear congruential generator in exact integer steps, its high bits taken: a float's product would
    // round past 2^53 and draw from a few values only.
    let seed = 20_261_225;
    const random = (below: number): number => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return Math.floor((seed / 4_294_967_296) * below);
    };
    const sessions = ["a", "b", "c", "d", "e", "unlisted"];
    const classes: readonly RunClass[] = ["light", "heavy", "measure"];
    const floors = [undefined, 0, 70, 100];
    /** How many light runs the urgent tier put before one that came earlier: a control that it was reached. */
    let jumped = 0;
    /** How many rounds the floor ordered otherwise than no floor would: the control that the law met the tier. */
    let changed = 0;
    for (let round = 0; round < 1000; round += 1) {
      const floor = floors[random(4)];
      const used: Policy = floor === undefined ? PLAIN : { ...URGENT, urgent: floor };
      const queue = Array.from({ length: 1 + random(9) }, (_unused, index) =>
        ticket(`t${String(random(3))}${String(index)}`, { session: String(sessions[random(6)]), runClass: classes[random(3)] ?? "light", waited: [0, MINUTE, 90 * MINUTE, 180 * MINUTE, 180 * MINUTE + 1][random(5)] ?? 0, ...(random(6) === 0 ? { first: `g${String(index)}` } : {}) }),
      );
      const order = ordered(queue, used, NOW).map((one) => one.id);
      expect([round, order]).toStrictEqual([round, model(queue, used)]);
      const lights = ordered(queue, used, NOW).filter((one) => one.runClass === "light" && one.first === undefined);
      jumped += lights.filter((one, index) => lights.slice(index + 1).some((later) => later.enqueuedAt < one.enqueuedAt)).length;
      changed += JSON.stringify(order) === JSON.stringify(ordered(queue, PLAIN, NOW).map((one) => one.id)) ? 0 : 1;
    }
    // At least one round in fifty for each: the draws reach the tier often enough that a rule dropping it fails here.
    expect([jumped >= 20, changed >= 20]).toStrictEqual([true, true]);
  });
});
