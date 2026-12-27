/**
 * The machine as its own tools report it: the free memory `memory_pressure`
 * reports, the 1-minute load `sysctl -n vm.loadavg` gives, the free disk `df -k /` gives, and the ceiling
 * and floors set in files, each file read again at every poll. Pure functions of the texts they are given.
 */

import { escaped } from "../escaped.ts";
import { aboveHundredths, hundredths, hundredthsOf, percent } from "./quantities.ts";

/** Whether `value` is a number as the ceiling and the disk floor accept it: hundredths at most (`hundredths`). */
export function inHundredths(value: string): boolean {
  return hundredths(value) !== undefined;
}

/** The load ceiling that sets no load bound: every run starts whatever the load, read or not. */
export const NO_CEILING = "off";

/**
 * Whether `value` is a load ceiling as its key, its variable and its file accept it: a number (`inHundredths`), or
 * `NO_CEILING`.
 */
export function ceilingWell(value: string): boolean {
  return value === NO_CEILING || inHundredths(value);
}

/** A load ceiling, parsed: hundredths of a load, or `NO_CEILING`. */
export type Ceiling = number | typeof NO_CEILING;

/** The ceiling a text `ceilingWell` accepted stands for: `NO_CEILING`, else its hundredths (`hundredthsOf`). */
export function ceilingOf(value: string): Ceiling {
  return value === NO_CEILING ? NO_CEILING : hundredthsOf(value);
}

/** A setting's file text as it is read: every space, tab and newline removed, so that `echo 30 > file` reads as 30. */
export function squeezed(text: string | undefined): string {
  return (text ?? "").replace(/[ \n\t]/gu, "");
}

/**
 * The three readings' commands, each by its absolute path under `/usr/bin/env` with the C locale, as the `ps` queries
 * are: a program of the caller's PATH never answers for them (cron's PATH lacks `/usr/sbin`, a GNU `df` may come first),
 * and a locale never writes their numbers with a decimal comma (`sysctl` prints `{ 6,66 … }` under fr_FR).
 */
export const MEMORY_QUERY = ["/usr/bin/env", ["LC_ALL=C", "/usr/bin/memory_pressure"]] as const;

/** The 1-minute load's command (`MEMORY_QUERY` says why it is written so). */
export const LOAD_QUERY = ["/usr/bin/env", ["LC_ALL=C", "/usr/sbin/sysctl", "-n", "vm.loadavg"]] as const;

/** The free disk's command (`MEMORY_QUERY` says why it is written so). */
export const DISK_QUERY = ["/usr/bin/env", ["LC_ALL=C", "/bin/df", "-k", "/"]] as const;

/**
 * The free memory in percent from `memory_pressure`'s output, whose last line is `System-wide memory free percentage: <n>%`:
 * a whole percent from 0 to 100 (`percent`), never more, so that a figure no machine has is no reading.
 */
export function freeMemory(output: string | undefined): number | undefined {
  const found = /System-wide memory free percentage: ([0-9]+)%\s*$/u.exec(String(output))?.[1];
  return found === undefined ? undefined : percent(found);
}

/** The 1-minute load from `sysctl -n vm.loadavg`'s output, `{ 1.00 2.00 3.00 }`: its first number. */
export function load(output: string | undefined): string | undefined {
  return /^\{ ([0-9]+(?:\.[0-9]+)?) /u.exec(String(output))?.[1];
}

/** The free KiB of `/` from `df -k /`'s output: the fourth column of the line under its header (`<filesystem> <blocks> <used> <available> ...`). */
export function freeDiskKiB(output: string | undefined): number | undefined {
  const found = /^\S+ +[0-9]+ +[0-9]+ +([0-9]+) /mu.exec(String(output))?.[1];
  return found === undefined ? undefined : Number(found);
}

/** KiB said in GiB rounded down to a tenth, so that a disk under its floor never reads as at it. */
export function diskShown(kib: number): string {
  return (Math.floor(kib / 104_857.6) / 10).toFixed(1);
}

/** One setting read from a file, a default behind it, and what it says when the file holds no value. */
export interface Setting<T> {
  /** The value now, parsed. */
  readonly value: T;
  /** A line to say, once per text the file holds that is no value; `undefined` when there is none. */
  readonly said: string | undefined;
}

/** A setting's reader: it remembers the last ignored text, so that one is said once, not each poll. */
export type Reader<T> = (text: string | undefined, fallback: T) => Setting<T>;

/** How much of a setting's file text an ignored value shows, in characters: our choice, a number and its neighbours. */
export const GIVEN_SHOWN = 80;

/** How much of a setting file's path an ignored value shows, in characters: our choice, a deep path's worth. */
export const PATH_SHOWN = 300;

/**
 * A reader for a file `path` whose value matches `valid`, given as `parsed` makes it, said `no <kind>` otherwise under
 * the settings' name `tool`, the text and the path escaped and cut (`GIVEN_SHOWN`, `PATH_SHOWN`).
 */
function reader<T>(tool: string, path: string, valid: (value: string) => boolean, parsed: (value: string) => T, kind: string): Reader<T> {
  let ignored: string | undefined;
  return (text, fallback) => {
    const given = squeezed(text);
    if (valid(given)) {
      return { value: parsed(given), said: undefined };
    }
    const fresh = given !== "" && given !== ignored;
    if (fresh) {
      ignored = given;
    }
    // The file's text and its path are another program's: escaped and cut, so that the line stays one line.
    return { value: fallback, said: fresh ? `${tool}: ${escaped(path, PATH_SHOWN)} holds no ${kind} (${escaped(given, GIVEN_SHOWN)}): ignored` : undefined };
  };
}

/** The load ceiling's reader: the file's number or `NO_CEILING`, else its fallback: the variable's, else the settings'. */
export function ceilingReader(tool: string, path: string): Reader<Ceiling> {
  return reader(tool, path, ceilingWell, ceilingOf, `number with two decimals at most, nor ${NO_CEILING}`);
}

/** The most light slots the slots file may allow: `places` makes this many, so that every one a run may hold is seen. */
export const MOST_LIGHT_SLOTS = 8;

/**
 * A count of light slots as the slots file accepts it: a whole number from 1 to MOST_LIGHT_SLOTS, without a leading
 * zero (its last digit held equal to MOST_LIGHT_SLOTS by the readings test).
 */
export const LIGHT_SLOTS = /^[1-8]$/u;

/** The light slots' reader: the file's count, else the fallback the settings give. */
export function lightSlotsReader(tool: string, path: string): Reader<number> {
  return reader(tool, path, (value) => LIGHT_SLOTS.test(value), Number, `count of light slots from 1 to ${String(MOST_LIGHT_SLOTS)}`);
}

/**
 * The most heavy slots the heavy slots file may allow: `places` makes this many, so that every one a run may hold is
 * seen; a second heavy run is for a quiet machine, so no more than one goes beside the first.
 */
export const MOST_HEAVY_SLOTS = 2;

/** A count of heavy slots as the heavy slots file accepts it: 1 or 2 (its last digit held equal to MOST_HEAVY_SLOTS by the readings test). */
export const HEAVY_SLOTS = /^[12]$/u;

/** The heavy slots' reader: the file's count, else the fallback the settings give. */
export function heavySlotsReader(tool: string, path: string): Reader<number> {
  return reader(tool, path, (value) => HEAVY_SLOTS.test(value), Number, `count of heavy slots, 1 or ${String(MOST_HEAVY_SLOTS)}`);
}

/** The memory floor's reader, in percent: the file's whole number, else its fallback, the settings'. */
export function floorReader(tool: string, path: string): Reader<number> {
  // The key's own range: a floor above 100% would hold every run for ever.
  return reader(tool, path, (value) => percent(value) !== undefined, Number, "whole percent from 0 to 100");
}

/** The disk floor's reader, in GiB: the file's number, else its fallback, the settings'. */
export function diskFloorReader(tool: string, path: string): Reader<number> {
  return reader(tool, path, inHundredths, hundredthsOf, "number with two decimals at most");
}

/** The ceiling the `LOAD_CEILING` variable gives, parsed once: `undefined` when it is unset or no ceiling (`ceilingWell`), so that the settings' applies. The file wins over both. */
export function ceilingGiven(variable: string | undefined): Ceiling | undefined {
  return variable !== undefined && ceilingWell(variable) ? ceilingOf(variable) : undefined;
}

/** The machine's readings of one poll: free memory in %, the 1-minute load as `sysctl` gives it, and the free disk in KiB. */
export interface MachineReading {
  /** The free memory, in % (`undefined`: unread). */
  readonly free: number | undefined;
  /** The 1-minute load (`undefined`: unread). */
  readonly load: string | undefined;
  /** The free disk, in KiB (`undefined`: unread). */
  readonly kib: number | undefined;
}

/** The bounds of one poll, as their files or fallbacks give them, parsed: the least free memory, the most load, the least free disk. */
export interface MachineBounds {
  /** The least free memory, in whole %. */
  readonly least: number;
  /** The most load, in hundredths, or `NO_CEILING`. */
  readonly most: Ceiling;
  /** The least free disk, in hundredths of a GiB. */
  readonly room: number;
}

/**
 * The first bound the machine is outside of, in the order memory, load, disk, each unread reading outside (a load
 * that is no number is unread), but the load under the ceiling `NO_CEILING`, which holds no run; `undefined` when it
 * lets a run start.
 */
export function outside(reading: MachineReading, bounds: MachineBounds): "memory" | "load" | "disk" | undefined {
  // Every bound was parsed where it was read, so none is parsed here. Every comparison is of whole numbers, exact
  // under 2^53 (HUNDREDTHS_MOST).
  if (reading.free === undefined || reading.free < bounds.least) {
    return "memory";
  }
  if (bounds.most !== NO_CEILING && (reading.load === undefined || aboveHundredths(reading.load, bounds.most) !== false)) {
    return "load";
  }
  return reading.kib === undefined || reading.kib * 100 < bounds.room * 1_048_576 ? "disk" : undefined;
}

