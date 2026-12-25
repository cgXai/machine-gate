/**
 * The lock's mode selection rules: each rule as a line writes it, each refusal asserted whole, a window's edges a
 * minute either side and across midnight, the local minute of an instant, and the first rule that holds, the
 * processes read only when a rule asks and at most once.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { section } from "../gates/sections.ts";
import type { Process } from "../src/lock/disturbers.ts";
import { choose, inWindow, localMinute, RULE_KINDS, ruleOf, rulesTable, type Facts, type Rule } from "../src/lock/rules.ts";

/** The minute of the day at `hours`:`minutes`. */
function at(hours: number, minutes: number): number {
  return hours * 60 + minutes;
}

/** A process of `name`, as a reading gives it. */
function process(pid: number, name: string): Process {
  return { pid, ppid: 1, name };
}

/** Facts at `minute` whose processes are `processes`, each reading counted in `reads`. */
function facts(minute: number, processes: readonly Process[] | string, reads: string[] = []): Facts {
  return {
    minute,
    processes: () => {
      reads.push("ps");
      return typeof processes === "string" ? { unseen: processes } : { processes };
    },
  };
}

describe("ruleOf", () => {
  it("reads each kind of rule, its argument, the mode it chooses and its line, blanks around the arrow's sides dropped", () => {
    expect([
      ruleOf("running", "Loom Editor, Kiln Render -> quiet", 4),
      ruleOf("running", "Loom Editor ->  quiet ", 5),
      ruleOf("window", "22:30-06:15 -> night", 6),
      ruleOf("window", "00:00-23:59 -> day", 7),
      ruleOf("default", "day", 8),
      ruleOf("window", "22:30-06:15   ->  night", 9),
    ]).toStrictEqual([
      { rule: { kind: "running", names: ["Loom Editor", "Kiln Render"], mode: "quiet", line: 4 } },
      { rule: { kind: "running", names: ["Loom Editor"], mode: "quiet", line: 5 } },
      { rule: { kind: "window", from: at(22, 30), to: at(6, 15), mode: "night", line: 6 } },
      { rule: { kind: "window", from: 0, to: at(23, 59), mode: "day", line: 7 } },
      { rule: { kind: "default", mode: "day", line: 8 } },
      { rule: { kind: "window", from: at(22, 30), to: at(6, 15), mode: "night", line: 9 } },
    ]);
  });

  it("refuses an unknown kind, naming the kinds, and a rule its kind does not read, each in its own words", () => {
    const cases: readonly (readonly [string, string, string])[] = [
      ["present", "Loom -> day", "unknown rule kind 'present'; a rule is running, window, default"],
      ["poll", "5", "unknown rule kind 'poll'; a rule is running, window, default"],
      ["constructor", "x -> day", "unknown rule kind 'constructor'; a rule is running, window, default"],
      ["running", "Loom Editor", "running takes '<argument> -> <mode>': 'Loom Editor'"],
      ["running", "Loom Editor->day", "running takes '<argument> -> <mode>': 'Loom Editor->day'"],
      ["window", "22:00-07:00", "window takes '<argument> -> <mode>': '22:00-07:00'"],
      ["running", "Loom, , Kiln -> day", "an empty name: ''"],
      ["running", "Loom, Loom -> day", "given twice: 'Loom'"],
      ["running", "/Applications/Loom -> day", "a slash, where a name is a basename: '/Applications/Loom'"],
      ["running", "ps -> day", "a process the guard itself starts at each reading: 'ps'"],
      ["window", "24:00-07:00 -> night", "a window is HH:MM-HH:MM, two times of day: '24:00-07:00'"],
      ["window", "22:60-07:00 -> night", "a window is HH:MM-HH:MM, two times of day: '22:60-07:00'"],
      ["window", "7:00-09:00 -> day", "a window is HH:MM-HH:MM, two times of day: '7:00-09:00'"],
      ["window", "07:00 - 09:00 -> day", "a window is HH:MM-HH:MM, two times of day: '07:00 - 09:00'"],
      ["window", "07:00-09:00x -> day", "a window is HH:MM-HH:MM, two times of day: '07:00-09:00x'"],
      ["window", "x07:00-09:00 -> day", "a window is HH:MM-HH:MM, two times of day: 'x07:00-09:00'"],
      ["window", "22:00-22:00 -> night", "a window from a time to the same time is empty; every day is the default rule: '22:00-22:00'"],
    ];
    expect(cases.map(([kind, value]) => ruleOf(kind, value, 3))).toStrictEqual(cases.map(([, , why]) => ({ why })));
  });

  it("reads the last arrow as the one before the mode, so that a name may hold an arrow of its own", () => {
    expect(ruleOf("running", "A -> B -> day", 2)).toStrictEqual({ rule: { kind: "running", names: ["A -> B"], mode: "day", line: 2 } });
  });
});

describe("inWindow", () => {
  it("holds from its first minute up to but not including its last, a minute either side of each edge", () => {
    const from = at(9, 0);
    const to = at(17, 0);
    expect([at(8, 59), at(9, 0), at(9, 1), at(16, 59), at(17, 0), at(17, 1), 0, at(23, 59)].map((minute) => inWindow(from, to, minute))).toStrictEqual([false, true, true, true, false, false, false, false]);
  });

  it("crosses midnight when its end comes before its start, a minute either side of each edge and of midnight", () => {
    const from = at(22, 0);
    const to = at(7, 0);
    expect([at(21, 59), at(22, 0), at(22, 1), at(23, 59), 0, at(0, 1), at(6, 59), at(7, 0), at(7, 1), at(12, 0)].map((minute) => inWindow(from, to, minute))).toStrictEqual([false, true, true, true, true, true, true, false, false, false]);
  });

  it("holds at no minute when it ends where it starts, as its first minute up to but not including its last says", () => {
    const edge = at(8, 0);
    expect([0, at(7, 59), edge, at(8, 1), at(23, 59)].map((minute) => inWindow(edge, edge, minute))).toStrictEqual([false, false, false, false, false]);
  });

  it("holds at the edges of the day: a window from midnight, and one ending at midnight", () => {
    expect([inWindow(0, at(1, 0), 0), inWindow(0, at(1, 0), at(23, 59)), inWindow(at(23, 0), 0, at(23, 59)), inWindow(at(23, 0), 0, 0)]).toStrictEqual([true, false, true, false]);
  });
});

describe("localMinute", () => {
  it("is the minute of the day in the process's local time, its seconds left out", () => {
    const day = (hours: number, minutes: number, seconds = 0): number => new Date(2026, 11, 21, hours, minutes, seconds).getTime();
    expect([day(0, 0), day(0, 0, 59), day(7, 1), day(23, 15, 30), day(23, 59, 59)].map((ms) => localMinute(ms))).toStrictEqual([0, 0, at(7, 1), at(23, 15), at(23, 59)]);
  });
  it("follows the caller's own time zone: one instant is another minute in each, the zone's offset asserted first", () => {
    // 21:30 UTC on 2026-12-21: 22:30 in Paris (UTC+1 in winter), 16:30 in New York (UTC-5), 06:30 the next day in Tokyo.
    const instant = Date.UTC(2026, 11, 21, 21, 30);
    const minutes: (readonly [string, number, number])[] = [];
    try {
      for (const zone of ["UTC", "Europe/Paris", "America/New_York", "Asia/Tokyo"]) {
        vi.stubEnv("TZ", zone);
        minutes.push([zone, new Date(instant).getTimezoneOffset(), localMinute(instant)]);
      }
    } finally {
      vi.unstubAllEnvs();
    }
    expect(minutes).toStrictEqual([
      ["UTC", 0, at(21, 30)],
      ["Europe/Paris", -60, at(22, 30)],
      ["America/New_York", 300, at(16, 30)],
      ["Asia/Tokyo", -540, at(6, 30)],
    ]);
  });

  it("skips the hour a clock change skips: on Paris's spring day, 02:30 local never comes", () => {
    // On 2026-03-29 Paris goes from 02:00 CET to 03:00 CEST at 01:00 UTC.
    const read: (readonly [number, number])[] = [];
    try {
      vi.stubEnv("TZ", "Europe/Paris");
      for (const utcMinute of [0, 30, 59, 60, 90]) {
        const instant = Date.UTC(2026, 2, 29, 0, utcMinute);
        read.push([new Date(instant).getTimezoneOffset(), localMinute(instant)]);
      }
    } finally {
      vi.unstubAllEnvs();
    }
    expect(read).toStrictEqual([
      [-60, at(1, 0)],
      [-60, at(1, 30)],
      [-60, at(1, 59)],
      [-120, at(3, 0)],
      [-120, at(3, 30)],
    ]);
  });
});

describe("choose", () => {
  /** A second invented project's night: from 22:30 to 06:15. */
  const NIGHT: Rule = { kind: "window", from: at(22, 30), to: at(6, 15), mode: "night", line: 21 };

  /** A second invented project's rules: its editor or renderer running, then its night, then its day. */
  const RULES: readonly Rule[] = [{ kind: "running", names: ["Loom Editor", "Kiln Render"], mode: "quiet", line: 20 }, NIGHT, { kind: "default", mode: "day", line: 22 }];

  it("gives the mode of the first rule that holds, its place and why, the later ones left unread", () => {
    expect([
      choose(RULES, facts(at(23, 0), [process(40, "Kiln Render")])),
      choose(RULES, facts(at(23, 0), [process(40, "Bramble")])),
      choose(RULES, facts(at(12, 0), [])),
    ]).toStrictEqual([
      { kind: "chosen", mode: "quiet", index: 0, rule: RULES[0], why: "Kiln Render is running" },
      { kind: "chosen", mode: "night", index: 1, rule: RULES[1], why: "22:30-06:15 holds 23:00" },
      { kind: "chosen", mode: "day", index: 2, rule: RULES[2], why: "the default" },
    ]);
  });

  it("compares each name exactly, never as part of another name", () => {
    expect(choose(RULES, facts(at(12, 0), [process(41, "Kiln Render Helper"), process(42, "Kiln"), process(43, "kiln render")]))).toStrictEqual({ kind: "chosen", mode: "day", index: 2, rule: RULES[2], why: "the default" });
  });

  it("stops at a running rule whose processes cannot be seen, naming it and why", () => {
    expect(choose(RULES, facts(at(23, 0), "ps exited 1"))).toStrictEqual({ kind: "unseen", index: 0, rule: RULES[0], why: "ps exited 1" });
  });

  it("gives none when no rule holds, and for no rule", () => {
    const spans: readonly Rule[] = [{ kind: "window", from: at(1, 0), to: at(2, 0), mode: "night", line: 3 }];
    expect([choose(spans, facts(at(3, 0), [])), choose([], facts(0, []))]).toStrictEqual([{ kind: "none" }, { kind: "none" }]);
  });

  it("reads the processes only when a running rule is reached, and once however many there are", () => {
    const twice: readonly Rule[] = [
      { kind: "running", names: ["A"], mode: "quiet", line: 1 },
      { kind: "running", names: ["B"], mode: "busy", line: 2 },
      { kind: "default", mode: "day", line: 3 },
    ];
    const first: string[] = [];
    const none: string[] = [];
    const windowFirst: readonly Rule[] = [NIGHT, ...twice];
    expect([choose(twice, facts(0, [process(9, "B")], first)), first]).toStrictEqual([{ kind: "chosen", mode: "busy", index: 1, rule: twice[1], why: "B is running" }, ["ps"]]);
    expect([choose(windowFirst, facts(at(23, 0), [], none)), none]).toStrictEqual([{ kind: "chosen", mode: "night", index: 0, rule: NIGHT, why: "22:30-06:15 holds 23:00" }, []]);
  });

  it("says the minute of a window in two digits each, at the day's edges", () => {
    const spans: readonly Rule[] = [{ kind: "window", from: at(23, 5), to: at(0, 7), mode: "night", line: 3 }];
    expect([choose(spans, facts(at(0, 6), [])), choose(spans, facts(at(23, 59), []))]).toStrictEqual([
      { kind: "chosen", mode: "night", index: 0, rule: spans[0], why: "23:05-00:07 holds 00:06" },
      { kind: "chosen", mode: "night", index: 0, rule: spans[0], why: "23:05-00:07 holds 23:59" },
    ]);
  });
});

describe("the rules' documented kinds", () => {
  /** The tools' README. */
  const README = fileURLToPath(new URL("../README.md", import.meta.url));

  it("are the README's table, written from the code's table of kinds", () => {
    expect(section(readFileSync(README, "utf8"), "settings-rules")).toStrictEqual({ text: rulesTable() });
  });

  it("are the three kinds of the step, the manual override apart, which the mode command is", () => {
    expect([Object.keys(RULE_KINDS), rulesTable().split("\n").slice(0, 2)]).toStrictEqual([
      ["running", "window", "default"],
      ["| Rule | Holds | Example |", "| --- | --- | --- |"],
    ]);
  });
});
