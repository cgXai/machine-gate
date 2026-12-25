/**
 * The changelog's shape, as Keep a Changelog writes it, cut down to this package: `# Changelog`, its prose, then
 * `## [Unreleased]` first and `## [X.Y.Z(-pre)] - YYYY-MM-DD` sections in strictly decreasing SemVer order; under each
 * section its kinds of entry once each, in the format's order, and no other heading; under `[Unreleased]` every line
 * blank, a `### <kind>` heading, a `- ` entry or a line indented under one. A version is held when its section exists,
 * or, before the commit that makes the section, when `[Unreleased]` holds an entry: the package keeps its entries
 * there until then, and the release refuses a tag whose section is missing.
 */

/** The kinds of entry, in Keep a Changelog's order. */
export const KINDS: readonly string[] = ["Added", "Changed", "Deprecated", "Removed", "Fixed", "Security"];

/** A released section's heading: its version (a pre-release's identifiers dot-separated, none empty) and date. */
const RELEASED = /^## \[(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)\] - \d{4}-\d{2}-\d{2}$/u;

/**
 * A version as SemVer orders it: its three numbers, then 1 for a release or 0 for a pre-release (a pre-release comes
 * before its release), then the pre-release's identifiers (after the first `-`), numbers as numbers and words as text.
 */
export function rank(version: string): readonly (number | string)[] {
  const dash = version.indexOf("-");
  const core = (dash < 0 ? version : version.slice(0, dash)).split(".").map(Number);
  if (dash < 0) {
    return [...core, 1];
  }
  return [...core, 0, ...version.slice(dash + 1).split(".").map((part) => (/^\d+$/u.test(part) ? Number(part) : part))];
}

/**
 * Whether the rank `left` comes before `right`: at the first part that differs, a number before a word, numbers by
 * value, words by their code units; a list that is a prefix of the other comes first.
 */
export function before(left: readonly (number | string)[], right: readonly (number | string)[]): boolean {
  for (const [index, x] of left.entries()) {
    const y = right[index];
    if (y === undefined) {
      return false;
    }
    if (typeof x !== typeof y) {
      return typeof x === "number";
    }
    if (x < y) {
      return true;
    }
    if (y < x) {
      return false;
    }
  }
  return left.length < right.length;
}

/** The section a line of the changelog lies in: its heading, the place of its last kind, and whether an entry is open. */
interface Open {
  /** The section's heading line. */
  readonly heading: string;
  /** The place in `KINDS` of the section's last kind heading, -1 before any. */
  last: number;
  /** Whether the line before was an entry or a line indented under one. */
  inEntry: boolean;
}

/** Every problem of the changelog `text`, each naming its line (counted from 1), in the file's order. */
export function changelogProblems(text: string): string[] {
  const lines = text.split("\n");
  const problems: string[] = lines[0] === "# Changelog" ? [] : [`line 1: the title is not "# Changelog"`];
  let open: Open | undefined;
  let previous: string | undefined;
  for (const [index, line] of lines.entries()) {
    const at = `line ${String(index + 1)}`;
    if (line.startsWith("## ")) {
      const first = open === undefined;
      open = { heading: line, last: -1, inEntry: false };
      if (first) {
        if (line !== "## [Unreleased]") {
          problems.push(`${at}: the first section is not "## [Unreleased]": ${line}`);
        }
        continue;
      }
      const version = RELEASED.exec(line)?.[1];
      if (version === undefined) {
        problems.push(`${at}: a section heading out of its form: ${line}`);
      } else {
        if (previous !== undefined && !before(rank(version), rank(previous))) {
          problems.push(`${at}: ${version} does not come before ${previous}`);
        }
        previous = version;
      }
    } else if (line.startsWith("### ") && open !== undefined) {
      const place = KINDS.indexOf(line.slice(4));
      if (place <= open.last) {
        problems.push(`${at}: a kind out of its place: ${line}`);
      } else {
        open.last = place;
      }
      open.inEntry = false;
    } else if (line.startsWith("#") && index > 0) {
      problems.push(`${at}: a heading out of the format: ${line}`);
    } else if (open?.heading === "## [Unreleased]") {
      if (line.startsWith("- ")) {
        open.inEntry = true;
      } else if (line === "") {
        open.inEntry = false;
      } else if (!(open.inEntry && line.startsWith("  "))) {
        problems.push(`${at}: a line of Unreleased out of its shape: ${line}`);
      }
    }
  }
  return open === undefined ? [...problems, `the changelog has no "## [Unreleased]" section`] : problems;
}

/** Whether the changelog `text` holds `version`: its section exists, or `[Unreleased]` holds an entry. */
export function versionHeld(text: string, version: string): boolean {
  const lines = text.split("\n");
  if (lines.some((line) => RELEASED.exec(line)?.[1] === version)) {
    return true;
  }
  const start = lines.indexOf("## [Unreleased]");
  if (start < 0) {
    return false;
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  return (end < 0 ? rest : rest.slice(0, end)).some((line) => line.startsWith("- "));
}
