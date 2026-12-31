/**
 * The lock's settings file: its parser, each refusal asserted whole, its defaults, where it is found, the prefix it
 * gives every variable the run reads, invented projects' files read back and run, their modes and their rules.
 */

import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { section } from "../gates/sections.ts";
import { refusalsList } from "../src/lock/disturbers.ts";
import { exitsSection } from "../src/lock/exits.ts";
import { rulesTable } from "../src/lock/rules.ts";
import { run, settingsOf, settingUsage, type RunIo } from "../src/lock/run.ts";
import { DEFAULT_PREFIX, defaults, KEYS, loadSettings, merged, namesOf, parseSettings, schemaTable, SETTINGS_VARIABLE, passwdHome, userSettings, variable, VARIABLES, variablesTable, type Settings } from "../src/lock/settings.ts";
import { events, LIST_ARGS, logged, machine, realDir, runs, SHARES_ARGS, shut, START, waits } from "./machine.ts";

/** The settings `text` gives as the file `/s/lock.settings`, home `/h`, or the line refusing it. */
function parsed(text: string): Settings | string {
  const result = parseSettings(text, "/s/lock.settings", "/h");
  return "error" in result ? result.error : result.settings;
}

/** The line refusing `text` at line `line` of `/s/lock.settings` for `why`. */
function refused(line: number, why: string): string {
  return `error: machine-gate: /s/lock.settings:${String(line)}: ${why}; the command was not run`;
}

/** The range a process name's setting says, written out here so that the code's range is checked, never read back. */
const NAME_RANGE =
  "a process name as ps prints it, never a control character; nor blanks around the name; nor a slash, where a name is a basename; nor a character ps does not print as is, outside printable ASCII; nor a process the guard itself starts at each reading; nor a process the lock itself runs while a measure waits (its Node and launcher, the waiting runs' readings, a reservation's keeper); nor a blank then #, which starts no comment after a name; nor an idle mark, which this file does not read: a mode of the settings tolerates an app (tolerate = <name>)";

describe("the settings file's parser", () => {
  it("gives the defaults for an empty file, or one of blank lines and comments, a CRLF file's included", () => {
    for (const text of ["", "\n\n", "# a comment\n  # indented\n\t\n", "# a\r\n\r\n"]) {
      expect([text, parsed(text)]).toStrictEqual([text, defaults("/h")]);
    }
  });

  it("sets each key, blanks around the key, the = and the value dropped, a # after a value kept in it", () => {
    const text = [
      "prefix = TESTGATE_",
      "lock=/l/lock",
      "  state_dir   =   /l/state  ",
      "memory_floor = 100",
      "memory_floor_file = /f/minmem",
      "load_ceiling = 7.5",
      "load_ceiling_file = /f/maxload",
      "disk_floor = 0",
      "disk_floor_file = /f/mindisk",
      "light_slots = 8",
      "light_slots_file = /f/slots",
      "disturbers_file = disturbers # x",
      "calm_process = calmapp",
      "tolerate = Some App,Other App ,  Third",
      "name = test-gate",
      "poll = 0.1",
      "shared_poll = 0.5",
      "read_timeout = 3",
      "idle_share = 7.5",
      "priorities_file = priorities.json",
      "urgent_floor = 70",
      "heartbeat_file = ~/beat",
      "heartbeat_max_age = 180",
      "stale_floor = ignore",
      "hold_heavy_file = /f/hold",
      "",
    ].join("\r\n");
    expect(parsed(text)).toStrictEqual({
      prefix: "TESTGATE_",
      lock: "/l/lock",
      stateDir: "/l/state",
      memoryFloorPercent: 100,
      memoryFloorFile: "/f/minmem",
      loadCeiling: 750,
      loadCeilingFile: "/f/maxload",
      diskFloorHundredths: 0,
      diskFloorFile: "/f/mindisk",
      lightSlots: 8,
      lightSlotsFile: "/f/slots",
      disturbersFile: "/s/disturbers # x",
      calmProcess: "calmapp",
      tolerate: "Some App, Other App, Third",
      modes: new Map(),
      rules: [],
      name: "test-gate",
      pollMs: 100,
      sharedPollMs: 500,
      readTimeoutMs: 3000,
      idleTenths: 75,
      prioritiesFile: "/s/priorities.json",
      urgentFloor: 70,
      heartbeatFile: "/h/beat",
      heartbeatMaxAgeMs: 180_000,
      staleFloor: "ignore",
      holdHeavyFile: "/f/hold",
    });
  });

  it("reads a path as absolute, under the home for ~ or ~/, else relative to the settings file's directory, written without . or ..", () => {
    const paths = [
      ["/a/./b/../c", "/a/c"],
      ["~", "/h"],
      ["~/x/y", "/h/x/y"],
      ["x", "/s/x"],
      ["../x", "/x"],
      ["./x/", "/s/x"],
    ];
    for (const [given, read] of paths) {
      const settings = parsed(`disturbers_file = ${String(given)}\n`);
      expect([given, typeof settings === "string" ? settings : settings.disturbersFile]).toStrictEqual([given, read]);
    }
  });

  it("reads a path under ~ as unset with no home, its default standing, and refuses there the lock's own and each path whose absence would open a bound", () => {
    // The heartbeat and the hold list unset would loosen what they guard: no age check, every heavy run admitted.
    const guards = ["lock", "heartbeat_file", "hold_heavy_file"];
    const keys = Object.entries(KEYS).filter(([key, entry]) => entry.kind === "path" && !guards.includes(key));
    for (const [key] of keys) {
      expect([key, parseSettings(`${key} = ~/x\n`, "/s/lock.settings", undefined)]).toStrictEqual([key, { settings: defaults(undefined) }]);
    }
    expect(keys.map(([key]) => key)).toStrictEqual(["state_dir", "memory_floor_file", "load_ceiling_file", "disk_floor_file", "light_slots_file", "disturbers_file", "priorities_file"]);
    expect([parseSettings("lock = ~/x\n", "/s/lock.settings", undefined), parseSettings("heartbeat_max_age = 1\nheartbeat_file = ~/x\n", "/s/lock.settings", undefined), parseSettings("hold_heavy_file = ~/x\n", "/s/lock.settings", undefined)]).toStrictEqual([
      { error: refused(1, "lock: a path under ~ needs a home, which the system's user database does not give") },
      { error: refused(2, "heartbeat_file: a path under ~ needs a home, which the system's user database does not give") },
      { error: refused(1, "hold_heavy_file: a path under ~ needs a home, which the system's user database does not give") },
    ]);
  });

  it("refuses each malformed line, unknown key, key given twice or without a value, with one line naming the file and the line", () => {
    const cases: readonly (readonly [string, string | undefined])[] = [
      ["lock /l\n", refused(1, "not a key = value line: 'lock /l'")],
      ["lock\n", refused(1, "not a key = value line: 'lock'")],
      ["\n# c\n= /l\n", refused(3, "not a key = value line: '= /l'")],
      ["Lock = /l\n", refused(1, "not a key = value line: 'Lock = /l'")],
      ["lock-file = /l\n", refused(1, "not a key = value line: 'lock-file = /l'")],
      ["locks = /l\n", refused(1, "unknown key 'locks'")],
      ["constructor = x\n", refused(1, "unknown key 'constructor'")],
      ["lock = /a\n\nlock = /b\n", refused(3, "lock given twice, first on line 1")],
      ["lock =\n", refused(1, "lock has no value")],
      ["lock =   \n", refused(1, "lock has no value")],
      ...["~", "/", "/tmp/", ".", "..", "/tmp/..", "~user/lock"].map((given) => [`lock = ${given}\n`, refused(1, `lock: '${given}' is not a path as for \`path\`, whose last part is a name: not \`~\`, \`.\`, \`..\`, nor ending in \`/\``)] as const),
      ["light \u001b[2J= 1\n", refused(1, "not a key = value line: 'light \\u001b[2J= 1'")],
      ["absent_file = /a\n", refused(1, "unknown key 'absent_file'")],
      ["away_marker = /a\n", refused(1, "unknown key 'away_marker'")],
      ["[mode]\n", refused(1, "not a [mode <name>] or [rules] line: '[mode]'")],
      ["[modes away]\n", refused(1, "not a [mode <name>] or [rules] line: '[modes away]'")],
      ["[mode away] x\n", refused(1, "not a [mode <name>] or [rules] line: '[mode away] x'")],
      ["[[mode away]\n", refused(1, "not a [mode <name>] or [rules] line: '[[mode away]'")],
      ["[x [mode away]\n", refused(1, "not a [mode <name>] or [rules] line: '[x [mode away]'")],
      ["[mode Away]\n", refused(1, "mode name: 'Away' is not a name of lowercase letters, digits and hyphens, starting with a letter, 40 characters at most")],
      // `base` is the word `--mode show` prints when no mode applies: a mode named so would read as the base settings.
      ["[mode base]\n", refused(1, "mode name: 'base' is reserved for the base settings, the word --mode show prints when no mode applies")],
      ["[mode based]\n[mode base-2]\n[mode abase]\n", undefined],
      ["[mode away]\n[mode quiet]\n\n[mode away]\n", refused(4, "mode away given twice, first on line 1")],
      ["[mode away]\nlight_slots = 1\nlight_slots = 2\n", refused(3, "light_slots given twice in mode away, first on line 2")],
      ["light_slots = 1\n[mode away]\nlight_slots = 2\n[mode quiet]\nlight_slots = 3\n", undefined],
      ["[mode away]\nlock = /l\n", refused(2, "lock cannot be set by a mode, only above the first [mode <name>] line")],
      ["[mode away]\nprefix = A_\n", refused(2, "prefix cannot be set by a mode, only above the first [mode <name>] line")],
      ["[mode away]\nlights = 2\n", refused(2, "unknown key 'lights'")],
      ["[mode away]\nlight_slots = 9\n", refused(2, "light_slots: '9' is not a count of light slots from 1 to 8")],
      ["[rules] x\n", refused(1, "not a [mode <name>] or [rules] line: '[rules] x'")],
      ["[Rules]\n", refused(1, "not a [mode <name>] or [rules] line: '[Rules]'")],
      ["[mode a]\n[rules]\ndefault = a\n[rules]\n", refused(4, "the rules given twice, first on line 2")],
      ["[rules]\npresent = A -> a\n", refused(2, "unknown rule kind 'present'; a rule is running, window, default")],
      ["[rules]\npoll = 5\n", refused(2, "unknown rule kind 'poll'; a rule is running, window, default")],
      ["[rules]\nrunning A\n", refused(2, "not a key = value line: 'running A'")],
      ["[rules]\nrunning =\n", refused(2, "running has no value")],
      ["[mode a]\n[rules]\nrunning = A\n", refused(3, "running takes '<argument> -> <mode>': 'A'")],
      ["[mode a]\n[rules]\nwindow = 22:00-22:00 -> a\n", refused(3, "a window from a time to the same time is empty; every day is the default rule: '22:00-22:00'")],
      ["[mode a]\n[rules]\nrunning = A, A -> a\n", refused(3, "given twice: 'A'")],
      ["[mode a]\n[rules]\nrunning = A -> a\nrunning = B -> b\n", refused(4, "the rule chooses mode 'b', which the settings do not define")],
      ["[rules]\ndefault = a\n", refused(2, "the rule chooses mode 'a', which the settings do not define")],
      ["[mode a]\n[rules]\ndefault = a\nrunning = B -> a\n", refused(4, "a rule after the default, which always holds, would never hold")],
      ["[mode a]\n[rules]\ndefault = a\ndefault = a\n", refused(4, "a rule after the default, which always holds, would never hold")],
      ["[rules]\ndefault = a\n[mode a]\n", undefined],
      ["[mode a]\n[rules]\nrunning = A -> a\nrunning = B -> a\nwindow = 00:00-01:00 -> a\n", undefined],
    ];
    for (const [text, line] of cases) {
      const result = parsed(text);
      expect([text, typeof result === "string" ? result : undefined]).toStrictEqual([text, line]);
    }
  });

  it("reads the rules in their order, each with its line and the mode it chooses, wherever the modes they name are", () => {
    const text = "[rules]\nrunning = A, B -> busy\n\n# the night\nwindow = 23:00-06:00 -> night\ndefault = day\n[mode busy]\n[mode night]\n[mode day]\n";
    const settings = parsed(text);
    expect(typeof settings === "string" ? settings : settings.rules).toStrictEqual([
      { kind: "running", names: ["A", "B"], mode: "busy", line: 2 },
      { kind: "window", from: 23 * 60, to: 6 * 60, mode: "night", line: 5 },
      { kind: "default", mode: "day", line: 6 },
    ]);
  });

  it("refuses each value out of its key's range, at the range's edges and one past them", () => {
    const cases: readonly (readonly [string, string, string | undefined])[] = [
      ["prefix", "T_", undefined],
      ["prefix", `T${"_".repeat(63)}`, undefined],
      ["prefix", `T${"_".repeat(64)}`, "a prefix is a capital letter, then capitals, digits and underscores, ending in _, 64 characters at most"],
      ["prefix", "T", "a prefix is a capital letter, then capitals, digits and underscores, ending in _, 64 characters at most"],
      ["prefix", "_T_", "a prefix is a capital letter, then capitals, digits and underscores, ending in _, 64 characters at most"],
      ["prefix", "t_", "a prefix is a capital letter, then capitals, digits and underscores, ending in _, 64 characters at most"],
      ["prefix", "T-X_", "a prefix is a capital letter, then capitals, digits and underscores, ending in _, 64 characters at most"],
      ["memory_floor", "0", undefined],
      ["memory_floor", "100", undefined],
      ["memory_floor", "101", "a whole percent from 0 to 100"],
      ["memory_floor", "1.5", "a whole percent from 0 to 100"],
      ["memory_floor", "-1", "a whole percent from 0 to 100"],
      ["load_ceiling", "0.5", undefined],
      ["load_ceiling", "off", undefined],
      ["load_ceiling", "OFF", "a load: digits, then at most one point and two digits; or off, for no load bound, every run then started whatever the load, read or not"],
      ["load_ceiling", "1e3", "a load: digits, then at most one point and two digits; or off, for no load bound, every run then started whatever the load, read or not"],
      ["load_ceiling", ".5", "a load: digits, then at most one point and two digits; or off, for no load bound, every run then started whatever the load, read or not"],
      ["disk_floor", "12.", "a number of GiB: digits, then at most one point and two digits"],
      ["light_slots", "1", undefined],
      ["light_slots", "8", undefined],
      ["light_slots", "0", "a count of light slots from 1 to 8"],
      ["light_slots", "9", "a count of light slots from 1 to 8"],
      ["light_slots", "02", "a count of light slots from 1 to 8"],
      ["state_dir", "~user/x", "a path, since a path under the home starts ~/"],
      ["name", "a", undefined],
      ["name", `a${"-".repeat(39)}`, undefined],
      ["name", `a${"-".repeat(40)}`, "a name of lowercase letters, digits and hyphens, starting with a letter, 40 characters at most"],
      ["name", "Gate", "a name of lowercase letters, digits and hyphens, starting with a letter, 40 characters at most"],
      ["name", "1gate", "a name of lowercase letters, digits and hyphens, starting with a letter, 40 characters at most"],
      ["name", "a gate", "a name of lowercase letters, digits and hyphens, starting with a letter, 40 characters at most"],
      ["poll", "0.1", undefined],
      ["poll", "86400", undefined],
      ["poll", "1.005", undefined],
      ["poll", "0.099", "a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits"],
      ["poll", "0.001", "a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits"],
      ["poll", "0", "a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits"],
      ["poll", "0.0", "a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits"],
      ["poll", "0.0005", "a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits"],
      ["poll", "1.0005", "a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits"],
      ["poll", "86400.5", "a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits"],
      ["poll", "86401", "a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits"],
      ["poll", "-1", "a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits"],
      ["poll", "1e3", "a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits"],
      ["shared_poll", "0.1", undefined],
      ["shared_poll", "0.099", "a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits"],
      ["shared_poll", "0", "a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits"],
      ["shared_poll", "0.0", "a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits"],
      ["read_timeout", "20", undefined],
      ["read_timeout", "1", undefined],
      ["read_timeout", "0.999", "a number of seconds from 1 to 20: digits, then at most one point and three digits"],
      ["read_timeout", "20.001", "a number of seconds from 1 to 20: digits, then at most one point and three digits"],
      ["read_timeout", "1.0005", "a number of seconds from 1 to 20: digits, then at most one point and three digits"],
      ["read_timeout", "0.0005", "a number of seconds from 1 to 20: digits, then at most one point and three digits"],
      ["read_timeout", "0", "a number of seconds from 1 to 20: digits, then at most one point and three digits"],
      ["read_timeout", "x", "a number of seconds from 1 to 20: digits, then at most one point and three digits"],
      ["idle_share", "0.1", undefined],
      ["idle_share", "100", undefined],
      ["idle_share", "100.1", "a share of one core in percent, above 0 and at most 100: digits, then at most one point and one digit"],
      ["idle_share", "0", "a share of one core in percent, above 0 and at most 100: digits, then at most one point and one digit"],
      ["idle_share", "1,5", "a share of one core in percent, above 0 and at most 100: digits, then at most one point and one digit"],
      ["idle_share", "1.25", "a share of one core in percent, above 0 and at most 100: digits, then at most one point and one digit"],
      ["idle_share", "99.9", undefined],
      ["tolerate", "Some App", undefined],
      ["tolerate", "a, b,c", undefined],
      ["tolerate", "a,,b", "a list of process names, separated by commas, each given once, each as a process is (calm_process)"],
      ["tolerate", ", a", "a list of process names, separated by commas, each given once, each as a process is (calm_process)"],
      ["tolerate", "a, b, a", "a list of process names, separated by commas, each given once, each as a process is (calm_process)"],
      ["tolerate", "a, node", "a list of process names, separated by commas, each given once, each as a process is (calm_process)"],
      ["tolerate", "a, b # mine", "a list of process names, separated by commas, each given once, each as a process is (calm_process)"],
      ["tolerate", "a, /bin/b", "a list of process names, separated by commas, each given once, each as a process is (calm_process)"],
      ["calm_process", "Backup Agent", undefined],
      ["calm_process", "C#", undefined],
      ["calm_process", "/usr/bin/foo", NAME_RANGE],
      ["calm_process", "Backup Agent # nightly", NAME_RANGE],
      ["calm_process", "node", NAME_RANGE],
      ["calm_process", "ps", NAME_RANGE],
      ["calm_process", "caf\u00e9", NAME_RANGE],
      ["calm_process", "idle: Backup Agent", NAME_RANGE],
    ];
    for (const [key, value, why] of cases) {
      const result = parsed(`${key} = ${value}\n`);
      expect([key, value, typeof result === "string" ? result : undefined]).toStrictEqual([key, value, why === undefined ? undefined : refused(1, `${key}: '${value}' is not ${why}`)]);
    }
  });

  it("names every key once, its example accepted and setting its one field, apart from the default", () => {
    const base = new Map(Object.entries(defaults("/h")));
    // The heartbeat's two keys are given together or not at all: each is read beside the other's example.
    const partners: Readonly<Record<string, "heartbeat_file" | "heartbeat_max_age">> = { heartbeat_file: "heartbeat_max_age", heartbeat_max_age: "heartbeat_file" };
    const fields = Object.entries(KEYS).map(([key, entry]) => {
      const partner = partners[key];
      const result = parsed(`${key} = ${entry.example}\n${partner === undefined ? "" : `${partner} = ${KEYS[partner].example}\n`}`);
      const partnerField = partner === undefined ? undefined : KEYS[partner].field;
      return typeof result === "string" ? result : [key, Object.entries(result).filter(([field, value]) => field !== "modes" && field !== "rules" && field !== partnerField && value !== base.get(field)).map(([field]) => field)];
    });
    expect(fields).toStrictEqual(Object.entries(KEYS).map(([key, entry]) => [key, [entry.field]]));
    expect(new Set(Object.values(KEYS).map((entry) => entry.field)).size).toBe(Object.keys(KEYS).length);
    expect(Object.keys(defaults("/h")).filter((field) => field !== "modes" && field !== "rules").sort()).toStrictEqual(Object.values(KEYS).map((entry) => entry.field).sort());
  });
});

describe("the settings file's defaults and place", () => {
  it("are the public defaults: the default prefix, a per-user store, no threshold file, no disturber, no mode, no rule", () => {
    expect(defaults("/h")).toStrictEqual({
      prefix: "MACHINE_GATE_",
      name: "machine-gate",
      pollMs: 5000,
      sharedPollMs: 2000,
      readTimeoutMs: 10_000,
      idleTenths: 20,
      lock: "/h/.local/state/machine-gate/lock",
      stateDir: "/h/.local/state/machine-gate",
      memoryFloorPercent: 30,
      memoryFloorFile: undefined,
      loadCeiling: 1500,
      loadCeilingFile: undefined,
      diskFloorHundredths: 1200,
      diskFloorFile: undefined,
      lightSlots: 2,
      lightSlotsFile: undefined,
      disturbersFile: undefined,
      calmProcess: undefined,
      tolerate: undefined,
      modes: new Map(),
      rules: [],
      prioritiesFile: undefined,
      urgentFloor: undefined,
      heartbeatFile: undefined,
      heartbeatMaxAgeMs: undefined,
      staleFloor: "closed",
      holdHeavyFile: undefined,
    });
    expect([defaults(undefined).stateDir, DEFAULT_PREFIX, SETTINGS_VARIABLE]).toStrictEqual([undefined, "MACHINE_GATE_", "MACHINE_GATE_SETTINGS"]);
  });

  it("are found through MACHINE_GATE_SETTINGS, else at the entry's path, else under XDG_CONFIG_HOME when absolute, else under ~/.config", () => {
    const asked: string[] = [];
    const read = (file: string): string => {
      asked.push(file);
      return "";
    };
    loadSettings({ MACHINE_GATE_SETTINGS: "/v/s", XDG_CONFIG_HOME: "/x" }, "/h", "/e/s", read);
    loadSettings({ MACHINE_GATE_SETTINGS: "", XDG_CONFIG_HOME: "/x" }, "/h", "/e/s", read);
    loadSettings({ XDG_CONFIG_HOME: "/x" }, "/h", undefined, read);
    loadSettings({ XDG_CONFIG_HOME: "x" }, "/h", undefined, read);
    loadSettings({}, "/h", undefined, read);
    loadSettings({ HOME: "/elsewhere" }, "/h", undefined, read);
    expect(asked).toStrictEqual(["/v/s", "/e/s", "/x/machine-gate/settings", "/h/.config/machine-gate/settings", "/h/.config/machine-gate/settings", "/h/.config/machine-gate/settings"]);
    expect([userSettings({}, undefined), userSettings({}, ""), userSettings({ XDG_CONFIG_HOME: "" }, undefined), userSettings({ HOME: "/elsewhere" }, undefined)]).toStrictEqual([undefined, undefined, undefined, undefined]);
  });

  it("give the defaults when the per-user file is missing or none can be named, no home given read as none whatever $HOME says", () => {
    const dir = realDir("lock-settings-");
    writeFileSync(join(dir, "file"), "");
    expect([
      loadSettings({ XDG_CONFIG_HOME: join(dir, "missing") }, "/h", undefined),
      loadSettings({ XDG_CONFIG_HOME: join(dir, "file") }, "/h", undefined),
      loadSettings({}, join(dir, "missing"), undefined),
      loadSettings({}, undefined, undefined),
      loadSettings({ HOME: "/h" }, undefined, undefined),
    ]).toStrictEqual([{ settings: defaults("/h") }, { settings: defaults("/h") }, { settings: defaults(join(dir, "missing")) }, { settings: defaults(undefined) }, { settings: defaults(undefined) }]);
  });

  it("refuse a file named by MACHINE_GATE_SETTINGS or by the entry that is missing, a part of its path no directory included, never the defaults", () => {
    const dir = realDir("lock-settings-");
    writeFileSync(join(dir, "file"), "");
    const missing = (file: string, by: string): { readonly error: string } => ({ error: `error: machine-gate: ${file}: the settings file ${by} does not exist; the command was not run` });
    expect([
      loadSettings({ MACHINE_GATE_SETTINGS: join(dir, "missing") }, "/h", undefined),
      loadSettings({ MACHINE_GATE_SETTINGS: join(dir, "file", "below") }, "/h", "/e/s"),
      loadSettings({}, "/h", join(dir, "missing", "below")),
      loadSettings({}, undefined, join(dir, "missing")),
    ]).toStrictEqual([
      missing(join(dir, "missing"), "MACHINE_GATE_SETTINGS names"),
      missing(join(dir, "file", "below"), "MACHINE_GATE_SETTINGS names"),
      missing(join(dir, "missing", "below"), "of this entry"),
      missing(join(dir, "missing"), "of this entry"),
    ]);
  });

  it("read an empty MACHINE_GATE_SETTINGS as unset: the per-user file's defaults, and the entry's file said as its own", () => {
    const dir = realDir("lock-settings-");
    expect([loadSettings({ MACHINE_GATE_SETTINGS: "", XDG_CONFIG_HOME: join(dir, "missing") }, "/h", undefined), loadSettings({ MACHINE_GATE_SETTINGS: "" }, "/h", join(dir, "missing"))]).toStrictEqual([
      { settings: defaults("/h") },
      { error: `error: machine-gate: ${join(dir, "missing")}: the settings file of this entry does not exist; the command was not run` },
    ]);
  });

  it("refuse a file that cannot be read with one line naming it and why, a directory in its place included", () => {
    const dir = realDir("lock-settings-");
    expect(loadSettings({}, undefined, "/s/lock.settings", () => { throw new Error("EACCES: permission denied"); })).toStrictEqual({ error: "error: machine-gate: /s/lock.settings: the settings file cannot be read: Error: EACCES: permission denied; the command was not run" });
    const result = loadSettings({}, undefined, dir);
    expect(result).toStrictEqual({ error: `error: machine-gate: ${dir}: the settings file cannot be read: Error: EISDIR: illegal operation on a directory, read; the command was not run` });
  });

});

describe("the settings' prefix", () => {
  /** Settings of the prefix `TESTGATE_` and nothing else. */
  const testgate: Settings = { ...defaults("/h"), prefix: "TESTGATE_" };

  it("writes a variable after the settings' prefix", () => {
    expect(variable(testgate, "LOCK")).toBe("TESTGATE_LOCK");
  });


  it("names each variable that stands in for a key as that key in capitals, so that a user can guess it", () => {
    // The variables that stand in for no key: the class flag's default, the two the lock sets for its command, the label.
    const unkeyed = ["CLASS", "HELD", "GPU", "SESSION"];
    expect([VARIABLES.filter((name) => !unkeyed.includes(name) && !Object.hasOwn(KEYS, name.toLowerCase())), unkeyed.filter((name) => Object.hasOwn(KEYS, name.toLowerCase()))]).toStrictEqual([[], []]);
    expect(VARIABLES.filter((name) => !unkeyed.includes(name))).toStrictEqual(["LOCK", "STATE_DIR", "POLL", "LOAD_CEILING", "LOAD_CEILING_FILE", "MEMORY_FLOOR_FILE", "DISK_FLOOR_FILE", "LIGHT_SLOTS_FILE", "DISTURBERS_FILE", "CALM_PROCESS"]);
  });

  it("is the one the run's settings read each variable with, the same names under another prefix read as unset", () => {
    const values: Readonly<Record<string, string>> = { LOCK: "/t/lock", STATE_DIR: "/t/state", POLL: "0.5", CALM_PROCESS: "calm", LOAD_CEILING_FILE: "/t/maxload", MEMORY_FLOOR_FILE: "/t/minmem", DISK_FLOOR_FILE: "/t/mindisk", LIGHT_SLOTS_FILE: "/t/slots", DISTURBERS_FILE: "/t/disturbers" };
    const under = (prefix: string): Record<string, string> => Object.fromEntries(Object.entries(values).map(([name, value]) => [`${prefix}${name}`, value]));
    const expected = {
      lock: "/t/lock",
      pollMs: 500,
      calm: { name: "calm", from: "TESTGATE_CALM_PROCESS" },
      disturbersFile: "/t/disturbers",
      disturbersRequired: false,
      ceilingFile: "/t/maxload",
      floorFile: "/t/minmem",
      diskFile: "/t/mindisk",
      slotsFile: "/t/slots",
      stateDir: "/t/state",
      sharedPollMs: 2000,
      readTimeoutMs: 10_000,
    };
    expect(settingsOf(under("TESTGATE_"), testgate)).toStrictEqual(expected);
    for (const prefix of ["KILN_", "MACHINE_GATE_", "TESTGATE"]) {
      expect([prefix, settingsOf(under(prefix), testgate)]).toStrictEqual([prefix, settingsOf({}, testgate)]);
    }
    expect([settingUsage({ TESTGATE_POLL: "x" }, testgate, "p"), settingUsage({ KILN_POLL: "x" }, testgate, "p")]).toStrictEqual(["error: machine-gate: TESTGATE_POLL must be a number of seconds from 0.1 to 86400, as 5 or 0.1 (given: 'x') (see: p --help)", undefined]);
  });

  it("requires no disturbers file where the settings name none and no variable gives one", () => {
    expect([settingsOf({}, testgate).disturbersFile, settingsOf({}, testgate).disturbersRequired]).toStrictEqual([undefined, false]);
  });

  it("reads the settings' thresholds, files and calm process when no variable overrides them", () => {
    const set: Settings = { ...testgate, memoryFloorFile: "/f/minmem", loadCeilingFile: "/f/maxload", diskFloorFile: "/f/mindisk", lightSlotsFile: "/f/slots", disturbersFile: "/f/disturbers", calmProcess: "calm", pollMs: 500, sharedPollMs: 250, readTimeoutMs: 3000, idleTenths: 75 };
    expect(settingsOf({}, set)).toStrictEqual({
      lock: "/h/.local/state/machine-gate/lock",
      pollMs: 500,
      calm: { name: "calm", from: "calm_process" },
      disturbersFile: "/f/disturbers",
      disturbersRequired: true,
      ceilingFile: "/f/maxload",
      floorFile: "/f/minmem",
      diskFile: "/f/mindisk",
      slotsFile: "/f/slots",
      stateDir: "/h/.local/state/machine-gate",
      sharedPollMs: 250,
      readTimeoutMs: 3000,
    });
    // A lock the environment sets is a plain override of the settings' lock: the settings' disturbers still guard its measures.
    expect(settingsOf({ TESTGATE_LOCK: "/t" }, set)).toMatchObject({ disturbersFile: "/f/disturbers", disturbersRequired: true, stateDir: "/t.state" });
    expect(settingsOf({}, { ...testgate, stateDir: undefined }).stateDir).toBe("/h/.local/state/machine-gate/lock.state");
  });
});

describe("a run under a settings file", () => {
  it("refuses to run when its settings file is malformed: one line naming the file and the line, exit 2, nothing queued", async () => {
    const fake = machine();
    const file = join(dirname(fake.lock), "bad.settings");
    writeFileSync(file, "prefix = KILN_\nload = 3\n");
    fake.env["MACHINE_GATE_SETTINGS"] = file;
    expect(await runs(fake, ["x"])).toBe(2);
    expect([fake.err, fake.commands, events(fake)]).toStrictEqual([[`error: machine-gate: ${file}:2: unknown key 'load'; the command was not run`], [], []]);
  });

  it("reads every variable with its prefix: the class, the session, the ceiling, the holder and the GPU's marker, another prefix's left alone", async () => {
    const fake = machine();
    const dir = dirname(fake.lock);
    const file = join(dir, "test.settings");
    writeFileSync(file, `prefix = TESTGATE_\nlock = ${join(dir, "machine-lock")}\nmemory_floor = 40\nlight_slots = 1\n`);
    const lock = join(dir, "testgate-lock");
    mkdirSync(join(dir, "keep"), { recursive: true });
    let given: Readonly<Record<string, string>> = {};
    const io: RunIo = {
      ...fake.io,
      env: { MACHINE_GATE_SETTINGS: file, TESTGATE_LOCK: lock, TESTGATE_POLL: "1", TESTGATE_CLASS: "light", TESTGATE_SESSION: "named", TESTGATE_LOAD_CEILING: "0.5", TESTGATE_GPU: "inherited", KILN_CLASS: "measure", KILN_HELD: "kept" },
      start: (command, rest, env, tool) => {
        given = env;
        const child = fake.io.start(command, rest, env, tool);
        fake.end(0);
        return child;
      },
    };
    // The load of 1.0 is over the variable's ceiling of 0.5 for one poll, then the variable goes.
    fake.steps.push(() => {
      fake.readings.load = "0.4";
    });
    expect(await run(["p", "--gpu", "x"], io)).toBe(0);
    expect([given["TESTGATE_HELD"], given["TESTGATE_GPU"], given["KILN_HELD"], fake.sleeps]).toStrictEqual([`${lock} 100`, `${lock}.gpu 100`, "kept", [1000]]);
    const started = logged({ ...fake, state: `${lock}.state` }).find((record) => record["event"] === "started");
    expect([started?.["runClass"], started?.["session"], started?.["place"]]).toStrictEqual(["light", "named", `${lock}.light.1`]);
    expect(fake.err[0]).toBe("machine-gate: waiting, light on the GPU (load over its ceiling, free memory 50% of at least 40%, free disk 50.00 GiB of at least 12 GiB, load 1.0 of at most 0.5, lock held by: nobody, GPU held by: nobody)");
  });
});

/** The tools' README, whose schema and variables tables the code's tables must give. */
const README = fileURLToPath(new URL("../README.md", import.meta.url));

/** The section `marker` of `file` (`section`), or its refusal. */
function between(file: string, marker: string): string {
  const read = section(readFileSync(file, "utf8"), marker);
  return "text" in read ? read.text : read.error;
}

describe("the settings' documented schema", () => {
  it("is the README's tables, written from the code's key table and variable table, so that neither can drift", () => {
    expect([between(README, "settings-keys"), between(README, "settings-variables")]).toStrictEqual([schemaTable(), variablesTable()]);
  });

  it("gives every default its basis, a source, our choice or an estimate to check, and every key without one its meaning", () => {
    const unsaid = Object.entries(KEYS).filter(([, entry]) => !(entry.fallback === undefined ? /^none: ./u : /^(?:our choice: |estimate, to check: |the tool's name)/u).test(entry.basis));
    expect([Object.keys(KEYS).length, unsaid]).toStrictEqual([25, []]);
  });

  it("lists in the README every refusal of the disturbers file, written from the one reason table", () => {
    expect(between(README, "disturbers-refusals")).toBe(refusalsList());
  });

  it("states in the README the comment rule the parser keeps: a # after a value is part of it", () => {
    const value = parsed("disturbers_file = d # x\n");
    const text = readFileSync(README, "utf8").replace(/\n */gu, " ");
    const said = "a `#` starts a comment only as the first character of a line other than a blank: after a value it is part of the value, so that `disturbers_file = d # x` names the file `d # x`";
    expect([typeof value === "string" ? value : value.disturbersFile, text.includes(said)]).toStrictEqual(["/s/d # x", true]);
    // The control: the opposite rule is not in the README, so that the search above can fail.
    expect(text.includes(said.replace("it is part of the value", "it starts a comment"))).toBe(false);
  });

  it("gives in the README the one line --mode show prints, its first word the active mode or base, which no mode may be named", () => {
    const text = readFileSync(README, "utf8").replace(/\n */gu, " ");
    const said = "`--mode show` prints one line for a script to read, `<mode> (<how>)`: the active mode, or `base` when no mode applies (so no mode may be named `base`), then what chose it";
    expect([text.includes(said), text.includes("prints the mode alone")]).toStrictEqual([true, false]);
  });

  it("writes the exit codes from the code's one table, a command's own 2 said to read as a refusal does", () => {
    expect([between(README, "exit-codes"), exitsSection().includes("or the command's own 2")]).toStrictEqual([exitsSection(), true]);
  });

  it("writes every block the README takes from the code with no tag outside code, which a page would drop", () => {
    // Code spans removed, what is left is what a page renders as text: a < opening a word is a tag it drops.
    const prose = (block: string): string => block.replaceAll(/`[^`\n]*`/gu, "");
    const tags = [refusalsList(), schemaTable(), variablesTable(), rulesTable(), exitsSection()].flatMap((block) => prose(block).match(/<[a-z/][^>]*>/giu) ?? []);
    expect(tags).toStrictEqual([]);
  });

  it("gives each key its type, default, range and example, and each variable what it sets", () => {
    const keys = schemaTable().split("\n");
    expect(keys.slice(0, 2)).toStrictEqual(["| Key | Type | Default | Range | Example | In a mode | Basis |", "| --- | --- | --- | --- | --- | --- | --- |"]);
    expect(keys).toContain("| `idle_share` | number | `2` | a share of one core in percent, above 0 and at most 100: digits, then at most one point and one digit | `5` | yes | estimate, to check: an app at rest uses a few percent of one core at most |");
    expect(variablesTable()).toContain("| `<prefix>LOCK` | The lock, in place of the settings': an absolute path; its store is then beside it, its path with `.state` added |");
    expect(variablesTable()).toContain("| `<prefix>HELD` | Set by the lock for its command: the lock and the supervisor's pid, by which a nested run under the same lock is refused |");
    expect(keys).toContain("| `tolerate` | names | none | a list of process names, separated by commas, each given once, each as a process is (calm_process) | `Media Player, Chat` | yes | none: no app tolerated |");
    expect(keys).toContain("| `state_dir` | path | `~/.local/state/machine-gate` | a path: absolute, under `~/`, or relative to the settings file's directory | `~/.cache/acme-gate` | no | our choice: the state directory of the XDG Base Directory specification |");
    expect(Object.entries(KEYS).filter(([, entry]) => entry.modal).map(([key]) => key)).toStrictEqual(["poll", "idle_share", "memory_floor", "load_ceiling", "disk_floor", "light_slots", "tolerate"]);
    expect(keys.length).toBe(2 + Object.keys(KEYS).length + 1);
    expect(variablesTable().split("\n")).toContain("| `<prefix>SESSION` | The run's label in the log and the queue, its checkout when unset |");
    expect(variablesTable().split("\n").length).toBe(2 + VARIABLES.length + 1);
  });
});

/** The invented project's settings and disturbers files, the generic path's second instance. */
const ORCHARD = fileURLToPath(new URL("fixtures/settings/orchard.settings", import.meta.url));

describe("a settings file's modes", () => {
  /**
   * The settings of `text` as `/s/lock.settings`, home `/h`.
   * @throws {Error} their refusal, so that a test of them fails on it.
   */
  function sure(text: string): Settings {
    const result = parsed(text);
    if (typeof result === "string") {
      throw new Error(result);
    }
    return result;
  }

  it("hold the keys each section sets, apart from the base's, an empty section included", () => {
    const settings = sure("light_slots = 3\ntolerate = A\n[mode quiet]\ntolerate = A, B\nidle_share = 9\n# a comment\n\n[mode plain]\n[mode busy]\nlight_slots = 1\n");
    expect([settings.lightSlots, settings.tolerate, settings.modes]).toStrictEqual([
      3,
      "A",
      new Map([
        ["quiet", { tolerate: "A, B", idleTenths: 90 }],
        ["plain", {}],
        ["busy", { lightSlots: 1 }],
      ]),
    ]);
  });

  it("merge one mode over the base, field by field, and give the base for none", () => {
    const settings = sure("light_slots = 3\nmemory_floor = 40\n[mode quiet]\ntolerate = A\nmemory_floor = 10\n[mode plain]\n");
    const { modes, ...base } = settings;
    expect(modes.size).toBe(2);
    expect(merged(settings, modes.get("quiet"))).toStrictEqual({ ...settings, tolerate: "A", memoryFloorPercent: 10 });
    expect([merged(settings, modes.get("plain")), merged(settings, undefined)]).toStrictEqual([settings, settings]);
    expect(merged(settings, modes.get("quiet")).lightSlots).toBe(base.lightSlots);
  });

  it("keep the base's tolerated apps under a mode that names none, its other keys merged", () => {
    const settings = sure("tolerate = A\n[mode plain]\n[mode busy]\nlight_slots = 1\n");
    const plain = settings.modes.get("plain");
    const busy = settings.modes.get("busy");
    // Compared outside the Map, key by key: a Map's values are compared without the strict check, which misses a key set to undefined.
    expect([plain, busy]).toStrictEqual([{}, { lightSlots: 1 }]);
    expect([plain === undefined ? "none" : Object.keys(plain), busy === undefined ? "none" : Object.keys(busy)]).toStrictEqual([[], ["lightSlots"]]);
    expect([merged(settings, plain), merged(settings, busy)]).toStrictEqual([settings, { ...settings, lightSlots: 1 }]);
    expect([merged(settings, plain).tolerate, merged(settings, busy).tolerate]).toStrictEqual(["A", "A"]);
  });

  it("read a list of names as the processes it names, none for no list", () => {
    expect([namesOf("A, B c,D"), namesOf(undefined)]).toStrictEqual([["A", "B c", "D"], []]);
  });
});

describe("an invented project's settings file", () => {
  /** A fake machine under a copy of the invented project's settings, its home and every path in a directory of its own. */
  function orchard(): { readonly fake: ReturnType<typeof machine>; readonly dir: string; readonly state: string } {
    const fake = machine();
    const dir = realDir("lock-orchard-");
    copyFileSync(ORCHARD, join(dir, "orchard.settings"));
    copyFileSync(join(dirname(ORCHARD), "orchard.disturbers"), join(dir, "orchard.disturbers"));
    for (const key of Object.keys(fake.env)) {
      fake.env[key] = undefined;
    }
    fake.env["MACHINE_GATE_SETTINGS"] = join(dir, "orchard.settings");
    fake.home = dir;
    return { fake, dir, state: join(dir, ".local", "state", "orchard") };
  }

  /** Runs the invented project's `--mode` command `args` on `fake`; its exit code. */
  function mode(fake: ReturnType<typeof machine>, ...args: string[]): Promise<number> {
    return run(["orchard-gate", "--mode", ...args], fake.io);
  }

  /** The invented project's bundle path of the app `app`. */
  const bundle = (app: string): string => `/Applications/${app}.app/Contents/MacOS/${app}`;

  it("reads back as its own prefix, name, thresholds, paths and modes", () => {
    const dir = dirname(ORCHARD);
    expect(loadSettings({}, "/home/grower", ORCHARD)).toStrictEqual({
      settings: {
        prefix: "ORCHARD_",
        name: "orchard-gate",
        lock: join(dir, "orchard.lock"),
        stateDir: "/home/grower/.local/state/orchard",
        pollMs: 500,
        sharedPollMs: 250,
        readTimeoutMs: 3000,
        idleTenths: 75,
        memoryFloorPercent: 20,
        memoryFloorFile: undefined,
        loadCeiling: 900,
        loadCeilingFile: undefined,
        diskFloorHundredths: 350,
        diskFloorFile: undefined,
        lightSlots: 4,
        lightSlotsFile: undefined,
        disturbersFile: join(dir, "orchard.disturbers"),
        calmProcess: "Lantern Daemon",
        tolerate: undefined,
        modes: new Map([
          ["night", { tolerate: "Bramble Player", loadCeiling: 1200 }],
          ["harvest", { pollMs: 750, memoryFloorPercent: 60, lightSlots: 1, idleTenths: 10 }],
        ]),
        rules: [],
        prioritiesFile: undefined,
        urgentFloor: undefined,
        heartbeatFile: undefined,
        heartbeatMaxAgeMs: undefined,
        staleFloor: "closed",
        holdHeavyFile: undefined,
      },
    });
  });

  it("drives a run by its poll, its read timeout and its load ceiling, its store under its own home", async () => {
    const { fake, dir, state } = orchard();
    fake.readings.load = "9.5";
    fake.steps.push(() => {
      fake.readings.load = "8.9";
    });
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect([fake.sleeps, fake.commands.map((one) => one.command), new Set(fake.timeouts.filter((one) => one.startsWith("/usr/bin/env LC_ALL=C /usr/sbin/sysctl ")))]).toStrictEqual([[500], [["x"]], new Set(["/usr/bin/env LC_ALL=C /usr/sbin/sysctl -n vm.loadavg @ 3000"])]);
    expect(logged({ ...fake, state }).map((record) => record["event"])).toStrictEqual(["waiting", "started", "ended"]);
    expect(existsSync(join(dir, "orchard.lock"))).toBe(false);
  });

  it("sets, shows and clears its mode in one file of its store, refusing a mode it does not define, naming those it does", async () => {
    const { fake, state } = orchard();
    expect(await mode(fake, "show")).toBe(0);
    expect(await mode(fake, "set", "night")).toBe(0);
    expect([readFileSync(join(state, "mode"), "utf8"), await mode(fake, "show")]).toStrictEqual(["night\n", 0]);
    expect(await mode(fake, "set", "winter")).toBe(2);
    expect(await mode(fake, "clear")).toBe(0);
    expect([existsSync(join(state, "mode")), await mode(fake, "show")]).toStrictEqual([false, 0]);
    expect([fake.out, fake.err]).toStrictEqual([["base (the settings give no rule)\n", "night (set by --mode set)\n", "base (the settings give no rule)\n"], ["error: orchard-gate: unknown mode 'winter'; the settings define: night, harvest (see: orchard-gate --help)"]]);
  });

  it("never writes a mode, nor runs, in a store others may write in, saying why; its own store again, it does both", async () => {
    const { fake, state } = orchard();
    mkdirSync(state, { recursive: true, mode: 0o700 });
    shut(state, 0o777);
    const why = `error: orchard-gate: the store ${state} cannot be used: ${state} is writable by others`;
    expect(await mode(fake, "set", "night")).toBe(2);
    expect(await runs(fake, ["--light", "x"])).toBe(2);
    // A refusal of the store, so no usage hint, from the mode as from the run.
    expect([existsSync(join(state, "mode")), fake.err]).toStrictEqual([false, [`${why}; no mode set`, `${why}; the command was not run`]]);
    // The control: the same store made this user's alone again takes both.
    chmodSync(state, 0o700);
    expect([await mode(fake, "set", "night"), readFileSync(join(state, "mode"), "utf8")]).toStrictEqual([0, "night\n"]);
  });

  it("says a write or a removal of its mode the file system refuses in one line, exit 1, the mode as it was", async () => {
    const { fake, state } = orchard();
    // A directory stands where the mode file goes: no rename lands over it, no removal of a file takes it.
    mkdirSync(join(state, "mode", "kept"), { recursive: true, mode: 0o700 });
    /** What the file system says of `act`, read apart from the command. */
    const said = (act: () => void): string => {
      try {
        act();
      } catch (error: unknown) {
        return error instanceof Error ? error.message : "";
      }
      return "";
    };
    // The temporary the command writes through, by the fake's token.
    const temporary = join(state, "mode.tok-en-1");
    writeFileSync(temporary, "night\n");
    const renamed = said(() => {
      renameSync(temporary, join(state, "mode"));
    });
    rmSync(temporary);
    const removed = said(() => {
      rmSync(join(state, "mode"), { force: true });
    });
    expect([renamed === "", removed === ""]).toStrictEqual([false, false]);
    expect([await mode(fake, "set", "night"), await mode(fake, "clear")]).toStrictEqual([1, 1]);
    expect(fake.err).toStrictEqual([
      `error: orchard-gate: the mode cannot be written in ${state}: ${renamed}; the mode is as it was`,
      `error: orchard-gate: the mode cannot be written in ${state}: ${removed}; the mode is as it was`,
    ]);
    expect([readdirSync(state).filter((one) => one.startsWith("mode")), readdirSync(join(state, "mode"))]).toStrictEqual([["mode"], ["kept"]]);
  });

  it("says a store it cannot make in one line, exit 1, nothing made", async () => {
    const { fake, state } = orchard();
    // A file stands where the store's directory goes.
    mkdirSync(dirname(state), { recursive: true });
    writeFileSync(state, "notes");
    const made = (() => {
      try {
        mkdirSync(state, { recursive: true, mode: 0o700 });
      } catch (error: unknown) {
        return error instanceof Error ? error.message : "";
      }
      return "";
    })();
    expect([made === "", await mode(fake, "set", "night"), readFileSync(state, "utf8")]).toStrictEqual([false, 1, "notes"]);
    expect(fake.err).toStrictEqual([`error: orchard-gate: the mode cannot be written in ${state}: ${made}; the mode is as it was`]);
  });

  it("writes its mode file whole, by a rename, and shows a mode file it cannot use as the base, saying why", async () => {
    const { fake, state } = orchard();
    expect(await mode(fake, "set", "harvest")).toBe(0);
    expect(readdirSync(state).filter((one) => one.startsWith("mode"))).toStrictEqual(["mode"]);
    writeFileSync(join(state, "mode"), "winter\n");
    expect(await mode(fake, "show")).toBe(0);
    for (const text of ["", "Night\n", "night", "night\nharvest\n"]) {
      writeFileSync(join(state, "mode"), text);
      expect([text, await mode(fake, "show")]).toStrictEqual([text, 0]);
    }
    expect(await mode(fake, "clear")).toBe(0);
    expect(await mode(fake, "clear")).toBe(0);
    expect([fake.out, fake.err]).toStrictEqual([["base (the mode file names 'winter', which the settings do not define; the settings give no rule)\n", ...Array<string>(4).fill("base (the mode file holds no mode name; the settings give no rule)\n")], []]);
  });

  it("refuses every other form of its mode command as a usage error, naming the one form", async () => {
    const { fake, state } = orchard();
    for (const args of [[], ["set"], ["set", "night", "harvest"], ["show", "night"], ["clear", "now"], ["list"]]) {
      expect([args, await mode(fake, ...args)]).toStrictEqual([args, 2]);
    }
    expect([new Set(fake.err), fake.out, existsSync(join(state, "mode"))]).toStrictEqual([new Set(["error: orchard-gate: --mode takes set <name>, show or clear (see: orchard-gate --help)"]), [], false]);
  });

  it("admits a measure beside the app its mode tolerates, idle under its own share, and guards it at its shared poll", async () => {
    const { fake } = orchard();
    expect(await mode(fake, "set", "night")).toBe(0);
    fake.readings.processes = [`  704     1 ${bundle("Bramble Player")}`];
    fake.readings.ps = ` 5.0 ${bundle("Bramble Player")}\n`;
    fake.steps.push(() => {
      fake.end(0);
    });
    expect(await runs(fake, ["--measure", "x"], 0)).toBe(0);
    // Each reading three times: once to admit it, once as the guard starts, once after the command's end (the step its
    // one sleep runs), from the admission's poll and the guard's loop; the listing once more before anything is
    // written, to refuse a disturber named as the lock's own process.
    expect([fake.err, fake.sleeps, fake.queries.filter((one) => one === SHARES_ARGS.join(" ")).length, fake.queries.filter((one) => one === LIST_ARGS.join(" ")).length]).toStrictEqual([[], [250], 3, 4]);
  });

  it("makes a measure wait for the same app while no mode tolerates it, and admits it at the poll that reads the mode set", async () => {
    const { fake, state } = orchard();
    fake.readings.processes = [`  704     1 ${bundle("Bramble Player")}`];
    fake.readings.ps = ` 5.0 ${bundle("Bramble Player")}\n`;
    fake.steps.push(() => {
      writeFileSync(join(state, "mode"), "night\n");
    });
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    expect([fake.sleeps[0], logged({ ...fake, state }).map((record) => record["event"])]).toStrictEqual([500, ["waiting", "started", "ended"]]);
  });

  it("makes a measure wait for the app its mode tolerates above its idle share: the control", async () => {
    const { fake, state } = orchard();
    expect(await mode(fake, "set", "night")).toBe(0);
    fake.readings.processes = [`  704     1 ${bundle("Bramble Player")}`];
    fake.readings.ps = ` 7.5 ${bundle("Bramble Player")}\n`;
    fake.steps.push(() => {
      fake.readings.ps = ` 7.4 ${bundle("Bramble Player")}\n`;
    });
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    const waiting = logged({ ...fake, state }).find((one) => one["event"] === "waiting");
    expect([fake.sleeps[0], waiting?.["why"]]).toStrictEqual([500, "Bramble Player is running, busy (7.5% of one core, idle under 7.5%)"]);
  });

  it("keeps the mode a measure was admitted under while it runs: a mode set during its run changes neither what it tolerates nor its idle share", async () => {
    for (const [during, code] of [["harvest", 0], ["", 3]] as const) {
      const { fake, state } = orchard();
      expect(await mode(fake, "set", "night")).toBe(0);
      fake.readings.processes = [`  704     1 ${bundle("Bramble Player")}`];
      fake.readings.ps = ` 5.0 ${bundle("Bramble Player")}\n`;
      // The command ends at once; the reading after the guard's first wait, once the mode has changed, is the one that would see it.
      fake.steps.push(() => {
        if (during === "") {
          rmSync(join(state, "mode"));
        } else {
          writeFileSync(join(state, "mode"), `${during}\n`);
        }
      });
      expect([during, await runs(fake, ["--measure", "x"], code), fake.err, fake.sleeps]).toStrictEqual([during, code, [], [250]]);
    }
  });

  it("reads its mode's thresholds and poll at each poll: a light run held by its mode's memory floor sleeps its mode's poll, and goes once the mode is cleared", async () => {
    const { fake, state } = orchard();
    expect(await mode(fake, "set", "harvest")).toBe(0);
    fake.steps.push(() => {
      rmSync(join(state, "mode"));
    });
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect([fake.sleeps, fake.err]).toStrictEqual([[750], ["orchard-gate: waiting, light (free memory under its floor, free memory 50% of at least 60%, free disk 50.00 GiB of at least 3.5 GiB, load 1.0 of at most 9, lock held by: nobody)"]]);
  });

  it("says once that its mode file names a mode it does not define, and runs under the base", async () => {
    const { fake, state } = orchard();
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "mode"), "winter\n");
    fake.readings.load = "9.5";
    fake.steps.push(
      () => undefined,
      () => {
        fake.readings.load = "1.0";
      },
    );
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect([fake.err.filter((line) => !line.includes("waiting")), fake.sleeps]).toStrictEqual([["orchard-gate: the mode file names 'winter', which the settings do not define: the base settings apply"], [500, 500]]);
  });

  it("says a mode file it cannot use again after it was mended and broken again, and nothing while it is sound", async () => {
    const { fake, state } = orchard();
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "mode"), "winter\n");
    // Over the night mode's ceiling too, so that the run waits through every change of the file.
    fake.readings.load = "13";
    fake.steps.push(
      () => {
        writeFileSync(join(state, "mode"), "night\n");
      },
      () => {
        rmSync(join(state, "mode"));
        mkdirSync(join(state, "mode"));
      },
      () => {
        fake.readings.load = "1.0";
      },
    );
    expect(await runs(fake, ["--light", "x"])).toBe(0);
    expect(fake.err.filter((line) => !line.includes("waiting"))).toStrictEqual(["orchard-gate: the mode file names 'winter', which the settings do not define: the base settings apply", `orchard-gate: the mode file ${join(state, "mode")} cannot be read (is a directory): the base settings apply`]);
  });

  it("names no mode in its refusal when the settings define none", async () => {
    const { fake } = orchard();
    const file = join(realDir("lock-plain-"), "plain.settings");
    writeFileSync(file, "name = plain-gate\n");
    fake.env["MACHINE_GATE_SETTINGS"] = file;
    expect(await run(["plain-gate", "--mode", "set", "night"], fake.io)).toBe(2);
    expect(fake.err).toStrictEqual(["error: plain-gate: unknown mode 'night'; the settings define no mode (see: plain-gate --help)"]);
  });

  it("makes a measure wait while its calm process runs", async () => {
    const { fake, state } = orchard();
    fake.readings.processes = [`  706     1 /opt/lantern/Lantern Daemon`];
    fake.steps.push(() => {
      fake.readings.processes = [];
    });
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    const record = logged({ ...fake, state }).find((one) => one["event"] === "waiting");
    expect(record?.["why"]).toBe("Lantern Daemon is running");
  });

  it("never tolerates its calm process, even under a mode that names it while it is idle: the measure waits until it is gone", async () => {
    const { fake, dir, state } = orchard();
    writeFileSync(join(dir, "orchard.settings"), `${readFileSync(ORCHARD, "utf8")}\n[mode lantern]\ntolerate = Lantern Daemon, Bramble Player\n`);
    expect(await mode(fake, "set", "lantern")).toBe(0);
    fake.readings.processes = [`  707     1 ${bundle("Lantern Daemon")}`];
    fake.readings.ps = ` 0.0 ${bundle("Lantern Daemon")}\n`;
    fake.steps.push(() => {
      fake.readings.processes = [];
    });
    expect(await runs(fake, ["--measure", "x"])).toBe(0);
    const record = logged({ ...fake, state }).find((one) => one["event"] === "waiting");
    expect([fake.sleeps[0], record?.["why"]]).toStrictEqual([500, "Lantern Daemon is running"]);
  });

  it("tolerates an idle app its mode names beside the calm process's name: the control", async () => {
    const { fake, dir } = orchard();
    writeFileSync(join(dir, "orchard.settings"), `${readFileSync(ORCHARD, "utf8")}\n[mode lantern]\ntolerate = Lantern Daemon, Bramble Player\n`);
    expect(await mode(fake, "set", "lantern")).toBe(0);
    fake.readings.processes = [`  708     1 ${bundle("Bramble Player")}`];
    fake.readings.ps = ` 0.0 ${bundle("Bramble Player")}\n`;
    fake.steps.push(() => {
      fake.end(0);
    });
    expect(await runs(fake, ["--measure", "x"], 0)).toBe(0);
    expect([fake.err, fake.sleeps[0]]).toStrictEqual([[], 250]);
  });

  it("refuses to run on another platform than macOS, in its own name, exit 2, nothing queued", async () => {
    const { fake, dir } = orchard();
    for (const platform of ["linux", "win32", "freebsd"]) {
      expect([platform, await run(["orchard-gate", "--light", "x"], { ...fake.io, platform })]).toStrictEqual([platform, 2]);
    }
    expect([fake.err, fake.commands, existsSync(join(dir, ".local"))]).toStrictEqual([["error: orchard-gate runs on macOS only (this is linux)", "error: orchard-gate runs on macOS only (this is win32)", "error: orchard-gate runs on macOS only (this is freebsd)"], [], false]);
  });

  it("prints the usage for --help alone under any refusal before it, the refusal on stderr, exit 2", async () => {
    const { fake } = orchard();
    expect(await run(["orchard-gate", "--help"], { ...fake.io, platform: "linux" })).toBe(2);
    fake.env["MACHINE_GATE_SETTINGS"] = "/no/such.settings";
    expect(await run(["orchard-gate", "--help"], fake.io)).toBe(2);
    expect(await run(["orchard-gate", "--help", "x"], fake.io)).toBe(2);
    expect([fake.err, fake.out.map((usage) => usage.split("\n")[0])]).toStrictEqual([
      [
        "error: orchard-gate runs on macOS only (this is linux)",
        "error: machine-gate: /no/such.settings: the settings file MACHINE_GATE_SETTINGS names does not exist; the command was not run",
        "error: machine-gate: /no/such.settings: the settings file MACHINE_GATE_SETTINGS names does not exist; the command was not run",
      ],
      ["usage: orchard-gate [--light | --heavy | --measure] [--gpu] [--] <command> [<argument>...]", "usage: orchard-gate [--light | --heavy | --measure] [--gpu] [--] <command> [<argument>...]"],
    ]);
  });

  it("prints no usage under a refusal of one word that is not --help", async () => {
    const { fake } = orchard();
    expect(await run(["orchard-gate", "x"], { ...fake.io, platform: "linux" })).toBe(2);
    expect([fake.err, fake.out]).toStrictEqual([["error: orchard-gate runs on macOS only (this is linux)"], []]);
  });

  it("refuses to run on another platform in the default name without a settings file", async () => {
    const { fake } = orchard();
    fake.env["MACHINE_GATE_SETTINGS"] = undefined;
    fake.env["XDG_CONFIG_HOME"] = join(realDir("lock-none-"), "missing");
    expect(await run(["machine-gate", "x"], { ...fake.io, platform: "linux" })).toBe(2);
    expect(fake.err).toStrictEqual(["error: machine-gate runs on macOS only (this is linux)"]);
  });
});

/** The second invented project's settings: its modes chosen by rules. */
const MEADOW = fileURLToPath(new URL("fixtures/settings/meadow.settings", import.meta.url));

describe("a second invented project's rules", () => {
  /** A fake machine under a copy of the second invented project's settings, its home and every path its own. */
  function meadow(): { readonly fake: ReturnType<typeof machine>; readonly dir: string; readonly state: string } {
    const fake = machine();
    const dir = realDir("lock-meadow-");
    copyFileSync(MEADOW, join(dir, "meadow.settings"));
    copyFileSync(join(dirname(MEADOW), "meadow.disturbers"), join(dir, "meadow.disturbers"));
    for (const key of Object.keys(fake.env)) {
      fake.env[key] = undefined;
    }
    fake.env["MACHINE_GATE_SETTINGS"] = join(dir, "meadow.settings");
    fake.home = dir;
    return { fake, dir, state: join(dir, ".local", "state", "meadow") };
  }

  /** How far ahead of the fake machine's clock the local time `hours`:`minutes`:`seconds` of 2026-12-21 is, in ms. */
  function ahead(hours: number, minutes: number, seconds = 0): number {
    return new Date(2026, 11, 21, hours, minutes, seconds).getTime() - START;
  }

  /** Runs the second invented project's `--mode` command `args` on `fake` at the local time `ms` ahead of its clock. */
  function mode(fake: ReturnType<typeof machine>, ms: number, ...args: string[]): Promise<number> {
    return run(["meadow-gate", "--mode", ...args], { ...fake.io, now: () => fake.io.now() + ms });
  }

  /** A listing line of the process `name`, as the fake machine's `ps` gives one. */
  const listing = (pid: number, name: string): string => `${String(pid).padStart(5)}     1 /Applications/${name}.app/Contents/MacOS/${name}`;

  it("read back as rules in their order, each with its line", () => {
    const read = loadSettings({}, "/home/meadow", MEADOW);
    expect("error" in read ? read.error : read.settings.rules).toStrictEqual([
      { kind: "running", names: ["Loom Editor", "Kiln Render"], mode: "quiet", line: 22 },
      { kind: "window", from: 22 * 60 + 30, to: 6 * 60 + 15, mode: "night", line: 23 },
      { kind: "default", mode: "day", line: 24 },
    ]);
  });

  it("show which rule chose the mode: the window at its edges, a minute either side, and the default", async () => {
    const { fake } = meadow();
    for (const [hours, minutes] of [[22, 29], [22, 30], [22, 31], [23, 59], [0, 0], [6, 14], [6, 15], [6, 16], [12, 0]] as const) {
      expect([hours, minutes, await mode(fake, ahead(hours, minutes, 30), "show")]).toStrictEqual([hours, minutes, 0]);
    }
    expect([fake.out, fake.err]).toStrictEqual([
      [
        "day (rule 3, line 24: the default)\n",
        "night (rule 2, line 23: 22:30-06:15 holds 22:30)\n",
        "night (rule 2, line 23: 22:30-06:15 holds 22:31)\n",
        "night (rule 2, line 23: 22:30-06:15 holds 23:59)\n",
        "night (rule 2, line 23: 22:30-06:15 holds 00:00)\n",
        "night (rule 2, line 23: 22:30-06:15 holds 06:14)\n",
        "day (rule 3, line 24: the default)\n",
        "day (rule 3, line 24: the default)\n",
        "day (rule 3, line 24: the default)\n",
      ],
      [],
    ]);
  });

  it("show the first rule that holds: an app running before the night, read exactly", async () => {
    const { fake } = meadow();
    fake.readings.processes = [listing(901, "Kiln Render")];
    expect(await mode(fake, ahead(23, 0), "show")).toBe(0);
    fake.readings.processes = [listing(902, "Kiln Render Helper"), listing(903, "Loom")];
    expect(await mode(fake, ahead(23, 0), "show")).toBe(0);
    expect(fake.out).toStrictEqual(["quiet (rule 1, line 22: Kiln Render is running)\n", "night (rule 2, line 23: 22:30-06:15 holds 23:00)\n"]);
  });

  it("let the manual override win over every rule, and clear return to them", async () => {
    const { fake, state } = meadow();
    fake.readings.processes = [listing(904, "Loom Editor")];
    expect(await mode(fake, ahead(23, 0), "set", "day")).toBe(0);
    expect(await mode(fake, ahead(23, 0), "show")).toBe(0);
    expect(await mode(fake, ahead(23, 0), "clear")).toBe(0);
    expect([existsSync(join(state, "mode")), await mode(fake, ahead(23, 0), "show")]).toStrictEqual([false, 0]);
    expect(fake.out).toStrictEqual(["day (set by --mode set)\n", "quiet (rule 1, line 22: Loom Editor is running)\n"]);
  });

  it("show the base when the processes a rule reads cannot be seen, saying which rule and why, and the rules after a mode file it cannot use", async () => {
    const { fake, state } = meadow();
    fake.readings.listed = false;
    expect(await mode(fake, ahead(12, 0), "show")).toBe(0);
    fake.readings.listed = true;
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "mode"), "winter\n");
    expect(await mode(fake, ahead(12, 0), "show")).toBe(0);
    expect(fake.out).toStrictEqual(["base (rule 1, line 22, cannot be read: ps could not start (ENOENT))\n", "day (the mode file names 'winter', which the settings do not define; rule 3, line 24: the default)\n"]);
  });

  it("show the base when no rule holds", async () => {
    const { fake, dir } = meadow();
    writeFileSync(join(dir, "meadow.settings"), "prefix = MEADOW_\nname = meadow-gate\nstate_dir = ~/.local/state/meadow\n[mode night]\n[rules]\nwindow = 22:30-06:15 -> night\n");
    expect(await mode(fake, ahead(12, 0), "show")).toBe(0);
    expect(fake.out).toStrictEqual(["base (no rule holds)\n"]);
  });

  it("choose the mode at each admission poll: a measure waits beside the player by day and starts at the poll that reads the night", async () => {
    const { fake, state } = meadow();
    fake.readings.processes = [listing(905, "Reed Player")];
    fake.readings.ps = ` 0.5 /Applications/Reed Player.app/Contents/MacOS/Reed Player\n`;
    // Ten seconds before the night, polled every five: the third poll reads it.
    expect(await runs(fake, ["--measure", "x"], 0, ahead(22, 29, 50))).toBe(0);
    expect([fake.sleeps.filter((ms) => ms === 5000).length, logged({ ...fake, state }).map((record) => record["event"]), waits({ ...fake, state })]).toStrictEqual([2, ["waiting", "started", "ended"], [["calm", "Reed Player is running"]]]);
  });

  it("make a measure wait in the day for the player the night alone tolerates: the control", async () => {
    const { fake, state } = meadow();
    fake.readings.processes = [listing(906, "Reed Player")];
    fake.readings.ps = ` 0.5 /Applications/Reed Player.app/Contents/MacOS/Reed Player\n`;
    fake.steps.push(() => undefined, () => undefined, () => {
      fake.readings.processes = [];
    });
    expect(await runs(fake, ["--measure", "x"], 0, ahead(12, 0))).toBe(0);
    expect([fake.sleeps.filter((ms) => ms === 5000).length, waits({ ...fake, state })]).toStrictEqual([3, [["calm", "Reed Player is running"]]]);
  });

  it("say once while a rule's processes cannot be seen that the base applies, and run under the base", async () => {
    const { fake } = meadow();
    fake.readings.listed = false;
    fake.readings.load = "99.0";
    fake.steps.push(() => undefined, () => {
      fake.readings.listed = true;
      fake.readings.load = "1.0";
    });
    expect(await runs(fake, ["--light", "x"], 0, ahead(12, 0))).toBe(0);
    expect(fake.err.filter((line) => !line.includes("waiting"))).toStrictEqual(["meadow-gate: rule 1, line 22, cannot be read: ps could not start (ENOENT): the base settings apply"]);
  });
});

describe("the home", () => {
  it("is the user database's entry's, an empty one, a relative one or none read as no home", () => {
    expect([
      passwdHome(() => ({ homedir: "/home/grower" })),
      passwdHome(() => ({ homedir: "" })),
      passwdHome(() => ({ homedir: "home/grower" })),
      passwdHome(() => ({ homedir: "./grower" })),
      passwdHome(() => {
        throw new Error("ENOENT: no such file or directory, uv_os_get_passwd");
      }),
    ]).toStrictEqual(["/home/grower", undefined, undefined, undefined, undefined]);
  });
});

describe("the settings' quantities", () => {
  it("are each parsed once, where the file is read, into the whole units the run uses", () => {
    const text = ["poll = 0.25", "shared_poll = 0.5", "read_timeout = 3.5", "idle_share = 7.5", "memory_floor = 25", "load_ceiling = 7.05", "disk_floor = 12.25", "light_slots = 3", ""].join("\n");
    const read = parseSettings(text, "/s/lock.settings", undefined);
    const got = "settings" in read ? read.settings : read.error;
    expect(typeof got === "string" ? got : [got.pollMs, got.sharedPollMs, got.readTimeoutMs, got.idleTenths, got.memoryFloorPercent, got.loadCeiling, got.diskFloorHundredths, got.lightSlots]).toStrictEqual([250, 500, 3500, 75, 25, 705, 1225, 3]);
    const off = parseSettings("load_ceiling = off\n", "/s/lock.settings", undefined);
    expect("settings" in off ? off.settings.loadCeiling : off.error).toBe("off");
  });

  it("are each its default's, parsed alike, in a file that sets none", () => {
    const base = defaults(undefined);
    expect([base.pollMs, base.sharedPollMs, base.readTimeoutMs, base.idleTenths, base.memoryFloorPercent, base.loadCeiling, base.diskFloorHundredths, base.lightSlots]).toStrictEqual([5000, 2000, 10_000, 20, 30, 1500, 1200, 2]);
  });

  it("are parsed in a mode as in the base, only those it sets, and merged over the base's as values", () => {
    const text = ["poll = 2", "", "[mode night]", "poll = 0.5", "memory_floor = 10", "load_ceiling = off", "disk_floor = 3.5", "light_slots = 6", "idle_share = 12.5", "tolerate = Player", ""].join("\n");
    const read = parseSettings(text, "/s/lock.settings", undefined);
    const mode = "settings" in read ? read.settings.modes.get("night") : read.error;
    expect(mode).toStrictEqual({ pollMs: 500, idleTenths: 125, memoryFloorPercent: 10, loadCeiling: "off", diskFloorHundredths: 350, lightSlots: 6, tolerate: "Player" });
    const only = parseSettings("[mode calm]\nlight_slots = 1\n", "/s/lock.settings", undefined);
    const settings = "settings" in only ? only.settings : defaults(undefined);
    expect(merged(settings, settings.modes.get("calm"))).toStrictEqual({ ...settings, lightSlots: 1 });
  });
});

describe("the policy's keys", () => {
  /** What a priority is, written out here so that the code's range is checked, never read back. */
  const PRIORITY = "a whole number from 0 to 100: digits only, no sign, point, exponent or leading zero";
  /** What the heartbeat's most age is, written out the same way. */
  const AGE = "a whole number of seconds from 1 to 86400 (one day): digits only, no sign, point, exponent or leading zero";

  it("refuses each value out of its key's range, at the range's edges and one past them, and every other form of a number", () => {
    const cases: readonly (readonly [string, string, string | undefined])[] = [
      ["urgent_floor", "0", undefined],
      ["urgent_floor", "100", undefined],
      ["urgent_floor", "101", PRIORITY],
      ...["-1", "+1", "-0", "00", "07", "1.0", "1.", ".5", "1e2", "1 0", "0x1", "seventy"].map((value) => ["urgent_floor", value, PRIORITY] as const),
      ["heartbeat_max_age", "1", undefined],
      ["heartbeat_max_age", "86400", undefined],
      ["heartbeat_max_age", "0", AGE],
      ["heartbeat_max_age", "86401", AGE],
      ...["-1", "+1", "01", "1.5", "180.0", "1e3", "1 80", "3m"].map((value) => ["heartbeat_max_age", value, AGE] as const),
      ["stale_floor", "closed", undefined],
      ["stale_floor", "ignore", undefined],
      ...["Closed", "open", "off", "closed # x"].map((value) => ["stale_floor", value, "closed or ignore"] as const),
    ];
    for (const [key, value, why] of cases) {
      // The heartbeat's most age is read beside its file, which it needs.
      const result = parsed(`${key} = ${value}\n${key === "heartbeat_max_age" ? "heartbeat_file = /b\n" : ""}`);
      expect([key, value, typeof result === "string" ? result : undefined]).toStrictEqual([key, value, why === undefined ? undefined : refused(1, `${key}: '${value}' is not ${why}`)]);
    }
  });

  it("parses each value once, into the whole units the run uses", () => {
    const read = parsed("urgent_floor = 0\nheartbeat_file = /b\nheartbeat_max_age = 86400\n");
    expect(typeof read === "string" ? read : [read.urgentFloor, read.heartbeatFile, read.heartbeatMaxAgeMs, read.staleFloor]).toStrictEqual([0, "/b", 86_400_000, "closed"]);
  });

  it("refuses a heartbeat's file without its most age and the age without the file, naming the line of the one given", () => {
    expect([parsed("# x\nheartbeat_file = /b\n"), parsed("heartbeat_max_age = 180\n"), parsed("stale_floor = ignore\n")]).toStrictEqual([
      refused(2, "heartbeat_file is given without heartbeat_max_age: both or neither"),
      refused(1, "heartbeat_max_age is given without heartbeat_file: both or neither"),
      { ...defaults("/h"), staleFloor: "ignore" },
    ]);
  });

  it("are no key a mode may set", () => {
    for (const key of ["priorities_file", "urgent_floor", "heartbeat_file", "heartbeat_max_age", "stale_floor", "hold_heavy_file"]) {
      expect([key, parsed(`[mode a]\n${key} = 1\n`)]).toStrictEqual([key, refused(2, `${key} cannot be set by a mode, only above the first [mode <name>] line`)]);
    }
  });
});

/**
 * A shared machine's real settings file as one installation runs it (2026-12-25), its project's word replaced by
 * `foundry`, its apps' names by invented ones and its opening comment by a generic one, every other character kept: a
 * file written by hand for that machine, which this package must read to the same values.
 */
const FOUNDRY_SETTINGS = [
  "# A lock's settings (src/lock/settings.ts reads them): the prefix of its environment variables, its thresholds,",
  "# and the paths of its files, so that every session's environment and every file path works unchanged. A path",
  "# is absolute, starts ~/, or is relative to this file's directory.",
  "#",
  "prefix = FOUNDRY_RUN_",
  "name = foundry-run",
  "lock = /tmp/foundry-run.lock",
  "state_dir = ~/.local/state/foundry-run",
  "poll = 5",
  "shared_poll = 2",
  "read_timeout = 10",
  "idle_share = 2",
  "memory_floor = 30",
  "memory_floor_file = /tmp/foundry-run.minmem",
  "load_ceiling = 15",
  "load_ceiling_file = /tmp/foundry-run.maxload",
  "disk_floor = 12",
  "disk_floor_file = /tmp/foundry-run.mindisk",
  "light_slots = 2",
  "light_slots_file = /tmp/foundry-run.lightslots",
  "disturbers_file = disturbers",
  "",
  "# Away: the machine is free; a measure may start beside the browser while it is idle.",
  "[mode away]",
  "tolerate = Heron Browser",
  "",
  "# Shared: the owner is at the machine; nothing is tolerated beside a measure.",
  "[mode shared]",
  "",
  "# Which mode applies: the first rule that holds, read at each admission poll. Shared while one of the owner's",
  "# apps runs (each name as ps lists it, as the disturbers file names them), away while none does. `--mode set <name>`",
  "# wins over every rule, and `--mode clear` returns to them.",
  "[rules]",
  "running = Wren Music, Heron Browser, Lark Browser, com.lark.backend -> shared",
  "default = away",
  "",
].join("\n");

/** The keys that installation adds for its policy files, above its first mode: the same file with five lines more from line 22. */
const FOUNDRY_POLICY = FOUNDRY_SETTINGS.replace("disturbers_file = disturbers\n", "disturbers_file = disturbers\npriorities_file = priorities.json\nurgent_floor = 70\nheartbeat_file = /tmp/foundry-run.heartbeat\nheartbeat_max_age = 180\nhold_heavy_file = heavy-prefixes\n");

/** The settings `FOUNDRY_SETTINGS` gives, every value written out here. */
const FOUNDRY_READ: Settings = {
  prefix: "FOUNDRY_RUN_",
  name: "foundry-run",
  lock: "/tmp/foundry-run.lock",
  stateDir: "/h/.local/state/foundry-run",
  pollMs: 5000,
  sharedPollMs: 2000,
  readTimeoutMs: 10_000,
  idleTenths: 20,
  memoryFloorPercent: 30,
  memoryFloorFile: "/tmp/foundry-run.minmem",
  loadCeiling: 1500,
  loadCeilingFile: "/tmp/foundry-run.maxload",
  diskFloorHundredths: 1200,
  diskFloorFile: "/tmp/foundry-run.mindisk",
  lightSlots: 2,
  lightSlotsFile: "/tmp/foundry-run.lightslots",
  disturbersFile: "/s/disturbers",
  calmProcess: undefined,
  tolerate: undefined,
  modes: new Map([
    ["away", { tolerate: "Heron Browser" }],
    ["shared", {}],
  ]),
  rules: [
    { kind: "running", names: ["Wren Music", "Heron Browser", "Lark Browser", "com.lark.backend"], mode: "shared", line: 34 },
    { kind: "default", mode: "away", line: 35 },
  ],
  prioritiesFile: undefined,
  urgentFloor: undefined,
  heartbeatFile: undefined,
  heartbeatMaxAgeMs: undefined,
  staleFloor: "closed",
  holdHeavyFile: undefined,
};

describe("a shared machine's real settings file", () => {
  it("reads to the values its own lock reads, every one written out", () => {
    expect(parsed(FOUNDRY_SETTINGS)).toStrictEqual(FOUNDRY_READ);
  });

  it("reads with its policy keys to the same values, and those keys' own, its rules' lines moved by the keys added", () => {
    expect(parsed(FOUNDRY_POLICY)).toStrictEqual({
      ...FOUNDRY_READ,
      rules: [
        { kind: "running", names: ["Wren Music", "Heron Browser", "Lark Browser", "com.lark.backend"], mode: "shared", line: 39 },
        { kind: "default", mode: "away", line: 40 },
      ],
      prioritiesFile: "/s/priorities.json",
      urgentFloor: 70,
      heartbeatFile: "/tmp/foundry-run.heartbeat",
      heartbeatMaxAgeMs: 180_000,
      holdHeavyFile: "/s/heavy-prefixes",
    });
  });
});
