/**
 * The lock's admission order: which waiting run goes first, from the queue. A pure function of its inputs, the clock
 * given: no file, no process, no time read here. Each place is taken through `places.ts`; this module only orders.
 *
 * Each ticket carries its priority, which its own run charges by its own settings at each poll (`chargeOf`), and the
 * order reads the tickets alone: so every run sharing a lock orders the queue the same way, whatever priorities file
 * or urgent floor each was given, and two runs never each count the other first.
 *
 * Its rules, each held by a test:
 * - tickets are tried in order of their priority, then of arrival; a light run is charged `lowest` (`chargeOf`), so
 *   that light runs go by arrival, short runs take the light slots first come, first served and a stream of them from
 *   sessions ranked higher never holds one back; but a light run charged at its urgent floor or above carries its
 *   priority, ahead of every light run taken by arrival;
 * - a ticket waiting longer than `ageingMs` goes before every ticket not yet aged (aged tickets among themselves by
 *   arrival);
 * - a ticket given a turn (`first`, through the run's hooks) goes before every other, aged ones included (such
 *   tickets among themselves by arrival).
 *
 * The run asks this order only for light and heavy runs: a measure takes the measure room whenever it is free, so two
 * waiting measures race at their next poll and the later one may start first (the run's turn, `run.ts`).
 */

/** A run's class, as its flag names it. */
export type RunClass = "light" | "heavy" | "measure";

/** A run waiting for its turn. */
export interface Ticket {
  /** Unique across hosts. */
  readonly id: string;
  /** The session that asked; its priority comes from it. */
  readonly session: string;
  /** Its class. */
  readonly runClass: RunClass;
  /** When it joined the queue, in ms of the shared clock. */
  readonly enqueuedAt: number;
  /** The process that waits on it, so that a waiter gone leaves no ticket holding the queue. */
  readonly waiter: Waiter;
  /** The id of the turn it was given through the run's hooks, which puts it before every ticket without one; absent without one. */
  readonly first?: string;
  /** Present when the run takes the GPU slot too (`--gpu`); absent otherwise. */
  readonly gpu?: true;
  /**
   * Its priority, a whole number from 0 to 100, as its own run charges it at each poll (`chargeOf`); absent, the
   * policy's `lowest`, as a ticket another version wrote reads.
   */
  readonly priority?: number;
  /**
   * `false` while its run is outside its own machine bounds (a load ceiling or a window of its own), so that it holds
   * no run back that is inside its own; absent, ready, as a ticket another version wrote reads.
   */
  readonly ready?: false;
}

/** A waiting process: its host, and its pid with its start time, so that a reused pid never passes for it. */
export interface Waiter {
  /** The host it runs on. */
  readonly host: string;
  /** Its process id. */
  readonly pid: number;
  /** Its start time, as `ps -o lstart=` writes it in the C locale and UTC (`child.ts`). */
  readonly started: string;
}

/** The settings of admission. */
export interface Policy {
  /** The priority of a ticket that carries none. */
  readonly lowest: number;
  /** How long a ticket waits before it goes first, in ms. */
  readonly ageingMs: number;
}

/**
 * The priority a run charges its own ticket at: `charged`, its session's entry in its own priorities, for a heavy run
 * or a measure, `lowest` when it has none; for a light run, `charged` only when it is at `urgent` or above, else
 * `lowest`, and `lowest` with no urgent floor.
 */
export function chargeOf(charged: number | undefined, runClass: RunClass, lowest: number, urgent: number | undefined): number {
  if (runClass !== "light") {
    return charged ?? lowest;
  }
  return urgent !== undefined && charged !== undefined && charged >= urgent ? charged : lowest;
}

/**
 * Whether `queued` can take its turn now, and so hold back a run it goes before: its waiter is not stopped (its id
 * not in `stopped`), it is ready, and it is no GPU ticket while the GPU slot is held (`gpuHeld`). A ticket that cannot
 * is passed over, never removed: it counts again once it can.
 */
export function canGo(queued: Ticket, stopped: ReadonlySet<string>, gpuHeld: boolean): boolean {
  return !stopped.has(queued.id) && queued.ready !== false && !(queued.gpu === true && gpuHeld);
}

/**
 * How many of `others` go before `own`: those of its class that can take their turn now (`canGo`) and that `ordered`
 * puts first. Read from the tickets alone, so that two runs counting from the same queue never each count the other.
 */
export function countAhead(others: readonly Ticket[], own: Ticket, policy: Policy, now: number, gpuHeld: boolean, stopped: ReadonlySet<string>): number {
  return others.filter((queued) => queued.runClass === own.runClass && canGo(queued, stopped, gpuHeld) && ordered([queued, own], policy, now)[0] === queued).length;
}

/**
 * The order tickets are tried in: granted first by arrival, then aged by arrival, then by the priority each carries
 * (`lowest` when it carries none), then by arrival.
 */
export function ordered(queue: readonly Ticket[], policy: Policy, now: number): Ticket[] {
  const granted = (ticket: Ticket): boolean => ticket.first !== undefined;
  const aged = (ticket: Ticket): boolean => now - ticket.enqueuedAt > policy.ageingMs;
  const priority = (ticket: Ticket): number => ticket.priority ?? policy.lowest;
  return [...queue].sort((first, second) => {
    if (granted(first) !== granted(second)) {
      return granted(first) ? -1 : 1;
    }
    // Granted tickets among themselves go by arrival only.
    if (!granted(first)) {
      if (aged(first) !== aged(second)) {
        return aged(first) ? -1 : 1;
      }
      if (!aged(first) && priority(first) !== priority(second)) {
        return priority(second) - priority(first);
      }
    }
    if (first.enqueuedAt !== second.enqueuedAt) {
      return first.enqueuedAt - second.enqueuedAt;
    }
    return byCodeUnits(first.id, second.id);
  });
}

/**
 * The order of two texts by their UTF-16 code units: the same on every machine and every Node, where a collation
 * (`localeCompare`) follows the ICU data a Node was built with, and two runs ranking each other first would both wait.
 */
export function byCodeUnits(first: string, second: string): number {
  return first < second ? -1 : first > second ? 1 : 0;
}
