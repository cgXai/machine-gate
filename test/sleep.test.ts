import { describe, expect, it } from "vitest";
import { sleepOrWake, wakeOf, type After, type Wake } from "../src/lock/sleep.ts";

/** A timer that fires only when told: its pending callbacks by length, and how many were cancelled. */
function timer(): { readonly after: After; readonly pending: Map<number, () => void>; cancelled: number } {
  const state = {
    pending: new Map<number, () => void>(),
    cancelled: 0,
    after: (ms: number, done: () => void): (() => void) => {
      state.pending.set(ms, done);
      return () => {
        state.cancelled += 1;
        state.pending.delete(ms);
      };
    },
  };
  return state;
}

/** A wake that counts its listeners, woken by `wake()`. */
function counted(): { readonly wake: Wake; readonly listening: () => number; readonly ring: () => void } {
  const listeners = new Set<() => void>();
  let woken = false;
  return {
    wake: {
      woken: () => woken,
      listen: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    listening: () => listeners.size,
    ring: () => {
      woken = true;
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

describe("the sleep", () => {
  it("ends at its timer, and stops listening to its wake", async () => {
    const clock = timer();
    const wake = counted();
    const sleeping = sleepOrWake(clock.after, 5000, wake.wake);
    expect([[...clock.pending.keys()], wake.listening()]).toStrictEqual([[5000], 1]);
    clock.pending.get(5000)?.();
    await sleeping;
    expect([wake.listening(), clock.cancelled]).toStrictEqual([0, 0]);
  });

  it("ends at its wake with its timer withheld, and cancels the timer", async () => {
    const clock = timer();
    const wake = counted();
    const sleeping = sleepOrWake(clock.after, 5000, wake.wake);
    wake.ring();
    await sleeping;
    expect([wake.listening(), clock.cancelled, [...clock.pending.keys()]]).toStrictEqual([0, 1, []]);
  });

  it("ends at once for a wake that woke already, with no timer and no listener", async () => {
    const clock = timer();
    const wake = counted();
    wake.ring();
    await sleepOrWake(clock.after, 5000, wake.wake);
    expect([wake.listening(), [...clock.pending.keys()]]).toStrictEqual([0, []]);
  });

  it("leaves no listener behind over many sleeps on one wake, so that a long measure adds nothing per sleep", async () => {
    const clock = timer();
    const wake = counted();
    for (let sleeps = 0; sleeps < 1000; sleeps += 1) {
      const sleeping = sleepOrWake(clock.after, 2000, wake.wake);
      clock.pending.get(2000)?.();
      await sleeping;
    }
    expect(wake.listening()).toBe(0);
  });
});

describe("the wake of a promise", () => {
  it("wakes when its promise resolves, calling each listener once, and says it woke", async () => {
    let resolve = (): void => undefined;
    const wake = wakeOf(new Promise<void>((done) => {
      resolve = done;
    }));
    const calls: string[] = [];
    wake.listen(() => calls.push("a"));
    const stop = wake.listen(() => calls.push("b"));
    stop();
    expect(wake.woken()).toBe(false);
    resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect([wake.woken(), calls]).toStrictEqual([true, ["a"]]);
  });

  it("wakes when its promise rejects, so that no rejection is left unhandled", async () => {
    const wake = wakeOf(Promise.reject(new Error("gone")));
    const calls: string[] = [];
    wake.listen(() => calls.push("a"));
    await Promise.resolve();
    await Promise.resolve();
    expect([wake.woken(), calls]).toStrictEqual([true, ["a"]]);
  });
});
