/**
 * The active mode: the manual override over every rule, the rules over the base, and what the mode command shows and
 * the run says once for each way the choice is made, a mode file it cannot use and a rule it cannot read included.
 */

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { active, factsOf, MODE_FILE, readMode, type Active } from "../src/lock/mode.ts";
import type { Facts, Rule } from "../src/lock/rules.ts";
import { defaults, merged, type Settings } from "../src/lock/settings.ts";
import { systemError } from "./system-error.ts";

/** Settings of two modes, `calm` and `busy`, chosen by `rules`. */
function under(rules: readonly Rule[]): Settings {
  return { ...defaults("/h"), modes: new Map([["calm", { pollMs: 1000 }], ["busy", { lightSlots: 1 }]]), rules };
}

/** Facts at noon whose processes are `names`, or cannot be seen for `unseen`. */
function noon(names: readonly string[] | { readonly unseen: string }): Facts {
  return { minute: 12 * 60, processes: () => ("unseen" in names ? names : { processes: names.map((name, index) => ({ pid: 10 + index, ppid: 1, name })) }) };
}

/** A rule choosing `busy` while `Kiln` runs. */
const KILN: Rule = { kind: "running", names: ["Kiln"], mode: "busy", line: 7 };

/** A rule choosing `calm` always. */
const CALM: Rule = { kind: "default", mode: "calm", line: 8 };

/** What `active` gives, its settings told by the mode's poll and light slots. */
function said(now: Active): readonly [string | undefined, string | undefined, string | undefined, number, number] {
  return [now.mode, now.how, now.note, now.settings.pollMs, now.settings.lightSlots];
}

describe("readMode", () => {
  it("reads no file as none, a mode name as named, other text as malformed, and a directory or a closed file as unreadable", () => {
    const store = mkdtempSync(join(tmpdir(), "lock-mode-"));
    try {
      const seen = [readMode(store)];
      writeFileSync(join(store, MODE_FILE), "night\n");
      seen.push(readMode(store));
      writeFileSync(join(store, MODE_FILE), "night");
      seen.push(readMode(store));
      chmodSync(join(store, MODE_FILE), 0o000);
      // The emulation first: this user cannot read the file.
      expect(() => readFileSync(join(store, MODE_FILE))).toThrow(systemError("EACCES", "open", join(store, MODE_FILE)));
      seen.push(readMode(store));
      rmSync(join(store, MODE_FILE));
      mkdirSync(join(store, MODE_FILE));
      expect([...seen, readMode(store)]).toStrictEqual([
        { kind: "none" },
        { kind: "named", name: "night" },
        { kind: "malformed" },
        { kind: "unreadable", path: join(store, MODE_FILE), why: "EACCES" },
        { kind: "unreadable", path: join(store, MODE_FILE), why: "is a directory" },
      ]);
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  });
});

describe("active", () => {
  it("takes the mode the file names over every rule, saying it was set", () => {
    const settings = under([KILN, CALM]);
    expect(said(active(settings, { kind: "named", name: "calm" }, noon(["Kiln"])))).toStrictEqual(["calm", "set by --mode set", undefined, 1000, 2]);
    expect(active(settings, { kind: "named", name: "calm" }, noon(["Kiln"])).settings).toStrictEqual(merged(settings, { pollMs: 1000 }));
  });

  it("takes the first rule that holds with no mode file, saying which and why, and says nothing to the run", () => {
    const settings = under([KILN, CALM]);
    expect([said(active(settings, { kind: "none" }, noon(["Kiln"]))), said(active(settings, { kind: "none" }, noon([])))]).toStrictEqual([
      ["busy", "rule 1, line 7: Kiln is running", undefined, 5000, 1],
      ["calm", "rule 2, line 8: the default", undefined, 1000, 2],
    ]);
  });

  it("leaves a mode file it cannot use to the rules, telling the run once that the rules apply", () => {
    const settings = under([KILN, CALM]);
    expect([said(active(settings, { kind: "malformed" }, noon([]))), said(active(settings, { kind: "named", name: "winter" }, noon(["Kiln"])))]).toStrictEqual([
      ["calm", "the mode file holds no mode name; rule 2, line 8: the default", "the mode file holds no mode name: the rules apply", 1000, 2],
      ["busy", "the mode file names 'winter', which the settings do not define; rule 1, line 7: Kiln is running", "the mode file names 'winter', which the settings do not define: the rules apply", 5000, 1],
    ]);
    expect(said(active(settings, { kind: "unreadable", path: "/s/mode\u001b", why: "EACCES" }, noon([])))).toStrictEqual([
      "calm",
      "the mode file /s/mode\\u001b cannot be read (EACCES); rule 2, line 8: the default",
      "the mode file /s/mode\\u001b cannot be read (EACCES): the rules apply",
      1000,
      2,
    ]);
  });

  it("gives the base with no rule, saying so, and a mode file it cannot use before it", () => {
    const settings = under([]);
    expect([said(active(settings, { kind: "none" }, noon([]))), said(active(settings, { kind: "malformed" }, noon([])))]).toStrictEqual([
      [undefined, "the settings give no rule", undefined, 5000, 2],
      [undefined, "the mode file holds no mode name; the settings give no rule", "the mode file holds no mode name: the base settings apply", 5000, 2],
    ]);
  });

  it("gives the base when no rule holds, telling the run only when the mode file is amiss too", () => {
    const settings = under([KILN]);
    expect([said(active(settings, { kind: "none" }, noon([]))), said(active(settings, { kind: "malformed" }, noon([])))]).toStrictEqual([
      [undefined, "no rule holds", undefined, 5000, 2],
      [undefined, "the mode file holds no mode name; no rule holds", "the mode file holds no mode name; no rule holds: the base settings apply", 5000, 2],
    ]);
  });

  it("gives the base when a rule's processes cannot be read, telling the run which rule and why", () => {
    const settings = under([KILN, CALM]);
    expect([said(active(settings, { kind: "none" }, noon({ unseen: "ps exited 1" }))), said(active(settings, { kind: "malformed" }, noon({ unseen: "ps exited 1" })))]).toStrictEqual([
      [undefined, "rule 1, line 7, cannot be read: ps exited 1", "rule 1, line 7, cannot be read: ps exited 1: the base settings apply", 5000, 2],
      [undefined, "the mode file holds no mode name; rule 1, line 7, cannot be read: ps exited 1", "the mode file holds no mode name; rule 1, line 7, cannot be read: ps exited 1: the base settings apply", 5000, 2],
    ]);
  });

  it("gives the base for a rule naming a mode the settings lack, which only settings built past the parser can hold", () => {
    const settings = under([{ kind: "default", mode: "winter", line: 3 }]);
    expect(said(active(settings, { kind: "none" }, noon([])))).toStrictEqual([undefined, "rule 1, line 3: the default, a mode the settings do not define", "rule 1, line 3: the default, a mode the settings do not define: the base settings apply", 5000, 2]);
  });
});

describe("factsOf", () => {
  it("reads the local minute of the clock it is given, and the processes by the guard's query within the timeout, only when asked", () => {
    const asked: string[] = [];
    const io = {
      now: () => new Date(2026, 11, 21, 21, 7, 42).getTime(),
      pid: 300,
      query: (program: string, args: readonly string[], timeoutMs?: number) => {
        asked.push(`${[program, ...args].join(" ")} @ ${String(timeoutMs)}`);
        return { status: 0, stdout: "    1     0 /sbin/launchd\n  300     1 node\n  301     1 /Applications/Kiln.app/Contents/MacOS/Kiln\n", stderr: "" };
      },
    };
    const facts = factsOf(io, 4000);
    expect([facts.minute, asked]).toStrictEqual([21 * 60 + 7, []]);
    expect([facts.processes(), asked]).toStrictEqual([
      { processes: [{ pid: 1, ppid: 0, name: "launchd" }, { pid: 300, ppid: 1, name: "node" }, { pid: 301, ppid: 1, name: "Kiln" }] },
      ["/usr/bin/env -u COLUMNS LC_ALL=C /bin/ps -A -ww -o pid=,ppid=,comm= @ 4000"],
    ]);
  });

  it("reads processes that do not list this process as unseen, as the guard does", () => {
    const facts = factsOf({ now: () => 0, pid: 999, query: () => ({ status: 0, stdout: "    1     0 /sbin/launchd\n", stderr: "" }) }, 10);
    expect(facts.processes()).toStrictEqual({ unseen: "ps listed not this lock (pid 999)" });
  });
});
