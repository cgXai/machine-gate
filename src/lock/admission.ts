/**
 * The lock's admission order: which waiting run goes first, from the queue. A pure function of its inputs, the clock
 * given: no file, no process, no time read here. Each place is taken through `places.ts`; this module only orders.
 *
 * Its rules, each held by a test:
 * - heavy runs and measures are tried in order of priority, then of arrival; light runs by arrival alone (each at
 *   `lowest`), so that short runs take the light slots first come, first served and a stream of them from sessions
 *   ranked higher never holds one back; but a light run charged at the urgent floor (`urgent`) or above ranks by its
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
  /** Each session's priority, higher first, for its heavy runs and measures; a session absent from it has `lowest`, and so has every light run. */
  readonly priorities: ReadonlyMap<string, number>;
  /** The priority of a session not listed. */
  readonly lowest: number;
  /** How long a ticket waits before it goes first, in ms. */
  readonly ageingMs: number;
  /** The priority from which a light run of a session listed in `priorities` ranks by it; absent: none does. */
  readonly urgent?: number;
}

/**
 * The order tickets are tried in: granted first by arrival, then aged by arrival, then by priority (a light run's
 * being `lowest` unless it is urgent), then by arrival.
 */
export function ordered(queue: readonly Ticket[], policy: Policy, now: number): Ticket[] {
  const granted = (ticket: Ticket): boolean => ticket.first !== undefined;
  const aged = (ticket: Ticket): boolean => now - ticket.enqueuedAt > policy.ageingMs;
  const priority = (ticket: Ticket): number => {
    const charged = policy.priorities.get(ticket.session);
    if (ticket.runClass !== "light") {
      return charged ?? policy.lowest;
    }
    // A light run ranks by its priority only when it is charged at the urgent floor or above.
    return policy.urgent !== undefined && charged !== undefined && charged >= policy.urgent ? charged : policy.lowest;
  };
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
