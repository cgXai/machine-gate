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
    // The control: a figure the README does not state is found missing, so that the search above can fail.
    expect(README.includes(`\`idle_share\` (${String(IDLE_SHARE + 1)}% by default)`)).toBe(false);
  });
});
