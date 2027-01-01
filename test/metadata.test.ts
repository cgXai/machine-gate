/**
 * The package's words as a user first meets them: its description on the registry, its version, and the README's
 * banner and status heading, held exactly, so that a release cannot carry a description or a banner from another
 * state of the tool. The version and the banner's words follow the release decision for each version: changing one
 * changes this test in the same commit.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pidMost } from "../src/lock/child.ts";

/** The package's manifest. */
const MANIFEST: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

/** The README's lines. */
const README = readFileSync(new URL("../README.md", import.meta.url), "utf8").split("\n");

/** The manifest's field `key`, or undefined. */
function field(key: string): unknown {
  return typeof MANIFEST === "object" && MANIFEST !== null && key in MANIFEST ? Object.entries(MANIFEST).find(([name]) => name === key)?.[1] : undefined;
}

describe("the package's metadata", () => {
  it("says first that it is a pre-alpha, for macOS only and not for production, then every class the tool gates", () => {
    expect(field("description")).toBe(
      "Pre-alpha, not for production, macOS only. A local scheduler that starts each run only when a shared machine has room for its class (light, heavy or measure): a queue, start rules on memory, load and disk, and a guard for timing runs. Its known limits are listed in the README.",
    );
  });

  it("states in the README's banner the version package.json holds, the one source of it, and where the known limits are", () => {
    const version = field("version");
    // The platforms and the bar, as the owner decided for this pre-alpha: three lines, no promise beyond them.
    expect([version, README.slice(2, 5), README.filter((line) => line.startsWith("## Status") || line === "## Known limits")]).toStrictEqual([
      "0.1.0-alpha.1",
      [
        `> **Pre-alpha (${String(version)}): not for production.** macOS only; Linux is planned for 0.2.0.`,
        "> Until 1.0, any release may break: see [Versioning](#versioning).",
        "> What is not done yet is listed under [Known limits](#known-limits).",
      ],
      ["## Known limits"],
    ]);
  });

  it("plans Linux for 0.2.0, never for 0.1.0, in every sentence of the README that names it (the owner's choice, 2026-12-30)", () => {
    // A paragraph is a run of lines up to a blank line, the next list item or the next quoted line, so that a sentence
    // wrapped across lines is read whole; it is cut into sentences at a full stop (bold markers kept) and a space. A
    // sentence naming Linux and a plan names 0.2.0, and none names Linux with 0.1.0.
    const paragraphs: string[][] = [[]];
    for (const line of README) {
      if (line.trim() === "" || /^\s*(?:[-*>]|\d+\.) /u.test(line)) paragraphs.push([]);
      if (line.trim() !== "") paragraphs.at(-1)?.push(line.trim());
    }
    const linux = paragraphs
      .flatMap((lines) => lines.join(" ").split(/(?<=\.\**) +/u))
      .filter((text) => text.includes("Linux"));
    expect([
      linux.filter((text) => text.includes("0.1.0")),
      linux.filter((text) => text.includes("planned") && !text.includes("0.2.0")),
      linux.some((text) => text.includes("planned for 0.2.0")),
    ]).toStrictEqual([[], [], true]);
  });

  it("gives the largest pid of each system as the code bounds it: macOS's now, Linux's with its readers", () => {
    const text = README.join(" ").replace(/ +/gu, " ");
    expect(text.includes(`the largest pid a process can have (macOS's ${String(pidMost("darwin"))}, \`PID_MOST\`; Linux's, below \`pid_max\`, at most ${String(pidMost("linux"))})`)).toBe(true);
  });

  it("says that the ticket's declared field, like the rest of the store, is outside the package's versioning", () => {
    const text = README.map((line) => line.trim()).join(" ");
    expect(text.includes("Each ticket file holds a `declared` field, what its run needs (one core, no memory, no time), kept for another reader of the same queue and not read by the admission; like the rest of the store, it is outside the package's versioning.")).toBe(true);
  });

  it("names the launcher's Node refusals under Install, a missing Node, an older one and one whose version it cannot read in the shape its tests hold, and in the exit codes", () => {
    const text = README.join(" ");
    // 40 is the length the launcher's tests accept, and one past it they refuse.
    expect([text.includes("it refuses a missing or older Node, or one whose version it cannot read (anything but one line of `v<major>.<minor>.<patch>`, at most 40 characters), with one line and exit 2"), README.filter((line) => line.startsWith("| 2 |") && line.includes("no Node, one too old, or one whose version it cannot read")).length]).toStrictEqual([true, 1]);
  });

  it("says under Install how a project's own install is called, by its path, by npx and from a package script", () => {
    const start = README.indexOf("## Install");
    const at = README.findIndex((line, index) => index > start && line.startsWith("In one project instead"));
    expect(README.slice(at, at + 2)).toStrictEqual([
      "In one project instead, `npm install --save-dev machine-gate` puts the command at `node_modules/.bin/machine-gate`, the",
      "one `npx machine-gate` and a package script's `machine-gate` run.",
    ]);
  });

  it("names, where the README gives the log's path, the state directory it is in and each place that directory comes from", () => {
    // Read whole across its wrapped lines; that the store's three sources are those of run.ts's stateDir is review.
    const start = README.findIndex((line) => line.startsWith("Every start, wait and end"));
    const end = README.findIndex((line, at) => at > start && line.trim() === "");
    expect(README.slice(start, end).join(" ").split(". ")[1]).toBe("A refusal (exit 2) is said on stderr only and writes no event of its own");
    expect(README.slice(start, end).join(" ").split(". ")[0]).toBe(
      "Every start, wait and end is one JSON line in `log.jsonl` of the state directory: the settings' `state_dir` (`~/.local/state/machine-gate` by default), or, beside a lock `<prefix>LOCK` names, `<prefix>STATE_DIR` or the lock's path with `.state` added",
    );
  });
});
