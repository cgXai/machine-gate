/**
 * The supply chain's settings: pnpm's settings exactly as written (the release age, no build script at install), and
 * the dependencies' licences held to the list below, a licence added to the tree failing here until it is reviewed.
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { unlistedLicences } from "../gates/supply.ts";

/** The package's root. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The licences the tooling may carry, each reviewed: all of them permissive, or data (CC-BY, CC0) or weak copyleft for files used unchanged (MPL-2.0). */
const ALLOWED = ["0BSD", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "BlueOak-1.0.0", "CC-BY-3.0", "CC-BY-4.0", "CC0-1.0", "ISC", "MIT", "MPL-2.0"];

describe("pnpm's settings", () => {
  it("take a release only once it is a day old, run no dependency's build script at install, and lift the mutation tool's two advisories by overrides", () => {
    const lines = readFileSync(new URL("../pnpm-workspace.yaml", import.meta.url), "utf8")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toStrictEqual([
      "minimumReleaseAge: 1440",
      "strictDepBuilds: true",
      "onlyBuiltDependencies: []",
      "overrides:",
      '  "typed-rest-client>qs": 6.17.2',
      '  "@stryker-mutator/core>minimatch": 11.0.22',
    ]);
  });
});

describe("the licences", () => {
  it("name every licence outside the list with its packages, and refuse a report out of its form", () => {
    expect([
      unlistedLicences({ MIT: [{ name: "a" }], "GPL-3.0": [{ name: "b" }, { name: "c" }], AGPL: [{ name: "d" }] }, ["MIT"]),
      unlistedLicences({ MIT: [{ name: "a" }] }, ["MIT"]),
      unlistedLicences({ MIT: [{ title: "a" }] }, ["MIT"]),
      unlistedLicences({ MIT: "a" }, ["MIT"]),
      unlistedLicences({ MIT: [null] }, ["MIT"]),
      unlistedLicences({ MIT: ["a"] }, ["MIT"]),
      unlistedLicences({ MIT: [{ name: 1 }] }, ["MIT"]),
      unlistedLicences([], ["MIT"]),
      unlistedLicences(null, ["MIT"]),
      unlistedLicences("MIT", ["MIT"]),
    ]).toStrictEqual([
      ["AGPL: d", "GPL-3.0: b, c"],
      [],
      ["MIT: a package list out of its form"],
      ["MIT: a package list out of its form"],
      ["MIT: a package list out of its form"],
      ["MIT: a package list out of its form"],
      ["MIT: a package list out of its form"],
      ["the licence report is not an object of licences"],
      ["the licence report is not an object of licences"],
      ["the licence report is not an object of licences"],
    ]);
  });

  it("of the installed tree are each on the list, and the package ships no dependency", () => {
    const run = spawnSync("pnpm", ["licenses", "list", "--json"], { cwd: ROOT, encoding: "utf8" });
    const manifest: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const report: unknown = run.status === 0 ? JSON.parse(run.stdout) : run.stderr;
    // The control: the report names the tooling's main licence, so an empty report cannot pass.
    const named = typeof report === "object" && report !== null && "MIT" in report;
    expect([run.status, named, unlistedLicences(report, ALLOWED), typeof manifest === "object" && manifest !== null && "dependencies" in manifest]).toStrictEqual([0, true, [], false]);
  });
});
