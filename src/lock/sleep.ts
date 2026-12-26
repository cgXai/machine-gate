/**
 * The run's sleep: a wait of a given length that a wake ends early (a signal ends a waiting run's poll, a command's end
 * ends the measure guard's), measured here rather than in the entry. A wake is listened to per sleep and the listener
 * removed when the sleep ends, so that a guard sleeping thousands of times over one measure adds no reaction per sleep
 * to the promise it wakes on: that promise gets one reaction, when its wake is made.
 */

/** Something that wakes a sleep: whether it woke already, and a listener added until the function it returns is called. */
export interface Wake {
  /** Whether it woke already. */
  readonly woken: () => boolean;
  /** Calls `listener` once, when it wakes (never if it woke already: `woken` says so); the function returned stops listening. */
  readonly listen: (listener: () => void) => () => void;
}

/** The wake `promise` gives: it wakes when the promise settles, either way, and reacts to it once. */
export function wakeOf(promise: Promise<unknown>): Wake {
  let woken = false;
  const listeners = new Set<() => void>();
  const wakeAll = (): void => {
    woken = true;
    // The set is left as it is: a promise settles once, so no listener in it is called again.
    for (const listener of listeners) {
      listener();
    }
  };
  promise.then(wakeAll, wakeAll);
  return {
    woken: () => woken,
    listen: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** A timer: calls `done` after `ms`, unless the function it returns is called first. */
export type After = (ms: number, done: () => void) => () => void;

/**
 * Waits `ms` on `after`'s timer, or less when `wake` wakes first: at once when it woke already. Either way, the other
 * is given up: the timer cancelled, the listener removed.
 */
export function sleepOrWake(after: After, ms: number, wake: Wake): Promise<void> {
  if (wake.woken()) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    // Each end gives up the other, and the wake's own listener with it: a wake need not drop a listener it called.
    // Neither end comes before both are set: a wake that woke already is answered above, and neither a timer nor a
    // wake's listener is called within the call that sets it, so each reads the other set.
    const cancel = after(ms, () => {
      stop();
      resolve();
    });
    const stop = wake.listen(() => {
      stop();
      cancel();
      resolve();
    });
  });
}
