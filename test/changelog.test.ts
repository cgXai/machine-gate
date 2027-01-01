/**
 * The changelog held to its gate (`gates/changelog.ts`): the real file has no problem and holds the package's version,
 * and each refusal of the gate is shown on a cheat, an inline changelog that breaks one rule; and the contributing
 * guide's Development section names exactly the development dependencies package.json holds; and the README and the
 * changelog state what the package versions in one text, the same in both.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { before, changelogProblems, rank, versionHeld } from "../gates/changelog.ts";
import { section } from "../gates/sections.ts";
import { pidMost } from "../src/lock/child.ts";

/** The changelog's text. */
const TEXT = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");

/** The README's text. */
const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");

/**
 * What the package versions and what a release may break, as the README and the changelog both state it: written
 * here, apart from either file, so that the test reads neither for its answer.
 */
const VERSIONING = [
  "**What is versioned:** the command line (its options, its class words and its usage), the exit codes, the settings",
  "file's keys, modes and rules, the `<prefix>` variables, and the log's events and fields. **What is not:** the files of",
  "the store and of the places, which carry no format yet (planned for 0.1.0), and the modules of `dist/`, the run module",
  "and its hooks included. **Until 1.0, any release, pre-releases included, may break what is versioned.** Each break is",
  "an entry of the changelog that opens with **Breaking**, naming the option, key, variable, exit code or log field it",
  "changes; that rule is held by review, not by a check.",
  "",
].join("\n");

/** A changelog in its form: the base each cheat breaks in one place. */
const GOOD = ["# Changelog", "", "Prose.", "", "## [Unreleased]", "", "### Added", "", "- a thing,", "  wrapped", "- another", "", "### Fixed", "", "- a fix", "", "## [0.10.0] - 2026-12-20", "", "### Added", "", "- x", "", "## [0.9.0-rc.1] - 2026-12-01", ""].join("\n");

/** `GOOD` with its line `at` (counted from 1) replaced by `lines`. */
function cheat(at: number, ...lines: string[]): string {
  const all = GOOD.split("\n");
  all.splice(at - 1, 1, ...lines);
  return all.join("\n");
}

describe("the changelog's gate", () => {
  it("finds nothing in a changelog in its form, and holds a version by its section or by an entry in Unreleased", () => {
    expect([changelogProblems(GOOD), versionHeld(GOOD, "0.10.0"), versionHeld(GOOD, "0.11.0"), versionHeld(cheat(9, "").replace("- another", "").replace("- a fix", ""), "0.11.0")]).toStrictEqual([[], true, true, false]);
  });

  it("refuses each break of the form, naming its line", () => {
    expect([
      changelogProblems(cheat(1, "# Change log")),
      changelogProblems(cheat(5, "## [0.11.0] - 2026-12-24")),
      changelogProblems(cheat(17, "## 0.10.0 - 2026-12-20")),
      changelogProblems(cheat(17, "## [0.10.0]")),
      changelogProblems(cheat(23, "## [0.10.0] - 2026-12-01")),
      changelogProblems(cheat(23, "## [0.10.1] - 2026-12-01")),
      changelogProblems(cheat(13, "### Added")),
      changelogProblems(cheat(13, "### Fixes")),
      changelogProblems(cheat(7, "### Changed", "", "- y", "", "### Added")),
      changelogProblems(cheat(3, "#### Prose")),
      changelogProblems(cheat(10, "wrapped")),
      changelogProblems(cheat(8, "  floating")),
      changelogProblems(cheat(9, "* a thing,")),
      changelogProblems(["# Changelog", "", "Prose."].join("\n")),
    ]).toStrictEqual([
      ['line 1: the title is not "# Changelog"'],
      ['line 5: the first section is not "## [Unreleased]": ## [0.11.0] - 2026-12-24'],
      ["line 17: a section heading out of its form: ## 0.10.0 - 2026-12-20"],
      ["line 17: a section heading out of its form: ## [0.10.0]"],
      ["line 23: 0.10.0 does not come before 0.10.0"],
      ["line 23: 0.10.1 does not come before 0.10.0"],
      ["line 13: a kind out of its place: ### Added"],
      ["line 13: a kind out of its place: ### Fixes"],
      ["line 11: a kind out of its place: ### Added"],
      ["line 3: a heading out of the format: #### Prose"],
      ["line 10: a line of Unreleased out of its shape: wrapped"],
      ["line 8: a line of Unreleased out of its shape:   floating"],
      ["line 9: a line of Unreleased out of its shape: * a thing,", "line 10: a line of Unreleased out of its shape:   wrapped"],
      ['the changelog has no "## [Unreleased]" section'],
    ]);
  });

  it("orders versions as SemVer does: numbers by value, a pre-release before its release, identifiers in turn", () => {
    const pairs: readonly (readonly [string, string])[] = [
      ["0.9.0", "0.10.0"],
      ["0.1.0-alpha.1", "0.1.0"],
      ["0.1.0-alpha.1", "0.1.0-alpha.2"],
      ["0.1.0-alpha.9", "0.1.0-alpha.10"],
      ["0.1.0-1", "0.1.0-alpha"],
      ["0.1.0-alpha", "0.1.0-alpha.1"],
      ["0.1.0-alpha", "0.1.0-beta"],
    ];
    expect([pairs.map(([low, high]) => [before(rank(low), rank(high)), before(rank(high), rank(low))]), before(rank("1.2.3"), rank("1.2.3")), rank("1.2.3-rc.4")]).toStrictEqual([pairs.map(() => [true, false]), false, [1, 2, 3, 0, "rc", 4]]);
  });
});

/** A changelog of a title, a blank line and `## [Unreleased]` (lines 1 to 3), then `lines` from line 4. */
function log(...lines: string[]): string {
  return ["# Changelog", "", "## [Unreleased]", ...lines].join("\n");
}

describe("the changelog's gate, at its edges", () => {
  it("takes the six kinds in their order in each section, and refuses each kind before one it follows, or unknown", () => {
    expect([
      changelogProblems(log("### Added", "- a", "### Changed", "- b", "### Deprecated", "- c", "### Removed", "- d", "### Fixed", "- e", "### Security", "- f", "## [1.0.0] - 2026-01-01", "### Deprecated", "### Security")),
      changelogProblems(log("### Removed", "- d", "### Deprecated", "- c")),
      changelogProblems(log("### Security", "- f", "### Fixed")),
      changelogProblems(log("## [1.0.0] - 2026-01-01", "### Security", "### Removed")),
      changelogProblems(log("### Security", "- f", "## [1.0.0] - 2026-01-01", "### Added")),
      changelogProblems(log("### Notes")),
    ]).toStrictEqual([
      [],
      ["line 6: a kind out of its place: ### Deprecated"],
      ["line 6: a kind out of its place: ### Fixed"],
      ["line 6: a kind out of its place: ### Removed"],
      [],
      ["line 4: a kind out of its place: ### Notes"],
    ]);
  });

  it("reads a released heading whole, its numbers of any length, and a pre-release's identifiers none empty", () => {
    expect([
      changelogProblems(log("## ## [1.0.0] - 2026-01-01")),
      changelogProblems(log("## [1.0.0] - 2026-01-01 late")),
      changelogProblems(log("## [10.20.30] - 2026-01-01", "## [9.0.10-rc-1.x-y.2] - 2026-01-01")),
      changelogProblems(log("## [1.0.0-rc..1] - 2026-01-01")),
      changelogProblems(log("## [1.0.0-rc.] - 2026-01-01")),
      changelogProblems(log("## [1.0.0-] - 2026-01-01")),
    ]).toStrictEqual([
      ["line 4: a section heading out of its form: ## ## [1.0.0] - 2026-01-01"],
      ["line 4: a section heading out of its form: ## [1.0.0] - 2026-01-01 late"],
      [],
      ["line 4: a section heading out of its form: ## [1.0.0-rc..1] - 2026-01-01"],
      ["line 4: a section heading out of its form: ## [1.0.0-rc.] - 2026-01-01"],
      ["line 4: a section heading out of its form: ## [1.0.0-] - 2026-01-01"],
    ]);
  });

  it("opens Unreleased with no entry, closes an entry at a blank line, and reads a kind heading before it as out of the format", () => {
    expect([
      changelogProblems(log("  floating")),
      changelogProblems(log("- e", "", "  after a blank")),
      changelogProblems(["# Changelog", "### Added", "## [Unreleased]"].join("\n")),
    ]).toStrictEqual([
      ["line 4: a line of Unreleased out of its shape:   floating"],
      ["line 6: a line of Unreleased out of its shape:   after a blank"],
      ["line 2: a heading out of the format: ### Added"],
    ]);
  });

  it("ranks a release and a pre-release exactly, and orders them at every part, a prefix first", () => {
    const pairs: readonly (readonly [string, string])[] = [
      ["0.1.0", "0.1.1"],
      ["1.0.0-B", "1.0.0-a"],
      ["1.0.0-a.1", "1.0.0-a.b"],
      ["1.0.0-a", "1.0.0-a.0"],
    ];
    expect([
      rank("12.34.56"),
      rank("1.0.0-x1.1x.10.a-b"),
      // A "-" at the very start opens the pre-release too: the numbers before it are none.
      rank("-rc"),
      pairs.map(([low, high]) => [before(rank(low), rank(high)), before(rank(high), rank(low))]),
      before([], []),
      before([1], [1]),
    ]).toStrictEqual([[12, 34, 56, 1], [1, 0, 0, 0, "x1", "1x", 10, "a-b"], [0, 0, "rc"], pairs.map(() => [true, false]), false, false]);
  });

  it("holds a version by its released heading whole, or by an entry within Unreleased alone", () => {
    expect([
      versionHeld("# Changelog\n- x", "0.1.0"),
      versionHeld("## [Unreleased]\n- x", "0.1.0"),
      versionHeld("# Changelog\n- x\n## [Unreleased]\n", "0.1.0"),
      versionHeld("## [Unreleased]\n## [1.0.0] - 2026-01-01\n- x", "2.0.0"),
      versionHeld(log("## [0.1.0] - 2026-01-01"), "0.1.0"),
      versionHeld(log("## [0.1.0] - 2026-01-01"), "0.1"),
      versionHeld(log("## [0.1.0] - 2026-01-01 late"), "0.1.0"),
    ]).toStrictEqual([false, true, false, false, true, false, false]);
  });
});

describe("the changelog", () => {
  it("is in its form, and holds the package's version", () => {
    const manifest: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const version = typeof manifest === "object" && manifest !== null && "version" in manifest && typeof manifest.version === "string" ? manifest.version : "";
    expect([changelogProblems(TEXT), version, versionHeld(TEXT, version)]).toStrictEqual([[], "0.1.0-alpha.1", true]);
  });

  it("is shipped in the package", () => {
    const manifest: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(typeof manifest === "object" && manifest !== null && "files" in manifest && Array.isArray(manifest.files) && manifest.files.includes("CHANGELOG.md")).toBe(true);
  });
});

describe("what the package versions", () => {
  it("is stated once, the README and the changelog holding the same text, and the README's banner pointing to it", () => {
    expect([section(README, "versioning"), section(TEXT, "versioning"), README.split("\n")[3]]).toStrictEqual([
      { text: VERSIONING },
      { text: VERSIONING },
      "> Until 1.0, any release may break: see [Versioning](#versioning).",
    ]);
  });
});

describe("the changelog's record of a release", () => {
  /** The section of `TEXT` under the heading `heading`, its lines joined, up to the next section. */
  const under = (heading: string): string => (TEXT.split(`\n${heading}\n`)[1] ?? "").split("\n## [")[0]?.replace(/\n */gu, " ") ?? "";

  it("corrects under Unreleased the Linux pid bound the 0.1.0-alpha.1 section lists as shipped, which that section, released, keeps", () => {
    // The class (an entry describing a platform its release refuses) is review; this holds the one case found.
    const linux = String(pidMost("linux"));
    expect([under("## [0.1.0-alpha.1] - 2026-12-26").includes(linux), under("## [Unreleased]").includes(
      `- The changelog of 0.1.0-alpha.1 lists as shipped a pid bound on Linux, above ${linux}: that version runs on macOS only, where a ticket naming a pid above ${String(pidMost("darwin"))} is left out, and the Linux bound comes with the Linux readers planned for 0.2.0.`,
    )]).toStrictEqual([true, true]);
  });

  it("corrects under Unreleased the date the 0.1.0-alpha.1 section carries, which that section, released, keeps", () => {
    // 2026-12-30 is a fact of the release, written as a literal: the day the tag v0.1.0-alpha.1 was made and the
    // package published. That a later section's date matches its tag is held by review until 0.1.0.
    expect([TEXT.includes("\n## [0.1.0-alpha.1] - 2026-12-26\n"), under("## [Unreleased]").includes(
      "- The changelog dates 0.1.0-alpha.1 2026-12-26, the day its section was written: that version was tagged and published on 2026-12-30.",
    )]).toStrictEqual([true, true]);
  });
});

describe("the contributing guide's Development section", () => {
  it("names exactly the development dependencies package.json holds", () => {
    const manifest: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const held = typeof manifest === "object" && manifest !== null && "devDependencies" in manifest && typeof manifest.devDependencies === "object" && manifest.devDependencies !== null ? Object.keys(manifest.devDependencies).sort() : [];
    const read = section(readFileSync(new URL("../CONTRIBUTING.md", import.meta.url), "utf8"), "development");
    // Each bullet names its dependencies, in code quotes, before its colon.
    const bullets = "text" in read ? read.text.split("\n").filter((line) => line.startsWith("- ")) : [read.error];
    const listed = bullets.flatMap((line) => [...(line.split(":")[0] ?? "").matchAll(/`([^`]+)`/gu)].map((match) => String(match[1])));
    expect([held.length, [...listed].sort()]).toStrictEqual([11, held]);
  });

  it("names the steps `pnpm check` runs, as package.json's script runs them, what CI runs besides, and the register gate", () => {
    const manifest: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const scripts = typeof manifest === "object" && manifest !== null && "scripts" in manifest && typeof manifest.scripts === "object" && manifest.scripts !== null ? manifest.scripts : {};
    const check = "check" in scripts && typeof scripts.check === "string" ? scripts.check : "";
    const steps = check.split(" && ").map((step) => `\`${step}\``);
    const read = section(readFileSync(new URL("../CONTRIBUTING.md", import.meta.url), "utf8"), "development");
    const text = "text" in read ? read.text.replace(/\n */gu, " ") : read.error;
    expect([
      steps,
      text.includes(`\`pnpm check\`, which runs ${steps.slice(0, -1).join(", ")} and ${String(steps.at(-1))}`),
      text.includes("CI also runs `pnpm audit`, `pnpm build` and the pack gate, and after `pnpm mutants` the register gate `gates/survivors.ts`"),
    ]).toStrictEqual([["`pnpm typecheck`", "`pnpm lint`", "`pnpm test`"], true, true]);
  });
});
