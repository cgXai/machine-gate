/**
 * The exit codes of a run, one table that the README's section is written from (`exitsSection`), so that the codes a
 * user reads are those the code gives: each code or range with its meaning, then what a full store does and how a
 * caller tells a refusal from the command's own code.
 */

import { markdownProse } from "./words.ts";

/** The exit code of a measure invalidated by a disturber: sysexits' EX_TEMPFAIL, "try again later". */
export const INVALIDATED_EXIT = 75;

/** One row of the table: the code or codes, and what they mean. */
interface ExitRow {
  /** The code, a range, or `the command's own`. */
  readonly code: string;
  /** What it means, as the README says it. */
  readonly meaning: string;
}

/** The exit codes, in the README's order. */
const EXITS: readonly ExitRow[] = [
  { code: "0", meaning: "`--help` or `-h`, `--version`, `--mode show`, `--mode set` or `--mode clear`, `--reserve`, done" },
  { code: "the command's own", meaning: "the command ran; its code is passed through unchanged, a 1 or a 2 among them" },
  {
    code: "1",
    meaning:
      "the `machine-gate` program itself failed while the command ran (a command's own 1 reads the same); or a sub-command that runs no command could not do its work: `--mode set` or `--mode clear` whose write the file system refused, `--reserve` whose write was refused or whose pid names no process or cannot be read, `--version` whose manifest cannot be read",
  },
  {
    code: "2",
    meaning:
      "the command was not run: a usage error (an unknown option among them), or a refusal before the start (a settings file it cannot use, no Node, one too old, or one whose version it cannot read, a system other than macOS, a program that cannot load, a nested call, a `/bin/ps` that cannot read the run's start time, a lock, store or place it did not make or others may write in, a store it cannot write for another reason than want of space); or the command's own 2",
  },
  { code: String(INVALIDATED_EXIT), meaning: "a measure was invalidated by a disturber; rerun it. The command's own code is kept in the log and on the stderr line" },
  {
    code: "126, 127",
    meaning: "the command could not be executed, or was not found; the line quotes the system's own reason (`spawn <command> ENOENT`, `EACCES`). Found only at the start, after the wait (see What it does not do)",
  },
  { code: "128 + n", meaning: "a signal `n` ended the run while it waited, or ended the command (the command's own code)" },
];

/** What a full store does, said after the table. */
const FULL_STORE =
  "A store that cannot be written for want of space (a full disk, a quota reached) is no failure: the run waits, said as\nany wait, and goes once it can write. A store removed while a run waits is made again once; removed again, the run ends\nwith 2.";

/** How a caller tells a refusal from the command's own code, said last. */
const TELLING =
  "These codes depart on purpose from a common convention that gives every failure but a usage error 1: a refusal of\n`machine-gate`'s own is 2, so that a caller tells it apart from the command's own 1, which it passes on. A command's\nown 2 is passed on too and reads as a refusal does; the refusal's one `error:` line, and the log, which records a\ncommand's start, tell them apart.";

/** The README's exit-code section between its markers: the table from `EXITS`, as prose a page renders, then the two paragraphs. */
export function exitsSection(): string {
  const rows = EXITS.map((row) => markdownProse(`| ${row.code} | ${row.meaning} |`));
  return ["| Code | Meaning |", "|---|---|", ...rows, "", FULL_STORE, "", TELLING, ""].join("\n");
}
