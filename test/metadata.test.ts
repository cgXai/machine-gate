/**
 * The package's words as a user first meets them: its description on the registry, its version, and the README's
 * banner and status heading, held exactly, so that a release cannot carry a description or a banner from another
 * state of the tool. The version and the banner's words follow the release decision for each version: changing one
 * changes this test in the same commit.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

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
        `> **Pre-alpha (${String(version)}): not for production.** macOS only; Linux is planned for 0.1.0.`,
        "> Expect breaking changes before 0.1.0.",
        "> What is not done yet is listed under [Known limits](#known-limits).",
      ],
      ["## Known limits"],
    ]);
  });
});
