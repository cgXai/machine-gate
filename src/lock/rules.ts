/**
 * The lock's mode selection rules: an ordered list in the settings' `[rules]` section, the first that holds choosing the
 * active mode, evaluated at each admission poll; the manual override (`--mode set <name>`, `mode.ts`) wins over every
 * rule, and `--mode clear` returns to them. Each line is `<kind> = <argument> -> <mode>`, or `default = <mode>`, its
 * kind one of `RULE_KINDS`:
 * - `running = <names> -> <mode>` holds while a process of one of the names runs, each name compared exactly with the
 *   basename `ps` lists for it, as the measure guard compares its disturbers (`PS_QUERY`, `seen`, `running`); a reading
 *   that cannot see the processes decides nothing, and the base applies, said with why;
 * - `window = HH:MM-HH:MM -> <mode>` holds from its first minute, local time, up to but not including its last, the
 *   window crossing midnight when its end comes before its start;
 * - `default = <mode>` always holds: it ends the list, a rule after it refused as one that never holds.
 * "None of these running" is the order of two rules: `running = <names> -> <a>`, then `default = <b>`.
 */

import { escaped } from "../escaped.ts";
import { running, wrongWith, type Process } from "./disturbers.ts";
import { markdownProse } from "./words.ts";

/** One rule, its line in the settings file, and the mode it chooses when it holds. */
export type Rule = { readonly line: number; readonly mode: string } & (
  | { readonly kind: "running"; readonly names: readonly string[] }
  | { readonly kind: "window"; readonly from: number; readonly to: number }
  | { readonly kind: "default" }
);

/** A rule's kind. */
export type RuleKind = Rule["kind"];

/** Each kind of rule, as the README's table gives it: its argument and what makes it hold, and an example. */
export const RULE_KINDS: Readonly<Record<RuleKind, { readonly form: string; readonly holds: string; readonly example: string }>> = {
  running: { form: "`running = <names> -> <mode>`", holds: "while a process of one of the names, separated by commas, runs (its basename as `ps` lists it, compared exactly)", example: "`running = Media Player, Chat -> shared`" },
  window: { form: "`window = HH:MM-HH:MM -> <mode>`", holds: "from its first minute, local time, up to but not including its last, crossing midnight when the end comes first", example: "`window = 22:00-07:00 -> night`" },
  default: { form: "`default = <mode>`", holds: "always: the last rule", example: "`default = away`" },
};

/** The README's table of the rule kinds. */
export function rulesTable(): string {
  const rows = Object.values(RULE_KINDS).map((kind) => markdownProse(`| ${kind.form} | ${kind.holds} | ${kind.example} |`));
  return ["| Rule | Holds | Example |", "| --- | --- | --- |", ...rows, ""].join("\n");
}

/** Whether `kind` is a rule kind. */
function isKind(kind: string): kind is RuleKind {
  return Object.hasOwn(RULE_KINDS, kind);
}

/** A window as a line writes it: two times of day, each two-digit hours and minutes. */
const WINDOW = /^([01][0-9]|2[0-3]):([0-5][0-9])-([01][0-9]|2[0-3]):([0-5][0-9])$/u;

/** What separates a rule's argument from the mode it chooses. */
const CHOOSES = " -> ";

/** The minute of the day the hours `hours` and minutes `minutes` name, from 0. */
function minuteAt(hours: string, minutes: string): number {
  return Number(hours) * 60 + Number(minutes);
}

/** The window `text` names, in minutes of the day, or why it is none. */
function windowOf(text: string): { readonly from: number; readonly to: number } | { readonly why: string } {
  const read = WINDOW.exec(text);
  if (read === null) {
    return { why: `a window is HH:MM-HH:MM, two times of day: '${escaped(text, 40)}'` };
  }
  // Stryker disable next-line StringLiteral: the pattern requires every group, so a match holds each and the defaults are never taken; equivalent.
  const [, fromHours = "", fromMinutes = "", toHours = "", toMinutes = ""] = read;
  const from = minuteAt(fromHours, fromMinutes);
  const to = minuteAt(toHours, toMinutes);
  return from === to ? { why: `a window from a time to the same time is empty; every day is the default rule: '${escaped(text, 40)}'` } : { from, to };
}

/** The names `text` lists, separated by commas, each a name the guard can match, given once; or why it is none. */
function namesIn(text: string): { readonly names: readonly string[] } | { readonly why: string } {
  const names = new Set<string>();
  for (const name of text.split(",").map((one) => one.trim())) {
    const why = name === "" ? "an empty name" : wrongWith(name, names);
    if (why !== undefined) {
      return { why: `${why}: '${escaped(name, 80)}'` };
    }
    names.add(name);
  }
  return { names: [...names] };
}

/**
 * The rule the line `line` gives as `kind` (the key) and `value`, or why it is refused: an unknown kind, an argument
 * its kind does not read, or no `-> <mode>` where its kind takes one. The mode it names is checked by the caller,
 * once every mode is read.
 */
export function ruleOf(kind: string, value: string, line: number): { readonly rule: Rule } | { readonly why: string } {
  if (!isKind(kind)) {
    return { why: `unknown rule kind '${escaped(kind, 40)}'; a rule is ${Object.keys(RULE_KINDS).join(", ")}` };
  }
  if (kind === "default") {
    return { rule: { kind, mode: value, line } };
  }
  const at = value.lastIndexOf(CHOOSES);
  if (at === -1) {
    return { why: `${kind} takes '<argument> -> <mode>': '${escaped(value, 80)}'` };
  }
  const argument = value.slice(0, at).trim();
  const mode = value.slice(at + CHOOSES.length).trim();
  if (kind === "window") {
    const span = windowOf(argument);
    return "why" in span ? span : { rule: { kind, ...span, mode, line } };
  }
  const names = namesIn(argument);
  return "why" in names ? names : { rule: { kind, names: names.names, mode, line } };
}

/** Whether the minute of the day `minute` lies in the window from `from` up to but not including `to`. */
export function inWindow(from: number, to: number, minute: number): boolean {
  return from <= to ? minute >= from && minute < to : minute >= from || minute < to;
}

/** The minute of the day of the instant `ms`, in the process's local time. */
export function localMinute(ms: number): number {
  const date = new Date(ms);
  return date.getHours() * 60 + date.getMinutes();
}

/** A minute of the day as a line writes it, `HH:MM`. */
function timeOf(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** What the rules read: the processes, read at most once and only when a rule asks, and the minute of the day. */
export interface Facts {
  /** The processes now, as the guard reads them (`seen`), or why they cannot be seen. */
  readonly processes: () => { readonly processes: readonly Process[] } | { readonly unseen: string };
  /** The minute of the day now, local time. */
  readonly minute: number;
}

/**
 * What the rules chose: the mode of the first rule that holds, with its place and why it holds; none held; or the
 * processes a `running` rule reads could not be seen, which stops the list there.
 */
export type Choice =
  | { readonly kind: "chosen"; readonly mode: string; readonly index: number; readonly rule: Rule; readonly why: string }
  | { readonly kind: "none" }
  | { readonly kind: "unseen"; readonly index: number; readonly rule: Rule; readonly why: string };

/** The first of `rules` that holds under `facts`, in order. */
export function choose(rules: readonly Rule[], facts: Facts): Choice {
  let seenNow: ReturnType<Facts["processes"]> | undefined;
  for (const [index, rule] of rules.entries()) {
    switch (rule.kind) {
      case "default":
        return { kind: "chosen", mode: rule.mode, index, rule, why: "the default" };
      case "window":
        if (inWindow(rule.from, rule.to, facts.minute)) {
          return { kind: "chosen", mode: rule.mode, index, rule, why: `${timeOf(rule.from)}-${timeOf(rule.to)} holds ${timeOf(facts.minute)}` };
        }
        break;
      case "running": {
        seenNow ??= facts.processes();
        if ("unseen" in seenNow) {
          return { kind: "unseen", index, rule, why: seenNow.unseen };
        }
        const found = running(seenNow.processes, rule.names)[0];
        if (found !== undefined) {
          return { kind: "chosen", mode: rule.mode, index, rule, why: `${escaped(found.name, 80)} is running` };
        }
        break;
      }
    }
  }
  return { kind: "none" };
}
