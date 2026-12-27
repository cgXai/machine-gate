/**
 * The lock's settings file: every threshold and path the run reads, the prefix of the environment variables it reads
 * and the name its messages carry, in one file of `key = value` lines; `KEYS` is its one table, which the parser, the
 * defaults and the README's schema (`schemaTable`, `variablesTable`) come from. A line is blank, a comment (its first character other than a blank is
 * `#`), or one key, `=` and its value, blanks around each dropped; a `#` after a value is part of it. Every key is one
 * of `KEYS`, given once, its value checked as its key says; anything else is refused with one line naming the file
 * and the line, and the run then refuses to run its command (exit 2). A missing file gives the defaults
 * (`defaults`). A path is absolute, starts `~/` (the user's home, as the system's user database gives it, never
 * `$HOME`, so that one user's runs under different environments share one lock), or is relative to the settings
 * file's directory; one under `~/` with no home reads as unset, the lock's own path apart, which is then refused.
 *
 * The file is found through the variable `SETTINGS_VARIABLE`, named with the default prefix since the prefix itself is
 * read from the file; else at the path the lock's entry passes (the private lock's own file); else at the per-user
 * default, `$XDG_CONFIG_HOME/machine-gate/settings`, else `~/.config/machine-gate/settings` (`userSettings`).
 *
 * Each threshold is a value here, which a file the settings name may override at each poll (`memory_floor_file` and
 * its siblings, read again at every poll by `readings.ts`), so that a floor can be raised without a restart; the environment
 * overrides what the settings give for every name of `VARIABLES`, each read with the prefix (`variable`).
 *
 * A `[mode <name>]` line opens a mode, whose keys are set over the base's while it is active (`mode.ts`); the
 * `[rules]` line, given once, opens the rules that choose the active mode, each a line `<kind> = <argument> -> <mode>`
 * or `default = <mode>` (`rules.ts`), the default the last; each rule's mode must be defined, before or after it.
 */

import { readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { escaped } from "../escaped.ts";
import { nameRange, SHARED_POLL_MS, wrongWith } from "./disturbers.ts";
import { IDLE_SHARE, tenthsOf } from "./idle-app.ts";
import { READ_TIMEOUT_MS } from "./query.ts";
import { absent } from "./places.ts";
import { PRIORITY_RANGE, priorityOf } from "./policy-files.ts";
import { type Ceiling, ceilingOf, ceilingWell, HEAVY_SLOTS, inHundredths, LIGHT_SLOTS, MOST_HEAVY_SLOTS, MOST_LIGHT_SLOTS, NO_CEILING } from "./readings.ts";
import { hundredthsOf, milliseconds, percent, wholeAndFraction } from "./quantities.ts";
import { ruleOf, type Rule } from "./rules.ts";

/** The prefix of the environment variables when the settings name none. */
export const DEFAULT_PREFIX = "MACHINE_GATE_";

/** The variable that names the settings file: always with the default prefix, since the file holds the prefix. */
export const SETTINGS_VARIABLE = `${DEFAULT_PREFIX}SETTINGS`;

/** The variables the run reads, each by its name after the prefix, with what it sets (the README's table). */
export const VARIABLE_DOCS = {
  LOCK: "The lock, in place of the settings': an absolute path; its store is then beside it, its path with `.state` added",
  STATE_DIR: "The store's directory, beside a lock `<prefix>LOCK` names in place of the settings' only",
  POLL: "The waiting poll in seconds, in place of the settings'",
  CLASS: "The class of a run given no class flag: light, heavy or measure",
  CORES: "The cores a run given no `--cores` declares, a claim written into its ticket and trusted, never enforced",
  MEMORY: "The peak memory in MiB a run given no `--memory` declares, a claim written into its ticket and trusted, never enforced",
  HELD: "Set by the lock for its command: the lock and the supervisor's pid, by which a nested run under the same lock is refused",
  GPU: "Set by the lock for a run that holds the GPU slot (`--gpu`): the slot and the supervisor's pid",
  SESSION: "The run's label in the log and the queue, its checkout when unset",
  LOAD_CEILING: "The load ceiling, in place of the settings' (the ceiling's file still wins)",
  LOAD_CEILING_FILE: "The load ceiling's file, in place of the settings'",
  MEMORY_FLOOR_FILE: "The memory floor's file, in place of the settings'",
  DISK_FLOOR_FILE: "The disk floor's file, in place of the settings'",
  LIGHT_SLOTS_FILE: "The light slots' file, in place of the settings'",
  HEAVY_SLOTS_FILE: "The heavy slots' file, in place of the settings'",
  DISTURBERS_FILE: "The disturbers file, in place of the settings' (it may then be missing)",
  CALM_PROCESS: "One more process a measure waits on, in place of the settings'",
} as const;

/** A variable's name after the prefix. */
export type Variable = keyof typeof VARIABLE_DOCS;

/** Whether `name` is a variable's name after the prefix: a key of `VARIABLE_DOCS`. */
function isVariable(name: string): name is Variable {
  return Object.hasOwn(VARIABLE_DOCS, name);
}

/** The names of the variables the run reads, each after the prefix: the keys of `VARIABLE_DOCS`, in its order. */
export const VARIABLES: readonly Variable[] = Object.keys(VARIABLE_DOCS).filter(isVariable);

/** The settings, read and checked: each quantity parsed once, in whole units, where it is read; a path made absolute. */
export interface Settings {
  /** The prefix of the environment variables. */
  readonly prefix: string;
  /** The word that names the lock in its messages. */
  readonly name: string;
  /** The machine's lock. */
  readonly lock: string;
  /** The store's directory for the machine's lock; `undefined`: the lock's path with `.state` added. */
  readonly stateDir: string | undefined;
  /** The waiting poll, in milliseconds, when no variable overrides it. */
  readonly pollMs: number;
  /** The poll of a measure's guard while its command runs, in milliseconds. */
  readonly sharedPollMs: number;
  /** How long each reading may take, in milliseconds: the machine's (memory, load, disk), the guard's `ps`, and the `ps` of every start time (`identify`). */
  readonly readTimeoutMs: number;
  /** The share of one core, in tenths of a percent, under which an app marked idle is idle. */
  readonly idleTenths: number;
  /** The memory floor, in whole percent of free memory, when no file overrides it. */
  readonly memoryFloorPercent: number;
  /** The file that overrides the memory floor at each poll, if any. */
  readonly memoryFloorFile: string | undefined;
  /** The 1-minute load ceiling, in hundredths of a load or `NO_CEILING`, when neither a file nor the variable overrides it. */
  readonly loadCeiling: Ceiling;
  /** The file that overrides the load ceiling at each poll, if any. */
  readonly loadCeilingFile: string | undefined;
  /** The free disk floor, in hundredths of a GiB, when no file overrides it. */
  readonly diskFloorHundredths: number;
  /** The file that overrides the disk floor at each poll, if any. */
  readonly diskFloorFile: string | undefined;
  /** How many light runs may go beside a heavy one, when no file overrides it. */
  readonly lightSlots: number;
  /** The file that overrides the light slots at each poll, if any. */
  readonly lightSlotsFile: string | undefined;
  /** How many heavy runs may go at once, when no file overrides it. */
  readonly heavySlots: number;
  /** The file that overrides the heavy slots at each poll, if any. */
  readonly heavySlotsFile: string | undefined;
  /** How old the heavy slots file may be before it reads as one heavy slot, in milliseconds; required with `heavySlotsFile`. */
  readonly heavySlotsMaxAgeMs: number | undefined;
  /** The file naming the processes a measure waits on (`disturbers.ts`), if any; it must exist when given. */
  readonly disturbersFile: string | undefined;
  /** One more process a measure waits on, if any. */
  readonly calmProcess: string | undefined;
  /** The disturbers a measure may start beside while each is idle (`idle-app.ts`), as a list of names; none if unset. */
  readonly tolerate: string | undefined;
  /** The modes, by name, in the file's order: each the values it sets over the base's (`merged`). */
  readonly modes: ReadonlyMap<string, Mode>;
  /** The rules choosing the mode, in the file's order, the first that holds winning (`rules.ts`); none if unset. */
  readonly rules: readonly Rule[];
  /** The file of the priorities waiting runs are ranked by, read at each poll (`policy-files.ts`); every run alike if unset. */
  readonly prioritiesFile: string | undefined;
  /** The priority from which a light run ranks by its priority ahead of the light runs taken by arrival; no such tier if unset. */
  readonly urgentFloor: number | undefined;
  /** The file whose last change says the floors' writer lives, read at each poll; no age check if unset. */
  readonly heartbeatFile: string | undefined;
  /** How old the heartbeat may be before it is stale, in milliseconds; set exactly when `heartbeatFile` is. */
  readonly heartbeatMaxAgeMs: number | undefined;
  /** What a stale heartbeat does: `closed` holds every start, the memory floor read as 100%; `ignore` nothing. */
  readonly staleFloor: StaleFloor;
  /** The file of the path prefixes heavy runs may start under, read at each poll; every heavy run may start if unset. */
  readonly holdHeavyFile: string | undefined;
}

/** What a stale heartbeat does: closes the floors, or leaves them as their files say. */
export type StaleFloor = "closed" | "ignore";

/** The longest a heartbeat may age, in seconds: one day, the longest poll (`POLL_MOST_S`), our choice. */
export const HEARTBEAT_MOST_S = 86_400;

/** A heartbeat's most age as written: a whole number of seconds, a digit other than 0 first, so that no leading zero passes. */
const AGE = /^[1-9][0-9]*$/u;

/** A share as `ps` prints one: digits, with one decimal at most, so that it reads as whole tenths exactly (`tenthsOf`). */
const SHARE = /^[0-9]+(\.[0-9])?$/u;
/** The fields of `Settings` a mode may set: the values the run reads at each poll. */
export type ModalField = "pollMs" | "idleTenths" | "memoryFloorPercent" | "loadCeiling" | "diskFloorHundredths" | "lightSlots" | "tolerate";

/** A mode: the values it sets over the base's, each parsed as the base's are. */
export type Mode = Readonly<Partial<Pick<Settings, ModalField>>>;

/** A field of `Settings` a key sets: the text the key holds once checked is kept under it until `settingsFrom` parses it. */
type Field = Exclude<keyof Settings, "modes" | "rules">;

/** The checked texts of a file, or of a mode, by field. */
type Texts = ReadonlyMap<string, string | undefined>;

/**
 * The milliseconds a seconds value `secondsWithin` accepts stands for, counted from its digits, never through a float's
 * product (`1.005 * 1000` is 1004.999…), so that every duration the lock hands a timer or a spawn is whole.
 */
export function millisecondsOf(value: string): number {
  const { whole, fraction } = wholeAndFraction(value);
  return Number(whole) * 1000 + Number(fraction.padEnd(3, "0"));
}

/**
 * The longest a reading of the machine may be given, in seconds: our choice, twice the default
 * (`READ_TIMEOUT_MS`), so that a place's staleness (`STALE_MS`) stays above the reaper's longest hold.
 */
export const READ_TIMEOUT_MOST_S = 20;

/**
 * The shortest a reading of the machine may be given, in milliseconds: one second, our choice. Each reading starts a
 * process (`vm_stat`, `ps`, `df` and the like), which under the load a lock exists for can take a large part of a
 * second, so that a shorter timeout would end readings that would have answered and hold every run on a failed one.
 */
export const READ_TIMEOUT_LEAST_MS = 1000;

/**
 * The shortest poll, in milliseconds: a tenth of a second, our choice, the shortest any of our suites polls at. Each
 * poll reads the machine, which starts processes, so that a shorter one would make every waiting run a busy loop
 * of process starts, the load the lock is there to keep down.
 */
export const POLL_LEAST_MS = 100;

/**
 * The longest poll, in seconds: one day. Our choice, because a run that polls less often than daily waits through
 * any turn it could be given, and Node's timer, which holds at most 2^31 - 1 ms (about 24.8 days) and fires at once
 * past it, keeps every poll up to it exact. A poll of 0 would wait with no pause at all.
 */
export const POLL_MOST_S = 86_400;

/** Whether `value` is a poll: a number of seconds as `secondsWithin` reads it, from `POLL_LEAST_MS` to `POLL_MOST_S`. */
export function pollSeconds(value: string): boolean {
  return secondsWithin(value, POLL_LEAST_MS, POLL_MOST_S);
}

/**
 * Whether `value` is a number of seconds as the one parser of seconds (`milliseconds`) reads it, at least `leastMs`
 * milliseconds (at least 1) and at most `most` seconds.
 */
export function secondsWithin(value: string, leastMs: number, most: number): boolean {
  return milliseconds(value, leastMs, most) !== undefined;
}

/** A prefix: a capital letter, then capitals, digits and underscores, ending in `_`, 64 characters at most. */
const PREFIX = /^[A-Z][A-Z0-9_]{0,62}_$/u;

/** A name: a lowercase letter, then lowercase letters, digits and hyphens, 40 characters at most. */
const NAME = /^[a-z][a-z0-9-]{0,39}$/u;

/** How each kind of value is checked and documented: its type and range as the README gives them, and its test. */
const KINDS = {
  prefix: { type: "prefix", range: "a prefix is a capital letter, then capitals, digits and underscores, ending in _, 64 characters at most", test: (value: string) => PREFIX.test(value) },
  name: { type: "name", range: "a name of lowercase letters, digits and hyphens, starting with a letter, 40 characters at most", test: (value: string) => NAME.test(value) },
  seconds: { type: "seconds", range: `a number of seconds from ${String(POLL_LEAST_MS / 1000)} to ${String(POLL_MOST_S)} (one day): digits, then at most one point and three digits`, test: (value: string) => pollSeconds(value) },
  timeout: { type: "seconds", range: `a number of seconds from ${String(READ_TIMEOUT_LEAST_MS / 1000)} to ${String(READ_TIMEOUT_MOST_S)}: digits, then at most one point and three digits`, test: (value: string) => secondsWithin(value, READ_TIMEOUT_LEAST_MS, READ_TIMEOUT_MOST_S) },
  share: { type: "number", range: "a share of one core in percent, above 0 and at most 100: digits, then at most one point and one digit", test: (value: string) => SHARE.test(value) && Number(value) > 0 && Number(value) <= 100 },
  percent: { type: "whole number", range: "a whole percent from 0 to 100", test: (value: string) => percent(value) !== undefined },
  number: { type: "number", range: "a number: digits, then at most one point and two digits", test: inHundredths },
  ceiling: { type: "number or off", range: `a load: digits, then at most one point and two digits; or ${NO_CEILING}, for no load bound, every run then started whatever the load, read or not`, test: ceilingWell },
  slots: { type: "whole number", range: `a count of light slots from 1 to ${String(MOST_LIGHT_SLOTS)}`, test: (value: string) => LIGHT_SLOTS.test(value) },
  heavy: { type: "whole number", range: `a count of heavy slots, 1 or ${String(MOST_HEAVY_SLOTS)}`, test: (value: string) => HEAVY_SLOTS.test(value) },
  process: { type: "text", range: nameRange(), test: (value: string) => wrongWith(value, new Set()) === undefined },
  names: { type: "names", range: "a list of process names, separated by commas, each given once, each as a process is (calm_process)", test: (value: string) => namesWell(namesOf(value)) },
  path: { type: "path", range: "a path: absolute, under `~/`, or relative to the settings file's directory", test: (value: string) => !value.startsWith("~") || value === "~" || value.startsWith("~/") },
  // The lock's places are made beside it and removed by the reaper: a path whose last part is no name (`~`, `.`, `..`,
  // `/`, a trailing slash) would put them on a directory of the user's, as the LOCK variable refuses.
  lock: { type: "path", range: "a path as for `path`, whose last part is a name: not `~`, `.`, `..`, nor ending in `/`", test: (value: string) => value !== "~" && !value.endsWith("/") && ![".", ".."].includes(basename(value)) && (!value.startsWith("~") || value.startsWith("~/")) },
  priority: { type: "whole number", range: PRIORITY_RANGE, test: (value: string) => priorityOf(value) !== undefined },
  age: { type: "seconds", range: `a whole number of seconds from 1 to ${String(HEARTBEAT_MOST_S)} (one day): digits only, no sign, point, exponent or leading zero`, test: (value: string) => AGE.test(value) && milliseconds(value, 1000, HEARTBEAT_MOST_S) !== undefined },
  stale: { type: "closed or ignore", range: "closed or ignore", test: (value: string) => value === "closed" || value === "ignore" },
} as const;

/** A kind of value. */
type Kind = keyof typeof KINDS;

/**
 * One key of the file: the field it sets, its kind, its default as the file would write it (none: unset), an example,
 * and whether a mode may set it.
 */
interface Entry {
  /** The field of `Settings` it sets, its checked text parsed by `settingsFrom`. */
  readonly field: Field;
  /** Whether a `[mode <name>]` section may set it: only the values the run reads at each poll. */
  readonly modal: boolean;
  /** How its value is checked. */
  readonly kind: Kind;
  /** Its default, as the file would write it; `undefined`: none. */
  readonly fallback: string | undefined;
  /** A value it accepts, other than its default. */
  readonly example: string;
  /**
   * Where its default comes from: a source, "our choice: " and the reason, or "estimate, to check: " and what it rests
   * on; for a key with no default, what its absence means. Written into the README's table, so that no default is a
   * figure with no basis.
   */
  readonly basis: string;
}

/** The keys of the file: the one table the parser, the defaults and the README's schema come from. */
export const KEYS = {
  prefix: { field: "prefix", modal: false, kind: "prefix", fallback: DEFAULT_PREFIX, example: "ACME_GATE_", basis: "the tool's name, as its variables are written" },
  name: { field: "name", modal: false, kind: "name", fallback: "machine-gate", example: "acme-gate", basis: "the tool's name" },
  lock: { field: "lock", modal: false, kind: "lock", fallback: "~/.local/state/machine-gate/lock", example: "~/.local/state/acme-gate/lock", basis: "our choice: per user, under the state directory of the XDG Base Directory specification" },
  state_dir: { field: "stateDir", modal: false, kind: "path", fallback: "~/.local/state/machine-gate", example: "~/.cache/acme-gate", basis: "our choice: the state directory of the XDG Base Directory specification" },
  poll: { field: "pollMs", modal: true, kind: "seconds", fallback: "5", example: "1", basis: "our choice: a turn is taken within seconds, at one reading of the machine per poll" },
  shared_poll: { field: "sharedPollMs", modal: false, kind: "seconds", fallback: String(SHARED_POLL_MS / 1000), example: "0.5", basis: "our choice: a disturber that starts during a measure is seen within seconds" },
  read_timeout: { field: "readTimeoutMs", modal: false, kind: "timeout", fallback: String(READ_TIMEOUT_MS / 1000), example: "15", basis: "estimate, to check: ps answered in well under a second on the machines it was measured on; the other readings are not measured" },
  idle_share: { field: "idleTenths", modal: true, kind: "share", fallback: String(IDLE_SHARE), example: "5", basis: "estimate, to check: an app at rest uses a few percent of one core at most" },
  memory_floor: { field: "memoryFloorPercent", modal: true, kind: "percent", fallback: "30", example: "25", basis: "estimate, to check: enough free memory that one more run does not push the machine into swap" },
  memory_floor_file: { field: "memoryFloorFile", modal: false, kind: "path", fallback: undefined, example: "~/.local/state/acme-gate/memory-floor", basis: "none: no file" },
  load_ceiling: { field: "loadCeiling", modal: true, kind: "ceiling", fallback: "15", example: "8", basis: "estimate, to check: a count, not a share of the cores, set for a machine of about ten cores" },
  load_ceiling_file: { field: "loadCeilingFile", modal: false, kind: "path", fallback: undefined, example: "~/.local/state/acme-gate/load-ceiling", basis: "none: no file" },
  disk_floor: { field: "diskFloorHundredths", modal: true, kind: "number", fallback: "12", example: "20", basis: "estimate, to check: room for one more large build directory" },
  disk_floor_file: { field: "diskFloorFile", modal: false, kind: "path", fallback: undefined, example: "~/.local/state/acme-gate/disk-floor", basis: "none: no file" },
  light_slots: { field: "lightSlots", modal: true, kind: "slots", fallback: "2", example: "3", basis: "our choice: two short checks beside one heavy run" },
  light_slots_file: { field: "lightSlotsFile", modal: false, kind: "path", fallback: undefined, example: "~/.local/state/acme-gate/light-slots", basis: "none: no file" },
  heavy_slots: { field: "heavySlots", modal: false, kind: "heavy", fallback: "1", example: "2", basis: "our choice: one heavy run at a time; a second only on a quiet machine, by a file a governor writes" },
  heavy_slots_file: { field: "heavySlotsFile", modal: false, kind: "path", fallback: undefined, example: "~/.local/state/acme-gate/heavy-slots", basis: "none: no file" },
  heavy_slots_max_age: { field: "heavySlotsMaxAgeMs", modal: false, kind: "age", fallback: undefined, example: "180", basis: "none: given with heavy_slots_file, which needs it" },
  disturbers_file: { field: "disturbersFile", modal: false, kind: "path", fallback: undefined, example: "~/.config/machine-gate/disturbers", basis: "none: no disturbers" },
  calm_process: { field: "calmProcess", modal: false, kind: "process", fallback: undefined, example: "Backup Agent", basis: "none: no calm process" },
  tolerate: { field: "tolerate", modal: true, kind: "names", fallback: undefined, example: "Media Player, Chat", basis: "none: no app tolerated" },
  priorities_file: { field: "prioritiesFile", modal: false, kind: "path", fallback: undefined, example: "~/.config/acme-gate/priorities.json", basis: "none: every run of the same priority" },
  urgent_floor: { field: "urgentFloor", modal: false, kind: "priority", fallback: undefined, example: "70", basis: "none: light runs by arrival alone" },
  heartbeat_file: { field: "heartbeatFile", modal: false, kind: "path", fallback: undefined, example: "~/.local/state/acme-gate/heartbeat", basis: "none: the floors' files read whatever their writer's state" },
  heartbeat_max_age: { field: "heartbeatMaxAgeMs", modal: false, kind: "age", fallback: undefined, example: "180", basis: "none: given with heartbeat_file, and only with it" },
  stale_floor: { field: "staleFloor", modal: false, kind: "stale", fallback: "closed", example: "ignore", basis: "our choice: a writer that stopped can no longer raise a floor, so its stale floors hold every start" },
  hold_heavy_file: { field: "holdHeavyFile", modal: false, kind: "path", fallback: undefined, example: "~/.config/acme-gate/heavy-prefixes", basis: "none: every heavy run may start" },
} as const satisfies Readonly<Record<string, Entry>>;

/** A key of the file. */
export type Key = keyof typeof KEYS;

/**
 * The paths a file may not leave unset by a `~/` path without a home: the lock's, which the run cannot do without, and
 * those whose absence would loosen what they guard (no age check of the floors, every heavy run admitted).
 */
const UNSET_REFUSED: readonly Key[] = ["lock", "heartbeat_file", "hold_heavy_file"];

/** The settings of a missing file, each key's default, a path under `~/` read under `home` (unset without it). */
export function defaults(home: string | undefined): Settings {
  return settingsFrom(defaultTexts(home));
}

/** Each key's default as its text, by field, a path under `~/` read under `home` (unset without it). */
function defaultTexts(home: string | undefined): Map<string, string | undefined> {
  const set = new Map<string, string | undefined>();
  for (const entry of Object.values(KEYS)) {
    // Every default is its kind's, an absolute path or one under the home (the defaults' test reads each): only ~ is read.
    set.set(entry.field, entry.fallback === undefined ? undefined : underHome(entry.fallback, home));
  }
  return set;
}

/**
 * The fields a mode's checked texts `texts` set, each parsed as the base's are (`settingsFrom`): only the keys it
 * gives, so that the base's stand for the rest.
 */
function modeFrom(texts: Texts): Mode {
  const poll = texts.get("pollMs");
  const idle = texts.get("idleTenths");
  const floor = texts.get("memoryFloorPercent");
  const ceiling = texts.get("loadCeiling");
  const disk = texts.get("diskFloorHundredths");
  const slots = texts.get("lightSlots");
  const tolerate = texts.get("tolerate");
  return {
    ...(poll === undefined ? {} : { pollMs: millisecondsOf(poll) }),
    ...(idle === undefined ? {} : { idleTenths: tenthsOf(idle) }),
    ...(floor === undefined ? {} : { memoryFloorPercent: Number(floor) }),
    ...(ceiling === undefined ? {} : { loadCeiling: ceilingOf(ceiling) }),
    ...(disk === undefined ? {} : { diskFloorHundredths: hundredthsOf(disk) }),
    ...(slots === undefined ? {} : { lightSlots: Number(slots) }),
    ...(tolerate === undefined ? {} : { tolerate }),
  };
}

/**
 * The settings the checked texts `set` hold by field, with `modes` and `rules`, each quantity parsed here once (its
 * text was checked by its kind's test, so each conversion is total); every field that holds no string, `undefined`
 * (the defaults give each required one).
 */
function settingsFrom(set: Texts, modes: ReadonlyMap<string, Mode> = new Map(), rules: readonly Rule[] = []): Settings {
  /** The field `field`'s value. */
  const at = (field: Field): string | undefined => set.get(field);
  /** The field `field`'s value, which every table row with a default gives. */
  const sure = (field: Field): string => String(at(field));
  /** The field `field`'s whole number times `scale`, its text checked by its kind; `undefined` when unset. */
  const numberAt = (field: Field, scale = 1): number | undefined => {
    const text = at(field);
    return text === undefined ? undefined : Number(text) * scale;
  };
  return {
    prefix: sure("prefix"),
    name: sure("name"),
    lock: sure("lock"),
    stateDir: at("stateDir"),
    pollMs: millisecondsOf(sure("pollMs")),
    sharedPollMs: millisecondsOf(sure("sharedPollMs")),
    readTimeoutMs: millisecondsOf(sure("readTimeoutMs")),
    idleTenths: tenthsOf(sure("idleTenths")),
    memoryFloorPercent: Number(sure("memoryFloorPercent")),
    memoryFloorFile: at("memoryFloorFile"),
    loadCeiling: ceilingOf(sure("loadCeiling")),
    loadCeilingFile: at("loadCeilingFile"),
    diskFloorHundredths: hundredthsOf(sure("diskFloorHundredths")),
    diskFloorFile: at("diskFloorFile"),
    lightSlots: Number(sure("lightSlots")),
    lightSlotsFile: at("lightSlotsFile"),
    heavySlots: Number(sure("heavySlots")),
    heavySlotsFile: at("heavySlotsFile"),
    heavySlotsMaxAgeMs: numberAt("heavySlotsMaxAgeMs", 1000),
    disturbersFile: at("disturbersFile"),
    calmProcess: at("calmProcess"),
    tolerate: at("tolerate"),
    modes,
    rules,
    prioritiesFile: at("prioritiesFile"),
    urgentFloor: numberAt("urgentFloor"),
    heartbeatFile: at("heartbeatFile"),
    // Whole seconds, checked by the key's kind: the count of milliseconds is exact.
    heartbeatMaxAgeMs: numberAt("heartbeatMaxAgeMs", 1000),
    staleFloor: sure("staleFloor") === "ignore" ? "ignore" : "closed",
    holdHeavyFile: at("holdHeavyFile"),
  };
}

/** The README's table of the keys: each key's type, default, range, example, and whether a mode may set it. */
export function schemaTable(): string {
  const rows = Object.entries(KEYS).map(([key, entry]) => `| \`${key}\` | ${KINDS[entry.kind].type} | ${entry.fallback === undefined ? "none" : `\`${entry.fallback}\``} | ${KINDS[entry.kind].range} | \`${entry.example}\` | ${entry.modal ? "yes" : "no"} | ${entry.basis} |`);
  return ["| Key | Type | Default | Range | Example | In a mode | Basis |", "| --- | --- | --- | --- | --- | --- | --- |", ...rows, ""].join("\n");
}

/** The README's table of the variables: each by its name after the prefix, with what it sets. */
export function variablesTable(): string {
  const rows = VARIABLES.map((name) => `| \`<prefix>${name}\` | ${VARIABLE_DOCS[name]} |`);
  return ["| Variable | What it sets |", "| --- | --- |", ...rows, ""].join("\n");
}

/** Whether `key` is a key of the file. */
function isKey(key: string): key is Key {
  return Object.hasOwn(KEYS, key);
}

/** A line that begins a mode: `[mode <name>]`, the name between `SECTION_OPENS` and the closing bracket. */
const SECTION = /^\[mode [^\]]+\]$/u;

/** The line opening the rules' section (`rules.ts`). */
const RULES_SECTION = "[rules]";

/** What a line that begins a mode opens with, before its name. */
const SECTION_OPENS = "[mode ";

/** A key as a line writes it, before its `=`. */
const KEY = /^[a-z_]+$/u;

/** `value` with a leading `~` read as the home `home`: `undefined` without a home; any other value as it is. */
function underHome(value: string, home: string | undefined): string | undefined {
  if (!value.startsWith("~")) {
    return value;
  }
  return home === undefined ? undefined : join(home, value.slice(1));
}

/**
 * `value` checked as `kind` asks, a path made absolute against `base` (the settings file's directory) or `home`; the
 * value kept (`undefined`: a path under `~/` without a home, which reads as unset), or why it is refused.
 */
function checked(kind: Kind, value: string, base: string, home: string | undefined): { readonly value: string | undefined } | { readonly why: string } {
  if (!KINDS[kind].test(value)) {
    return { why: kind === "path" ? "a path, since a path under the home starts ~/" : KINDS[kind].range };
  }
  if (kind === "names") {
    return { value: namesOf(value).join(", ") };
  }
  if (kind !== "path" && kind !== "lock") {
    return { value };
  }
  if (value.startsWith("~")) {
    // Under the home (the kind's test leaves only ~ and ~/…); no home: the path is unset.
    return { value: underHome(value, home) };
  }
  return { value: isAbsolute(value) ? resolve(value) : resolve(base, value) };
}

/**
 * The one line refusing `file`, at its line `line` when given, for `why`: under the default name, since the file that
 * would give another is the one refused.
 */
function refusal(file: string, line: number | undefined, why: string): string {
  return `error: ${KEYS.name.fallback}: ${escaped(file, 300)}${line === undefined ? "" : `:${String(line)}`}: ${why}; the command was not run`;
}

/** The settings `text` (the file `file`) holds over the defaults for `home`, or the one line refusing it. */
export function parseSettings(text: string, file: string, home: string | undefined): { readonly settings: Settings } | { readonly error: string } {
  const set = defaultTexts(home);
  const modes = new Map<string, Mode>();
  /** Where each mode begins. */
  const begun = new Map<string, number>();
  /** The rules read, in order, and the line of the `[rules]` line once it is read. */
  const rules: Rule[] = [];
  let rulesAt: number | undefined;
  /** Whether the section being read is the rules'. */
  let inRules = false;
  /** The section being read: the base's, or a mode's by name, with its keys and where each was given. */
  let section: { readonly mode: string | undefined; readonly given: Map<Key, number>; readonly values: Map<string, string> } = { mode: undefined, given: new Map(), values: new Map() };
  /** Where each key of the base was given. */
  const baseGiven = section.given;
  /** Ends the section being read: a mode's keys go to its mode. */
  const close = (): void => {
    if (section.mode !== undefined) {
      modes.set(section.mode, modeFrom(section.values));
    }
  };
  const lines = text.split("\n");
  for (const [index, raw] of lines.entries()) {
    const number = index + 1;
    // A carriage return ending a line of a CRLF file is a blank, which `trim` drops.
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    if (line === RULES_SECTION) {
      if (rulesAt !== undefined) {
        return { error: refusal(file, number, `the rules given twice, first on line ${String(rulesAt)}`) };
      }
      rulesAt = number;
      inRules = true;
      continue;
    }
    if (line.startsWith("[")) {
      if (!SECTION.test(line)) {
        return { error: refusal(file, number, `not a [mode <name>] or ${RULES_SECTION} line: '${escaped(line, 80)}'`) };
      }
      const name = line.slice(SECTION_OPENS.length, -1);
      if (!KINDS.name.test(name)) {
        return { error: refusal(file, number, `mode name: '${escaped(name, 80)}' is not ${KINDS.name.range}`) };
      }
      const begunAt = begun.get(name);
      if (begunAt !== undefined) {
        return { error: refusal(file, number, `mode ${name} given twice, first on line ${String(begunAt)}`) };
      }
      begun.set(name, number);
      close();
      inRules = false;
      section = { mode: name, given: new Map(), values: new Map() };
      continue;
    }
    // The key is what comes before the first `=`, the value what follows it, blanks around each dropped.
    const equals = line.indexOf("=");
    const key = line.slice(0, equals).trim();
    if (equals === -1 || !KEY.test(key)) {
      return { error: refusal(file, number, `not a key = value line: '${escaped(line, 80)}'`) };
    }
    const value = line.slice(equals + 1).trim();
    if (inRules) {
      const why = value === "" ? `${key} has no value` : rules.at(-1)?.kind === "default" ? "a rule after the default, which always holds, would never hold" : undefined;
      const read = why === undefined ? ruleOf(key, value, number) : { why };
      if ("why" in read) {
        return { error: refusal(file, number, read.why) };
      }
      rules.push(read.rule);
      continue;
    }
    if (!isKey(key)) {
      return { error: refusal(file, number, `unknown key '${escaped(key, 40)}'`) };
    }
    if (section.mode !== undefined && !KEYS[key].modal) {
      return { error: refusal(file, number, `${key} cannot be set by a mode, only above the first [mode <name>] line`) };
    }
    const first = section.given.get(key);
    if (first !== undefined) {
      return { error: refusal(file, number, `${key} given twice${section.mode === undefined ? "" : ` in mode ${section.mode}`}, first on line ${String(first)}`) };
    }
    section.given.set(key, number);
    if (value === "") {
      return { error: refusal(file, number, `${key} has no value`) };
    }
    const result = checked(KEYS[key].kind, value, dirname(file), home);
    if ("why" in result) {
      return { error: refusal(file, number, `${key}: '${escaped(value, 80)}' is not ${result.why}`) };
    }
    if (result.value === undefined) {
      // Unset, its default stands: none for every path but those whose absence would loosen a bound, refused instead.
      if (UNSET_REFUSED.includes(key)) {
        return { error: refusal(file, number, `${key}: a path under ~ needs a home, which the system's user database does not give`) };
      }
    } else if (section.mode === undefined) {
      set.set(KEYS[key].field, result.value);
    } else {
      section.values.set(KEYS[key].field, result.value);
    }
  }
  close();
  // The heartbeat's two keys go together: a file with no age would never be stale, an age with no file reads nothing.
  for (const [one, other] of [["heartbeat_file", "heartbeat_max_age"], ["heartbeat_max_age", "heartbeat_file"]] as const) {
    const line = baseGiven.get(one);
    if (line !== undefined && !baseGiven.has(other)) {
      return { error: refusal(file, line, `${one} is given without ${other}: both or neither`) };
    }
  }
  // The heavy slots file is its writer's word that a second heavy run fits now: one it stopped writing must go stale.
  const heavyLine = baseGiven.get("heavy_slots_file");
  if (heavyLine !== undefined && !baseGiven.has("heavy_slots_max_age")) {
    return { error: refusal(file, heavyLine, "heavy_slots_file is given without heavy_slots_max_age: a file its writer stopped writing would never go stale") };
  }
  // A rule's mode is checked once every mode is read, so that the rules may come before the modes they name.
  const unknown = rules.find((rule) => !modes.has(rule.mode));
  if (unknown !== undefined) {
    return { error: refusal(file, unknown.line, `the rule chooses mode '${escaped(unknown.mode, 40)}', which the settings do not define`) };
  }
  return { settings: settingsFrom(set, modes, rules) };
}

/** How the settings file is read: its text, `undefined` when it is absent; throws when it cannot be read. */
export type ReadSettings = (file: string) => string | undefined;

/**
 * The real file's text, `undefined` when it is absent (a part of its path no directory too).
 * @throws {Error} any other failure to read it, as the file system says it.
 */
export const readSettingsFile: ReadSettings = (file) => {
  try {
    return new TextDecoder().decode(readFileSync(file));
  } catch (error) {
    if (absent(error)) {
      return undefined;
    }
    throw error;
  }
};

/**
 * This user's home as the system's user database gives it through `read` (Node's `userInfo`, which reads it, where
 * `homedir()` would read `$HOME`): `undefined` when it gives an empty one, a relative one or none at all (a user with
 * no entry, which `userInfo` throws for), so that every `~/` path is then unset and a lock under `~/` refused, and a
 * home the run is given is always absolute.
 */
export function passwdHome(read: () => { readonly homedir: string }): string | undefined {
  try {
    const { homedir } = read();
    return isAbsolute(homedir) ? homedir : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The per-user settings file: under `XDG_CONFIG_HOME` when it is an absolute path, else under the user's `home`'s
 * `.config`; none without either.
 */
export function userSettings(env: Readonly<Record<string, string | undefined>>, home: string | undefined): string | undefined {
  const config = env["XDG_CONFIG_HOME"];
  if (config !== undefined && isAbsolute(config)) {
    return join(config, "machine-gate", "settings");
  }
  return home === undefined || home === "" ? undefined : join(home, ".config", "machine-gate", "settings");
}

/**
 * The settings of `env` for the user whose home is `home` (the system's user database's, which the entry reads, never
 * `$HOME`; `undefined` when it gives none): the file `SETTINGS_VARIABLE` names when it is set and not empty, else `entry`'s (the path
 * the lock's entry passes), else the per-user file (`userSettings`); the defaults when the per-user file is missing or
 * there is none; or the one line refusing it: unreadable, malformed, or named (by the variable or the entry) and
 * missing, since a file someone named and mistyped would otherwise run every run on the defaults, out of the lock the
 * others share, and say nothing.
 */
export function loadSettings(env: Readonly<Record<string, string | undefined>>, home: string | undefined, entry: string | undefined, read: ReadSettings = readSettingsFile): { readonly settings: Settings } | { readonly error: string } {
  const named = env[SETTINGS_VARIABLE];
  const by = named === undefined || named === "" ? (entry === undefined ? undefined : "of this entry") : `${SETTINGS_VARIABLE} names`;
  const file = named === undefined || named === "" ? (entry ?? userSettings(env, home)) : named;
  if (file === undefined) {
    return { settings: defaults(home) };
  }
  let text: string | undefined;
  try {
    text = read(file);
  } catch (error) {
    return { error: refusal(file, undefined, `the settings file cannot be read: ${escaped(String(error), 200)}`) };
  }
  if (text === undefined) {
    return by === undefined ? { settings: defaults(home) } : { error: refusal(file, undefined, `the settings file ${by} does not exist`) };
  }
  return parseSettings(text, file, home);
}

/** The variable `name` with the settings' prefix. */
export function variable(settings: Pick<Settings, "prefix">, name: Variable): string {
  return `${settings.prefix}${name}`;
}

/** The settings with the mode `mode` over the base, field by field; the base for none. */
export function merged(settings: Settings, mode: Mode | undefined): Settings {
  return { ...settings, ...mode };
}

/** Whether `names` are each a process name as `wrongWith` reads one, none empty and none given twice. */
function namesWell(names: readonly string[]): boolean {
  const seen = new Set<string>();
  return names.every((name) => {
    const fine = name !== "" && wrongWith(name, seen) === undefined;
    seen.add(name);
    return fine;
  });
}

/** The process names a list names, each trimmed; none for no list. */
export function namesOf(list: string | undefined): string[] {
  return list === undefined ? [] : list.split(",").map((name) => name.trim());
}
