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
