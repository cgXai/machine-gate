/**
 * The entry's last lines (`fatal.ts`): each one line, its cause escaped and bounded, total over any thrown value.
 */

import { describe, expect, it } from "vitest";
import { CAUSE_SHOWN, cannotLoad, lastResort } from "../src/cli/fatal.ts";

describe("the last-resort line", () => {
  it("says the cause escaped and cut at CAUSE_SHOWN characters, and whether the command had started", () => {
    expect(CAUSE_SHOWN).toBe(300);
    expect([lastResort("kiln-gate", new Error("a\nb\u202e"), false), lastResort("kiln-gate", "plain", true), lastResort("x", new Error(`\u{1f600}${"e".repeat(400)}`), false)]).toStrictEqual([
      "error: kiln-gate: the lock program failed: a\\u000ab\\u202e; the command was not run\n",
      "error: kiln-gate: the lock program failed while its command ran: plain\n",
      `error: x: the lock program failed: \u{1f600}${"e".repeat(299)}…; the command was not run\n`,
    ]);
  });

  it("never throws, whatever it is given: a throwing message, a value String refuses, a cycle, a symbol", () => {
    const badMessage = new Error("hidden");
    Object.defineProperty(badMessage, "message", {
      get: () => {
        throw new Error("getter");
      },
    });
    const cycle: { self?: unknown } = {};
    cycle.self = cycle;
    expect([lastResort("t", badMessage, false), lastResort("t", Object.create(null), false), lastResort("t", cycle, true), lastResort("t", Symbol("s"), false), lastResort("t", undefined, false)]).toStrictEqual([
      "error: t: the lock program failed: ?; the command was not run\n",
      "error: t: the lock program failed: ?; the command was not run\n",
      "error: t: the lock program failed while its command ran: [object Object]\n",
      "error: t: the lock program failed: Symbol(s); the command was not run\n",
      "error: t: the lock program failed: undefined; the command was not run\n",
    ]);
  });

  it("gives one line ending in a newline for arbitrary values, seeded, deep nesting and controls included", () => {
    let seed = 0x2545f491;
    const next = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed;
    };
    const value = (depth: number): unknown => {
      const pick = next() % 6;
      if (pick === 0 || depth > 6) {
        return String.fromCodePoint(...Array.from({ length: next() % 20 }, () => next() % 0x2100));
      }
      if (pick === 1) {
        return next() / 7;
      }
      if (pick === 2) {
        return new Error(String.fromCodePoint(...Array.from({ length: next() % 600 }, () => next() % 0x80)));
      }
      if (pick === 3) {
        return [value(depth + 1), value(depth + 1)];
      }
      if (pick === 4) {
        return { inner: value(depth + 1) };
      }
      return null;
    };
    const lines = Array.from({ length: 500 }, () => lastResort("t", value(0), next() % 2 === 0));
    expect(lines.filter((line) => !line.endsWith("\n") || line.slice(0, -1).includes("\n") || line.slice(0, -1).includes("\r"))).toStrictEqual([]);
  });
});

describe("the cannot-load line", () => {
  it("says the import's cause escaped and cut at CAUSE_SHOWN characters, the command not run", () => {
    expect([cannotLoad("kiln-gate", new Error("Cannot find module '/d\u001b[2J\nx/run.js'")), cannotLoad("x", new Error(`\u{1f600}${"e".repeat(400)}`))]).toStrictEqual([
      "error: kiln-gate: the lock program cannot load: Cannot find module '/d\\u001b[2J\\u000ax/run.js'; the command was not run\n",
      `error: x: the lock program cannot load: \u{1f600}${"e".repeat(299)}…; the command was not run\n`,
    ]);
  });

  it("never throws, whatever the import rejected with: a throwing message, a value String refuses, a symbol", () => {
    const badMessage = new Error("hidden");
    Object.defineProperty(badMessage, "message", {
      get: () => {
        throw new Error("getter");
      },
    });
    expect([cannotLoad("t", badMessage), cannotLoad("t", Object.create(null)), cannotLoad("t", Symbol("s"))]).toStrictEqual([
      "error: t: the lock program cannot load: ?; the command was not run\n",
      "error: t: the lock program cannot load: ?; the command was not run\n",
      "error: t: the lock program cannot load: Symbol(s); the command was not run\n",
    ]);
  });
});
