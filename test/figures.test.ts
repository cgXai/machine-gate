/**
 * The figures the README states, held to the constants they restate: each figure is written beside the setting or
 * constant it comes from, and this test computes the sentence from that source, so that a default changed in the code
 * fails here until the README says it.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SHARED_POLL_MS } from "../src/lock/disturbers.ts";
import { IDLE_SHARE } from "../src/lock/idle-app.ts";
import { READ_TIMEOUT_MS } from "../src/lock/query.ts";
import { MAX_RESERVATION_S } from "../src/lock/reservation.ts";
import { MOST_LIGHT_SLOTS } from "../src/lock/readings.ts";
import { AGEING_MS } from "../src/lock/run.ts";
import { KEYS } from "../src/lock/settings.ts";

/** The README, its lines joined, so that a sentence a line break splits is read whole. */
const README = readFileSync(new URL("../README.md", import.meta.url), "utf8").replace(/\n */gu, " ");

/** A row of `measurements/waiting-cost.txt`: its campaign, its count of waiting runs and the share of one core, in %. */
interface Cost {
  /** The campaign, 1 or 2. */
  readonly campaign: number;
  /** The waiting runs. */
  readonly waiting: number;
  /** The share of one core they cost, in %: (A - B) / window. */
  readonly share: number;
}

/** The rows of the waiting cost's record, its comments apart. */
const COSTS: readonly Cost[] = readFileSync(new URL("../measurements/waiting-cost.txt", import.meta.url), "utf8")
  .split("\n")
  .filter((line) => line !== "" && !line.startsWith("#"))
  .map((line) => {
    const [campaign, waiting, held, alone, window] = line.split("\t").map(Number);
    const share = (100 * ((held ?? Number.NaN) - (alone ?? Number.NaN))) / (window ?? Number.NaN);
    return { campaign: campaign ?? Number.NaN, waiting: waiting ?? Number.NaN, share };
  });

describe("the README's figures", () => {
  it("are the constants they restate, each beside its source", () => {
    const sentences = [
      `checked every \`shared_poll\`, ${String(SHARED_POLL_MS / 1000)} seconds by default`,
      `\`shared_poll\` apart (${String(SHARED_POLL_MS / 1000)} seconds by default)`,
      `every \`shared_poll\` (${String(SHARED_POLL_MS / 1000)} seconds by default)`,
      `\`idle_share\` (${String(IDLE_SHARE)}% by default)`,
      `\`read_timeout\` (${String(READ_TIMEOUT_MS / 1000)} seconds by default)`,
      `A light or heavy run waiting more than ${String(AGEING_MS / 3_600_000)} hours goes first within its class: a waiting measure and a live reservation still hold it back for as long as they last, a reservation made again at its end included, and the GPU slot goes by the order of each class alone, so a heavy GPU run may wait while light GPU runs take the GPU in turn.`,
      "Measures are not ranked: two waiting measures race at their next poll, so the later one may start first.",
      "A window reads the local time of each run's own process, as its `TZ` sets it",
      `at most ${String(MAX_RESERVATION_S / 3600)} h`,
      `up to \`light_slots\` light runs (${KEYS.light_slots.fallback} by default, 1 to ${String(MOST_LIGHT_SLOTS)})`,
      "**The lock's own cost grows with the queue.** At each poll, every waiting run reads the machine, then the start time of every other waiting run, one `/bin/ps` each, to tell a live waiter from a gone one (a light or heavy run also reads so each entry of the waiting room): n waiting runs start about n × n of these readings between them at each poll.",
    ];
    expect(sentences.filter((sentence) => !README.includes(sentence))).toStrictEqual([]);
  });

  it("state the waiting runs' cost as its record gives it: the later campaign's shares, the earlier one's spread", () => {
    const later = COSTS.filter((cost) => cost.campaign === 2);
    const spreads = later.map((cost) => {
      const earlier = COSTS.find((other) => other.campaign === 1 && other.waiting === cost.waiting);
      return Math.round((100 * (cost.share - (earlier?.share ?? Number.NaN))) / (earlier?.share ?? Number.NaN));
    });
    expect(later.map((cost) => cost.waiting)).toStrictEqual([5, 10, 20]);
    const [five, ten, twenty] = later.map((cost) => cost.share.toPrecision(2));
    const sentence = `so their cost grows about as the square of the queue: ${five ?? ""}% of one core for 5 waiting runs, ${ten ?? ""}% for 10 and ${twenty ?? ""}% for 20, measured on 2027-01-01 on one Mac at rest with the built package's entry (the repository's \`measurements/waiting-cost.txt\`: the user and system time of the waiting runs over a two-minute measure, less the time the same runs take with nothing to wait for; one run per count, no confidence interval, and an earlier campaign the same day differed by ${String(Math.min(...spreads))}% to +${String(Math.max(...spreads))}%).`;
    expect(README.includes(sentence) ? [] : [sentence]).toStrictEqual([]);
    // The control: a figure the README does not state is found missing, so that the search above can fail.
    expect(README.includes(`\`idle_share\` (${String(IDLE_SHARE + 1)}% by default)`)).toBe(false);
  });
});
