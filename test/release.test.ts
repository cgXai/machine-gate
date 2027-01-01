/**
 * The release workflow, read as text: it publishes only from a tag equal to the package's version, through npm's
 * trusted publishing in the `release` environment with no token, every version to the dist-tag `latest`.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PACK_COMMAND } from "../gates/pack.ts";
import { section } from "../gates/sections.ts";
import { SURVIVORS_COMMAND } from "../gates/survivors.ts";
import { meaningful } from "../gates/workflows.ts";

/** The meaningful lines of the workflow at `path` (`meaningful`: no comment, so a commented check is not read as one). */
function linesOf(path: string): readonly string[] {
  const read = meaningful(readFileSync(new URL(path, import.meta.url), "utf8"));
  return "lines" in read ? read.lines : [read.error];
}

/** The workflow's lines. */
const LINES = linesOf("../.github/workflows/release.yml");

/** The lines of the checks' workflow, which every push and pull request runs. */
const CI = linesOf("../.github/workflows/ci.yml");

/** The package's manifest. */
const MANIFEST: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

/** The build job's lines: it checks, tests, packs and holds no identity token. */
const BUILD = LINES.slice(LINES.indexOf("  build:"), LINES.indexOf("  publish:"));

/** The publish job's lines: it holds the identity token and runs no code of the repository. */
const PUBLISH = LINES.slice(LINES.indexOf("  publish:"));

describe("the release workflow", () => {
  it("runs on a tag only, contents read-only everywhere, the identity token only in the publish job, in the release environment", () => {
    expect([
      LINES.indexOf("on:") + 1 === LINES.indexOf("  push:") && LINES[LINES.indexOf("  push:") + 1],
      [BUILD.length > 0, PUBLISH.length > 0],
      LINES.slice(0, LINES.indexOf("jobs:")).filter((line) => /^\s+(id-token|contents|actions):/u.test(line)),
      BUILD.filter((line) => /^\s+(id-token|contents|actions):|^\s+environment:/u.test(line)),
      PUBLISH.filter((line) => /^\s+(id-token|contents|actions):|^\s+environment:/u.test(line)),
      PUBLISH.includes("    needs: build"),
    ]).toStrictEqual(['    tags: ["v*"]', [true, true], ["  contents: read"], ["      contents: read", "      actions: read"], ["    environment: release", "      contents: read", "      id-token: write"], true]);
  });

  it("runs no code of the repository and no dependency beside the identity token: no checkout, no install, no pnpm", () => {
    expect(PUBLISH.filter((line) => /checkout|pnpm|install|npx|node -/u.test(line))).toStrictEqual([]);
  });

  it("publishes, once and to latest, the tarball the build checked, its sha256 compared first, its scripts not run", () => {
    const compared = PUBLISH.indexOf('          echo "$SHA256  $RUNNER_TEMP/package.tgz" | shasum -a 256 -c');
    const published = PUBLISH.indexOf('        run: npm publish "$RUNNER_TEMP/package.tgz" --ignore-scripts --tag latest');
    expect([compared > 0, published > compared, LINES.filter((line) => line.includes("npm publish")).length]).toStrictEqual([true, true, 1]);
  });

  it("checks the tag against v<version>, on main, its commit green in the checks, before the tests", () => {
    const at = (text: string): number => BUILD.findIndex((line) => line.includes(text));
    const checks = [at('[ "$GITHUB_REF_NAME" = "v$version" ]'), at('git merge-base --is-ancestor "$GITHUB_SHA" origin/main'), at("--workflow ci.yml --commit \"$GITHUB_SHA\" --status success")];
    expect([checks.every((line) => line > 0), checks.every((line) => line < BUILD.indexOf("      - run: pnpm test")), BUILD.includes("          fetch-depth: 0")]).toStrictEqual([true, true, true]);
  });

  it("runs the mutation tests, then the register gate on their report, after the tests and before it packs", () => {
    const tests = BUILD.indexOf("      - run: pnpm test");
    const mutants = BUILD.indexOf("      - run: pnpm mutants");
    const gate = BUILD.indexOf(`        run: ${SURVIVORS_COMMAND} mutants-survived.txt reports/mutation/mutation.json`);
    const packed = BUILD.indexOf("      - name: The packed package holds exactly its files, and runs, its built entry through its launcher");
    expect([tests > 0, mutants > tests, gate > mutants, packed > gate]).toStrictEqual([true, true, true, true]);
  });

  it("holds no npm token: trusted publishing alone; the one token is the workflow's own, read-only, in the build", () => {
    expect([LINES.filter((line) => /TOKEN|secrets\./u.test(line)), BUILD.includes("          GH_TOKEN: ${{ github.token }}")]).toStrictEqual([["          GH_TOKEN: ${{ github.token }}"], true]);
  });

  it("keeps no credential in a checkout: every checkout leaves its token out", () => {
    const checkouts = [...LINES, ...CI].flatMap((line, at, all) => (line.includes("actions/checkout@") ? [all.slice(at + 1, at + 4).includes("          persist-credentials: false")] : []));
    expect(checkouts).toStrictEqual([true, true, true]);
  });

  it("names the repository npm's trusted publishing must match", () => {
    expect(typeof MANIFEST === "object" && MANIFEST !== null && "repository" in MANIFEST ? MANIFEST.repository : undefined).toStrictEqual({ type: "git", url: "git+https://github.com/cgXai/machine-gate.git" });
  });
});

/** The step that checks the packed package holds exactly its files (`gates/pack.ts`), then runs it as a user installs it. */
const PACKED = [
  "      - name: The packed package holds exactly its files, and runs, its built entry through its launcher",
  "        run: |",
  '          npm pack --pack-destination "$RUNNER_TEMP"',
  '          tar -xzf "$RUNNER_TEMP"/machine-gate-*.tgz -C "$RUNNER_TEMP"',
  '          node --input-type=module -e \'import { packCommand, processIo } from "./gates/pack.ts"; process.exitCode = packCommand(process.argv.slice(1), processIo);\' "$RUNNER_TEMP/package" src',
  '          sh "$RUNNER_TEMP/package/machine-gate" --help > "$RUNNER_TEMP/help.txt"',
  '          head -1 "$RUNNER_TEMP/help.txt" | grep -qxF "usage: $RUNNER_TEMP/package/machine-gate [--light | --heavy | --measure] [--gpu] [--] <command> [<argument>...]"',
];

/** Where `lines` hold `PACKED` whole, -1 when they do not. */
function packedAt(lines: readonly string[]): number {
  return lines.findIndex((_line, at) => PACKED.every((step, offset) => lines[at + offset] === step));
}

describe("the packed package", () => {
  it("runs in the checks after the tests, and in the release build after the mutation tests", () => {
    const checks = packedAt(CI);
    // The release's step carries its id, by which its sha256 reaches the publish job.
    const release = packedAt(BUILD.filter((line) => line !== "        id: pack"));
    expect([checks > CI.indexOf("      - run: pnpm test"), checks < CI.indexOf("  mutants:"), release > BUILD.filter((line) => line !== "        id: pack").indexOf("      - run: pnpm mutants")]).toStrictEqual([true, true, true]);
  });
});

describe("the checks' workflow", () => {
  it("runs the mutation tests in a job of their own on macOS, the system the tool runs on, after a frozen install", () => {
    const job = CI.indexOf("  mutants:");
    const steps = CI.slice(job);
    expect([job > CI.indexOf("  check:"), steps.find((line) => line.startsWith("    runs-on:")), steps.filter((line) => line.startsWith("      - run: "))]).toStrictEqual([true, "    runs-on: macos-latest", ["      - run: pnpm install --frozen-lockfile", "      - run: pnpm mutants"]]);
  });
});

describe("the contributing guide's release section", () => {
  it("names, as review-only settings, the environment the publishing job runs in, the tags the workflow takes and the workflow npm trusts", () => {
    const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
    // The control first: what the section must name is read from the workflow itself.
    const environment = /^ {4}environment: (\S+)$/mu.exec(workflow)?.[1];
    const tags = /^ {4}tags: \["([^"]+)"\]$/mu.exec(workflow)?.[1];
    const read = section(readFileSync(new URL("../CONTRIBUTING.md", import.meta.url), "utf8"), "release");
    const text = "text" in read ? read.text.replace(/\n */gu, " ") : read.error;
    expect([environment, tags]).toStrictEqual(["release", "v*"]);
    expect(
      [
        "(review only)",
        "The `release` environment exists and requires a reviewer's approval",
        "Tags matching `v*` are protected: only the repository's owner may create them.",
        "names this repository, the workflow `release.yml` and the environment `release`, and nothing else.",
      ].filter((said) => !text.includes(said)),
    ).toStrictEqual([]);
  });
});

describe("the pack gate's command", () => {
  it("is the one the workflows run, so that the hint of its usage error runs as they do", () => {
    expect(PACKED[4]).toBe(`          ${PACK_COMMAND} "$RUNNER_TEMP/package" src`);
  });
});

describe("the mutation tests' bar", () => {
  it("reports survivors without failing only while the version is a pre-release of 0.1.0, and fails on any from 0.1.0", () => {
    const manifest: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const stryker: unknown = JSON.parse(readFileSync(new URL("../stryker.config.json", import.meta.url), "utf8"));
    const version = typeof manifest === "object" && manifest !== null && "version" in manifest ? manifest.version : undefined;
    const thresholds = typeof stryker === "object" && stryker !== null && "thresholds" in stryker ? stryker.thresholds : undefined;
    const bar = typeof thresholds === "object" && thresholds !== null && "break" in thresholds ? thresholds.break : undefined;
    // The owner's decision for 0.1.0-alpha.1 alone (2026-12-25), kept for 0.1.0-alpha.2: survivors listed as a known limit,
    // the job reporting them.
    expect([version, bar]).toStrictEqual(typeof version === "string" && version.startsWith("0.1.0-") ? [version, 0] : [version, 100]);
  });
});
