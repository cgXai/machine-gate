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

/**
 * A setting's value as it is read, from the settings file's `key = value` line and from a setting's file alike: its
 * text trimmed at its ends only (`trim`: blanks, newlines and a CRLF's carriage return), so that `echo 30 > file` reads
 * as 30, while a blank or a newline inside it (`8\n12\n`, `3 0`) keeps it from reading as any value.
 */
export function settingValue(text: string | undefined): string {
  return (text ?? "").trim();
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

/**
 * KiB said in GiB rounded down to a hundredth, the precision its floor is given in, from the integer's hundredths (exact
 * for any count under 2^53 / 100 KiB), so that a disk under its floor never reads as at it, nor one at
 * or over its floor as under it.
 */
export function diskShown(kib: number): string {
  const counted = Math.floor((kib * 100) / 1_048_576);
  const fraction = counted % 100;
  return `${String((counted - fraction) / 100)}.${String(fraction).padStart(2, "0")}`;
}

/** One setting read from a file, a default behind it, and what it says when the file holds no value. */
export interface Setting<T> {
  /** The value now, parsed. */
  readonly value: T;
  /** A line to say, once per text the file holds that is no value; `undefined` when there is none. */
  readonly said: string | undefined;
}

/**
 * A setting's reader, given its file's text (`undefined`: the file is absent) and the fallback. It remembers the value
 * its file last gave, kept while the file is empty, and the last ignored text, so that one is said once, not each poll.
 */
export type Reader<T> = (text: string | undefined, fallback: T) => Setting<T>;

/** How much of a setting's file text an ignored value shows, in characters: our choice, a number and its neighbours. */
export const GIVEN_SHOWN = 80;

/** How much of a setting file's path an ignored value shows, in characters: our choice, a deep path's worth. */
export const PATH_SHOWN = 300;

/**
 * A reader for a file `path` whose value matches `valid`, given as `parsed` makes it, said `no <kind>` otherwise under
 * the settings' name `tool`, the text and the path escaped and cut (`GIVEN_SHOWN`, `PATH_SHOWN`). Each case, so that a
 * bound is never loosened in silence:
 * - a value: taken, and a text that is no value is said again the next time it comes;
 * - an empty file (nothing left once trimmed), which a writer that truncates then writes leaves for a moment: the value
 *   in force kept, the file's last value, else the fallback, in silence;
 * - an absent file: the fallback, said once when the file gave the value in force, nothing said of a file absent from
 *   the start or after a text that is no value, whose own line already said that the fallback applies;
 * - a text that is no value: the fallback, said once until another text comes.
 */
function reader<T>(tool: string, path: string, valid: (value: string) => boolean, parsed: (value: string) => T, kind: string): Reader<T> {
  let ignored: string | undefined;
  /** The value the file gave last, while it is in force: `undefined` once the fallback is. */
  let last: { readonly value: T } | undefined;
  // The file's text and its path are another program's: escaped and cut, so that the line stays one line.
  const shown = escaped(path, PATH_SHOWN);
  return (text, fallback) => {
    if (text === undefined) {
      const gone = last !== undefined;
      last = undefined;
      return { value: fallback, said: gone ? `${tool}: ${shown} is gone: the settings' value applies` : undefined };
    }
    const given = settingValue(text);
    if (given === "") {
      return { value: last === undefined ? fallback : last.value, said: undefined };
    }
    if (valid(given)) {
      ignored = undefined;
      last = { value: parsed(given) };
      return { value: last.value, said: undefined };
    }
    last = undefined;
    const fresh = given !== ignored;
    ignored = given;
    return { value: fallback, said: fresh ? `${tool}: ${shown} holds no ${kind} (${escaped(given, GIVEN_SHOWN)}): ignored` : undefined };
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

