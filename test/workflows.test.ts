import { describe, expect, it } from "vitest";
import { meaningful } from "../gates/workflows.ts";

/** A hash of 40 hexadecimal digits. */
const HASH = "3d3c42e5aac5ba805825da76410c181273ba90b1";

describe("a workflow's meaningful lines", () => {
  it("drop comment lines and blank lines, a commented step included, and read each action as its tag", () => {
    const text = ["# the checks", "name: ci", "", "jobs:", "  check:", "    steps:", `      - uses: actions/checkout@${HASH} # v7.0.1`, "      # - run: pnpm mutants", "        with:", `          uses-not: x`, "      - run: pnpm test # kept: a comment after a command", ""].join("\n");
    expect(meaningful(text)).toStrictEqual({
      lines: ["name: ci", "jobs:", "  check:", "    steps:", "      - uses: actions/checkout@v7.0.1", "        with:", "          uses-not: x", "      - run: pnpm test # kept: a comment after a command"],
    });
  });

  it("refuses an action pinned by a tag, a branch, a short hash, or a hash with no tag, by its line", () => {
    expect(
      ["- uses: actions/checkout@v7", "- uses: actions/checkout@main", "- uses: actions/checkout@3d3c42e", `- uses: actions/checkout@${HASH}`, `- uses: actions/checkout@${HASH} # main`, "  uses: ./local"].map((line) => meaningful(`name: x\n${line}`)),
    ).toStrictEqual(
      ["- uses: actions/checkout@v7", "- uses: actions/checkout@main", "- uses: actions/checkout@3d3c42e", `- uses: actions/checkout@${HASH}`, `- uses: actions/checkout@${HASH} # main`, "uses: ./local"].map((line) => ({ error: `line 2: an action pinned by no full commit hash with its tag: ${line}` })),
    );
  });
});
