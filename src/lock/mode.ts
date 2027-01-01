/**
 * The lock's active mode: one of the settings' `[mode <name>]` sections, chosen at each poll (`active`) by the manual
 * override, else by the settings' rules (`rules.ts`), else none, the base. The override is one file of the store
 * (`MODE_FILE`, the name and a newline), which `--mode set <name>` writes whole by a rename and `--mode clear`
 * removes, returning to the rules; `--mode show` says the active mode and what chose it. The run merges the mode over
 * the base; a file that names no mode of the settings, or holds no mode name, leaves the choice to the rules, and a
 * rule whose processes cannot be read leaves the base, each said once while it stays so.
 */

import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { escaped, wordsOf } from "../escaped.ts";
import { PS_QUERY, seen } from "./disturbers.ts";
import { writeWhole } from "./files.ts";
import { fileText, ownDirectoryProblem } from "./places.ts";
import type { Answer } from "./query.ts";
import { choose, localMinute, type Facts } from "./rules.ts";
import { BASE, merged, type Settings } from "./settings.ts";
import { refusalLine, usageError } from "./words.ts";

/** The active mode's file, in the store's directory. */
export const MODE_FILE = "mode";

/** The text of a mode file: one mode name, as the settings write one (`KINDS.name`), and its newline. */
const NAMED = /^[a-z][a-z0-9-]{0,39}\n$/u;

/** What the mode file holds: no file, a mode name, no mode name, or a file it cannot read at `path`, with why. */
export type ModeFile = { readonly kind: "none" } | { readonly kind: "named"; readonly name: string } | { readonly kind: "malformed" } | { readonly kind: "unreadable"; readonly path: string; readonly why: string };

/**
 * The mode file of the store `stateDir`, as it is now (`fileText`): none when it is absent, unreadable with why when
 * it cannot be read (a directory in its place, a file this user cannot read), else a mode name or no mode name.
 */
export function readMode(stateDir: string): ModeFile {
  const path = join(stateDir, MODE_FILE);
  const read = fileText(path);
  if (read.kind !== "text") {
    return read.kind === "absent" ? { kind: "none" } : { kind: "unreadable", path, why: read.why };
  }
  return NAMED.test(read.text) ? { kind: "named", name: read.text.slice(0, -1) } : { kind: "malformed" };
}

/**
 * The active mode: its settings merged over the base, its name (none for the base), what chose it as `--mode show`
 * says it, and what the run says once while it stays so (a mode file it cannot use, a rule it cannot read).
 */
export interface Active {
  /** The settings under the mode, or the base's. */
  readonly settings: Settings;
  /** The mode's name; `undefined` for the base. */
  readonly mode: string | undefined;
  /** What chose it, as `--mode show` says it. */
  readonly how: string;
  /** What the run says once while it stays so; `undefined` when nothing is amiss. */
  readonly note: string | undefined;
}

/**
 * The active mode under `settings`: the one the mode file `file` names (the manual override) when the settings define
 * it, else the first of the settings' rules that holds under `facts`, else the base. A mode file that names no mode
 * of the settings, or holds no mode name, leaves the choice to the rules; a rule whose processes cannot be read stops
 * them, and the base applies.
 */
export function active(settings: Settings, file: ModeFile, facts: Facts): Active {
  let amiss: string | undefined;
  if (file.kind === "malformed") {
    amiss = "the mode file holds no mode name";
  } else if (file.kind === "unreadable") {
    amiss = `the mode file ${escaped(file.path, 300)} cannot be read (${escaped(file.why, 80)})`;
  } else if (file.kind === "named") {
    const mode = settings.modes.get(file.name);
    if (mode !== undefined) {
      return { settings: merged(settings, mode), mode: file.name, how: "set by --mode set", note: undefined };
    }
    amiss = `the mode file names '${file.name}', which the settings do not define`;
  }
  /** `text` after what is amiss with the mode file, if anything is. */
  const after = (text: string): string => (amiss === undefined ? text : `${amiss}; ${text}`);
  const base = (how: string, note: string | undefined): Active => ({ settings, mode: undefined, how, note: note === undefined ? undefined : `${note}: the base settings apply` });
  if (settings.rules.length === 0) {
    return base(after("the settings give no rule"), amiss);
  }
  const choice = choose(settings.rules, facts);
  switch (choice.kind) {
    case "none":
      return base(after("no rule holds"), amiss === undefined ? undefined : after("no rule holds"));
    case "unseen": {
      const why = after(`rule ${String(choice.index + 1)}, line ${String(choice.rule.line)}, cannot be read: ${choice.why}`);
      return base(why, why);
    }
    case "chosen": {
      const how = after(`rule ${String(choice.index + 1)}, line ${String(choice.rule.line)}: ${choice.why}`);
      const mode = settings.modes.get(choice.mode);
      if (mode === undefined) {
        // The parser refuses a rule naming no mode it defines; settings built otherwise may still hold one.
        const why = `${how}, a mode the settings do not define`;
        return base(why, why);
      }
      return { settings: merged(settings, mode), mode: choice.mode, how, note: amiss === undefined ? undefined : `${amiss}: the rules apply` };
    }
  }
}

/** What the rules read on the machine: the processes as the guard reads them, each reading bounded, and the clock. */
export interface FactsIo {
  /** Runs a query, bounded by `timeoutMs` (`query.ts`). */
  readonly query: (program: string, args: readonly string[], timeoutMs?: number) => Answer;
  /** The time now, in ms since the epoch. */
  readonly now: () => number;
  /** This process's pid, which a reading of the processes must list. */
  readonly pid: number;
}

/** The facts the rules read now: the processes read once if a rule asks, by `PS_QUERY` within `timeoutMs`, and the local minute. */
export function factsOf(io: FactsIo, timeoutMs: number): Facts {
  return { minute: localMinute(io.now()), processes: () => seen(io.query(...PS_QUERY, timeoutMs), io.pid) };
}

/** What the mode command needs: what the rules read, its output streams and a token that names a temporary file uniquely. */
export interface ModeIo extends FactsIo {
  /** Writes to stdout. */
  readonly out: (text: string) => void;
  /** Writes to stderr. */
  readonly err: (text: string) => void;
  /** A fresh token, safe in a file name (a UUID). */
  readonly token: () => string;
  /** This user's id, whose store alone a mode is written into. */
  readonly uid: number;
}

/**
 * The mode command, `args` the words after `--mode`, under `settings`, the store in `stateDir`: `set <name>` writes the
 * file whole (a temporary file renamed over it), `show` prints the active mode or `base` and, in parentheses, what
 * chose it (`Active.how`), and `clear` removes the file, returning to the rules; its exit code: 2 for any other form,
 * a mode the settings lack or a store the run would refuse, 1 when the file system refuses the write or the removal
 * (said in one line, the mode as it was). It runs no command, so a 1 here is told apart from no command's own. The store is `stateDir`, and the processes a rule reads are read within `readTimeoutMs`.
 */
export function modeCommand(args: readonly string[], script: string, io: ModeIo, { stateDir, readTimeoutMs }: { readonly stateDir: string; readonly readTimeoutMs: number }, settings: Settings): number {
  const [verb, name, ...more] = args;
  /** The one line and code of a write or a removal the file system refused, the mode as it was. */
  const unwritten = (error: unknown): number => {
    io.err(`error: ${settings.name}: the mode cannot be written in ${escaped(stateDir, 300)}: ${escaped(wordsOf(error), 400)}; the mode is as it was\n`);
    return 1;
  };
  if (verb === "set" && name !== undefined && more.length === 0) {
    if (!settings.modes.has(name)) {
      const known = [...settings.modes.keys()];
      io.err(`${usageError(settings.name, `unknown mode '${escaped(name, 40)}'; ${known.length === 0 ? "the settings define no mode" : `the settings define: ${known.join(", ")}`}`, script)}\n`);
      return 2;
    }
    try {
      mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    } catch (error: unknown) {
      return unwritten(error);
    }
    // The store a run would refuse is never written: another user's, or one others may write in.
    const problem = ownDirectoryProblem(stateDir, io.uid);
    if (problem !== undefined) {
      io.err(`${refusalLine(settings.name, `the store ${escaped(stateDir, 300)} cannot be used: ${escaped(problem, 400)}; no mode set`)}\n`);
      return 2;
    }
    try {
      writeWhole(join(stateDir, MODE_FILE), `${name}\n`, join(stateDir, `${MODE_FILE}.${io.token()}`));
    } catch (error: unknown) {
      return unwritten(error);
    }
    return 0;
  }
  if (verb === "show" && name === undefined) {
    const now = active(settings, readMode(stateDir), factsOf(io, readTimeoutMs));
    io.out(`${now.mode ?? BASE} (${now.how})\n`);
    return 0;
  }
  if (verb === "clear" && name === undefined) {
    try {
      rmSync(join(stateDir, MODE_FILE), { force: true });
    } catch (error: unknown) {
      return unwritten(error);
    }
    return 0;
  }
  io.err(`${usageError(settings.name, "--mode takes set <name>, show or clear", script)}\n`);
  return 2;
}
