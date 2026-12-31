/**
 * The gate of the register of the mutants left alive: `mutants-survived.txt` lists exactly the mutants the mutation
 * run's JSON report (Stryker's `json` reporter) leaves alive, survived or reached by no test (`REGISTERED`), each as
 * many times as the run has it (`registerProblems`), so that a limit the register declares is held by the run: a
 * survivor it does not list, or one it lists that the run detected, fails the job. Every other mutant the run must have
 * judged: detected (`DETECTED`: killed, timed out or refused by the compiler), or ignored by a disable comment the
 * registers of disable comments list (`explained`); a mutant whose run crashed or did not end (`REFUSED`), and one
 * ignored with no such comment, fails the job whatever the register says. A mutant that timed out counts as detected:
 * it is not listed, and which mutants time out is not compared between runs, so a survivor slow enough under load can
 * pass as a timeout. The workflows run it after the mutation tests, from the package's root (`survivorsCommand`,
 * through `processIo`); its exit codes follow the tools' contract: 0 when the register is exact and every mutant
 * judged, 1 when not or a file cannot be read, 2 for a usage error.
 */

import { readFileSync } from "node:fs";
import { escaped } from "../src/escaped.ts";
import { disablesOf, listedIn, registerOf, type Disable, type Entry } from "./disables.ts";

/**
 * The statuses Stryker writes for a mutant: exactly the `MutantStatus` of its report schema (a test reads it from the
 * installed package). Each is in one of `DETECTED`, `REGISTERED` and `REFUSED`, but `Ignored`, which `explained` judges.
 */
const STATUSES: readonly string[] = ["Killed", "Survived", "NoCoverage", "CompileError", "RuntimeError", "Timeout", "Ignored", "Pending"];

/**
 * The statuses of a mutant the run detected, which pass and are never registered: killed by a test; timed out, which
 * Stryker counts as detected (its default time limit, not derived for this package); or refused by the type checker,
 * so that it never compiles.
 */
const DETECTED: readonly string[] = ["Killed", "Timeout", "CompileError"];

/** The statuses of a mutant left alive, which pass only when the register lists them: survived the tests, or reached by none. */
const REGISTERED: readonly string[] = ["Survived", "NoCoverage"];

/**
 * The statuses of a mutant the run did not judge, which fail whatever the register says: its run crashed
 * (`RuntimeError`), or did not end (`Pending`).
 */
const REFUSED: readonly string[] = ["RuntimeError", "Pending"];

/** The register of the equivalent mutants' disable comments, read from the package's root. */
const EQUIVALENT_REGISTER = "mutants-equivalent.txt";

/** The register of the other reviewed bypasses, read from the package's root. */
const BYPASS_REGISTER = "proof-bypasses.txt";

/** A mutator's name as the register holds it: Stryker's names, one word in capitals and small letters. */
const MUTATOR = /^[A-Z][A-Za-z]*$/u;

/** A file's path as the register holds it: no space, no colon, no control character, never empty. */
const FILE = /^[^\s:\p{Cc}]+$/u;

/** One entry of the register: `<file>:<line>:<column> <status> <mutator>`, line and column from 1, as the report gives them. */
const ENTRY = /^[^\s:\p{Cc}]+:[1-9][0-9]*:[1-9][0-9]* (?:Survived|NoCoverage) [A-Z][A-Za-z]*$/u;

/** How much of a text from the report or the register a message quotes. */
const QUOTED = 200;

/** A mutant left alive or not judged, read from the report: where it starts, its status and its mutator. */
interface Alive {
  /** The file's path, as the report names it. */
  readonly file: string;
  /** Its start line, from 1. */
  readonly line: number;
  /** Its start column, from 1. */
  readonly column: number;
  /** One of `REGISTERED` or `REFUSED`, or `Ignored`. */
  readonly status: string;
  /** The mutator's name. */
  readonly mutator: string;
}

/** Whether `value` is a non-null object that is not an array, so that its fields can be read by name. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `value` is an integer from 1: a line or a column of the report. */
function isPosition(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

/** The register's entry of a mutant left alive: `<file>:<line>:<column> <status> <mutator>`. */
function entryOf(entry: Alive): string {
  return `${entry.file}:${String(entry.line)}:${String(entry.column)} ${entry.status} ${entry.mutator}`;
}

/**
 * The key that orders a mutant left alive: its file, its line and column as numbers (written with ten digits, more than
 * any source's lines or columns), its status, its mutator, then its entry, joined by a character no part holds, so that
 * sorting keys in code units orders by each part in turn, and the entry is what follows the key's last separator.
 */
function placeKey(entry: Alive): string {
  return [entry.file, String(entry.line).padStart(10, "0"), String(entry.column).padStart(10, "0"), entry.status, entry.mutator, entryOf(entry)].join("\u0000");
}

/**
 * Whether the disable comments `disables` of a file explain its ignored mutant of `mutator` starting on `line`: one
 * stands on the line before it, names its mutator, and is listed in `listed` (the entries of the registers of disable
 * comments), as Stryker's `next-line` directive ignores the mutants of the line after it.
 */
function explained(disables: readonly Disable[], listed: readonly Entry[], line: number, mutator: string): boolean {
  return disables.some((one) => one.line === line - 1 && one.mutators?.split(",").includes(mutator) === true && listedIn(one, listed));
}

/** The entries of `found`, sorted by file, line and column as numbers, status, then mutator (`placeKey`). */
function sorted(found: readonly Alive[]): readonly string[] {
  return found.map(placeKey).sort().map((key) => key.slice(key.lastIndexOf("\u0000") + 1));
}

/**
 * The entries of the mutants `report` leaves alive (`REGISTERED`) and of those it did not judge (`REFUSED`, and an
 * ignored mutant no disable comment of `listed` explains, read from the file's source in the report), once per mutant,
 * each sorted (`sorted`); or the one line refusing the first part that is not as Stryker's JSON reporter writes it: a
 * file the register cannot name, a mutant with no mutator, status or start, a status Stryker does not write, a mutator
 * the register cannot hold, or a file with an ignored mutant and no source.
 */
export function reportSurvivors(report: unknown, listed: readonly Entry[]): { readonly entries: readonly string[]; readonly unjudged: readonly string[] } | { readonly error: string } {
  if (!isRecord(report) || !isRecord(report["files"])) {
    return { error: "the report is not an object with its files" };
  }
  const alive: Alive[] = [];
  const unjudged: Alive[] = [];
  for (const [file, content] of Object.entries(report["files"])) {
    if (!FILE.test(file)) {
      return { error: `the report names a file the register cannot hold: ${escaped(file, QUOTED)}` };
    }
    const mutants = isRecord(content) ? content["mutants"] : undefined;
    if (!isRecord(content) || !Array.isArray(mutants)) {
      return { error: `the report's file ${escaped(file, QUOTED)} holds no list of mutants` };
    }
    const source = content["source"];
    // The file's disable comments, read once, at its first ignored mutant.
    let disables: readonly Disable[] | undefined;
    for (const [index, found] of mutants.entries()) {
      const location = isRecord(found) ? found["location"] : undefined;
      const start = isRecord(location) ? location["start"] : undefined;
      const mutator = isRecord(found) ? found["mutatorName"] : undefined;
      const status = isRecord(found) ? found["status"] : undefined;
      const line = isRecord(start) ? start["line"] : undefined;
      const column = isRecord(start) ? start["column"] : undefined;
      if (typeof mutator !== "string" || typeof status !== "string" || !isPosition(line) || !isPosition(column)) {
        return { error: `the report's mutant ${String(index + 1)} of ${escaped(file, QUOTED)} has no mutator, status and start line and column` };
      }
      if (!STATUSES.includes(status)) {
        return { error: `the report's mutant ${String(index + 1)} of ${escaped(file, QUOTED)} has a status Stryker does not write: ${escaped(status, QUOTED)}` };
      }
      if (DETECTED.includes(status)) {
        continue;
      }
      if (!MUTATOR.test(mutator)) {
        return { error: `the report's mutant ${String(index + 1)} of ${escaped(file, QUOTED)} names a mutator the register cannot hold: ${escaped(mutator, QUOTED)}` };
      }
      if (REGISTERED.includes(status)) {
        alive.push({ file, line, column, status, mutator });
        continue;
      }
      if (!REFUSED.includes(status)) {
        // `Ignored`, the one status left: passed only when a listed disable comment explains it.
        if (typeof source !== "string") {
          return { error: `the report's file ${escaped(file, QUOTED)} holds an ignored mutant but no source to read its disable comments from` };
        }
        disables ??= disablesOf(file, source);
        if (explained(disables, listed, line, mutator)) {
          continue;
        }
      }
      unjudged.push({ file, line, column, status, mutator });
    }
  }
  return { entries: sorted(alive), unjudged: sorted(unjudged) };
}

/**
 * The entries of the register `text`, in its order, its comment lines (opening with `#`) apart; or the one line
 * refusing it: a text that does not end with a line break, or a line that is neither a comment nor an entry, a blank
 * one included. An empty text is a register of no entry.
 */
export function registerEntries(text: string): { readonly entries: readonly string[] } | { readonly error: string } {
  if (text === "") {
    return { entries: [] };
  }
  if (!text.endsWith("\n")) {
    return { error: "the register does not end with a line break" };
  }
  const entries: string[] = [];
  for (const [index, line] of text.slice(0, -1).split("\n").entries()) {
    if (line.startsWith("#")) {
      continue;
    }
    if (!ENTRY.test(line)) {
      return { error: `line ${String(index + 1)} of the register is no entry <file>:<line>:<column> Survived|NoCoverage <mutator>: ${escaped(line, QUOTED)}` };
    }
    entries.push(line);
  }
  return { entries };
}

/**
 * Each entry of `alive` the register `listed` lacks (`not listed: <entry>`), then each it lists that `alive` does not
 * hold (`listed but not alive: <entry>`), as many times as their counts differ, sorted within each kind.
 */
export function registerProblems(listed: readonly string[], alive: readonly string[]): readonly string[] {
  const missing = [...listed];
  const unlisted: string[] = [];
  for (const entry of alive) {
    const at = missing.indexOf(entry);
    if (at === -1) {
      unlisted.push(entry);
    } else {
      missing.splice(at, 1);
    }
  }
  return [...unlisted.sort().map((entry) => `not listed: ${entry}`), ...missing.sort().map((entry) => `listed but not alive: ${entry}`)];
}

/** What the command reads and writes: its lines on stdout and stderr, and the files it reads. */
export interface SurvivorsIo {
  /** Writes one line on stdout: a difference. */
  readonly say: (line: string) => void;
  /** Writes one line on stderr: the summary or an error. */
  readonly fail: (line: string) => void;
  /** A file's text, as UTF-8; throws when it cannot be read. */
  readonly read: (path: string) => string;
}

/** The process's own io: stdout, stderr and the real file system. */
export const processIo: SurvivorsIo = {
  say: (line) => process.stdout.write(`${line}\n`),
  fail: (line) => process.stderr.write(`${line}\n`),
  read: (path) => readFileSync(path, "utf8"),
};

/** The code of a file-system error, or its message when it has none, or the text of a thrown value that is no error. */
function causeOf(error: unknown): string {
  if (error instanceof Error) {
    return "code" in error && typeof error.code === "string" ? error.code : error.message;
  }
  return String(error);
}

/**
 * The gate as the workflows run it, from the package's root; its arguments follow it, after `--` when one starts with a
 * dash, which node would otherwise read as its own option.
 */
export const SURVIVORS_COMMAND = "node --input-type=module -e 'import { survivorsCommand, processIo } from \"./gates/survivors.ts\"; process.exitCode = survivorsCommand(process.argv.slice(1), processIo);'";

/** The gate's usage, line by line, which `--help` prints. */
export const SURVIVORS_USAGE: readonly string[] = [
  "usage: survivors <register> <report>",
  "Checks that the register (mutants-survived.txt) lists exactly the mutants the mutation run's JSON report leaves",
  "alive, survived or reached by no test, each as many times as the run has it, and that the run judged every other",
  "mutant: killed, timed out (counted as detected, never listed) or refused by the compiler, or ignored by a disable",
  "comment on the line before it that mutants-equivalent.txt or proof-bypasses.txt lists. Exit 0 when it does, 1 when",
  "it does not or a file cannot be read, 2 for a usage error.",
];

/**
 * Checks the register in `args[0]` against the report in `args[1]`, the ignored mutants against the registers of
 * disable comments (`EQUIVALENT_REGISTER`, `BYPASS_REGISTER`, read from the working directory, the package's root): each
 * mutant not judged then each difference on stdout and one summary on stderr, exit 1; nothing, exit 0; one line and
 * exit 1 when a file cannot be read or is not as its reader requires.
 * `--help` alone prints the usage on stdout, exit 0; any other arguments, or an argument opening with a dash, are a
 * usage error naming the command that prints it, exit 2.
 */
export function survivorsCommand(args: readonly string[], io: SurvivorsIo): number {
  if (args.length === 1 && args[0] === "--help") {
    for (const line of SURVIVORS_USAGE) {
      io.say(line);
    }
    return 0;
  }
  const [register, report] = args;
  if (args.length !== 2 || register === undefined || report === undefined || args.some((arg) => arg.startsWith("-"))) {
    io.fail(`error: survivors: expected the register and the mutation report (see: ${SURVIVORS_COMMAND} -- --help)`);
    return 2;
  }
  const read = (path: string): string | undefined => {
    try {
      return io.read(path);
    } catch (error: unknown) {
      io.fail(`error: survivors: cannot read ${escaped(path, QUOTED)}: ${escaped(causeOf(error), QUOTED)}`);
      return undefined;
    }
  };
  const registerText = read(register);
  const reportText = registerText === undefined ? undefined : read(report);
  if (registerText === undefined || reportText === undefined) {
    return 1;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(reportText);
  } catch {
    io.fail(`error: survivors: ${escaped(report, QUOTED)} is no JSON`);
    return 1;
  }
  const listedComments: Entry[] = [];
  for (const path of [EQUIVALENT_REGISTER, BYPASS_REGISTER]) {
    const text = read(path);
    if (text === undefined) {
      return 1;
    }
    const entries = registerOf(path, text);
    if ("error" in entries) {
      io.fail(`error: survivors: ${entries.error}`);
      return 1;
    }
    listedComments.push(...entries.entries);
  }
  const alive = reportSurvivors(parsed, listedComments);
  if ("error" in alive) {
    io.fail(`error: survivors: ${escaped(report, QUOTED)}: ${alive.error}`);
    return 1;
  }
  const listed = registerEntries(registerText);
  if ("error" in listed) {
    io.fail(`error: survivors: ${escaped(register, QUOTED)}: ${listed.error}`);
    return 1;
  }
  const problems = [...alive.unjudged.map((entry) => `not judged: ${entry}`), ...registerProblems(listed.entries, alive.entries)];
  for (const problem of problems) {
    io.say(problem);
  }
  if (problems.length > 0) {
    io.fail(`error: survivors: ${String(problems.length)} problem${problems.length === 1 ? "" : "s"} between the register and the mutants the run left alive or did not judge`);
    return 1;
  }
  return 0;
}
