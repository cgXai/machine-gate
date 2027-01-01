/**
 * The law of the workflows: each is exactly the text below, up to its comments, its blank lines and the commit hash of
 * each action (`meaningful`, which also requires every action pinned by a full hash with its tag), so that a step
 * dropped, commented out or changed fails here, never in a run that went green without it.
 */

import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { meaningful } from "../gates/workflows.ts";

/** The checks of every push and pull request, as `meaningful` reads them. */
const CI = [
  "name: ci",
  "on:",
  "  push:",
  "    branches: [main]",
  "  pull_request:",
  "  workflow_dispatch:",
  "permissions:",
  "  contents: read",
  "concurrency:",
  "  group: ci-${{ github.ref }}",
  "  cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}",
  "jobs:",
  "  check:",
  "    strategy:",
  "      fail-fast: false",
  "      matrix:",
  "        os: [macos-latest]",
  "        node: [22.18.0, 26.15.1]",
  "    runs-on: ${{ matrix.os }}",
  "    timeout-minutes: 20",
  "    steps:",
  "      - uses: actions/checkout@v7.0.1",
  "        with:",
  "          persist-credentials: false",
  "      - uses: pnpm/action-setup@v6.1.1",
  "      - uses: actions/setup-node@v7.1.0",
  "        with:",
  "          node-version: ${{ matrix.node }}",
  "          cache: pnpm",
  "      - run: pnpm install --frozen-lockfile",
  "      - name: No known advisory in any dependency, development tools included",
  "        run: pnpm audit",
  "      - run: pnpm typecheck",
  "      - run: pnpm lint",
  "      - run: pnpm test",
  "      - run: pnpm build",
  "      - name: The packed package holds exactly its files, and runs, its built entry through its launcher",
  "        run: |",
  "          npm pack --pack-destination \"$RUNNER_TEMP\"",
  "          tar -xzf \"$RUNNER_TEMP\"/machine-gate-*.tgz -C \"$RUNNER_TEMP\"",
  "          node --input-type=module -e 'import { packCommand, processIo } from \"./gates/pack.ts\"; process.exitCode = packCommand(process.argv.slice(1), processIo);' \"$RUNNER_TEMP/package\" src",
  "          sh \"$RUNNER_TEMP/package/machine-gate\" --help > \"$RUNNER_TEMP/help.txt\"",
  "          head -1 \"$RUNNER_TEMP/help.txt\" | grep -qxF \"usage: $RUNNER_TEMP/package/machine-gate [--light | --heavy | --measure] [--gpu] [--] <command> [<argument>...]\"",
  "  mutants:",
  "    runs-on: macos-latest",
  "    timeout-minutes: 180",
  "    steps:",
  "      - uses: actions/checkout@v7.0.1",
  "        with:",
  "          persist-credentials: false",
  "      - uses: pnpm/action-setup@v6.1.1",
  "      - uses: actions/setup-node@v7.1.0",
  "        with:",
  "          node-version: 22.18.0",
  "          cache: pnpm",
  "      - run: pnpm install --frozen-lockfile",
  "      - run: pnpm mutants",
  "      - name: The mutants left alive are exactly those the register lists",
  "        run: node --input-type=module -e 'import { survivorsCommand, processIo } from \"./gates/survivors.ts\"; process.exitCode = survivorsCommand(process.argv.slice(1), processIo);' mutants-survived.txt reports/mutation/mutation.json",
];

/** The release, as `meaningful` reads it. */
const RELEASE = [
  "name: release",
  "on:",
  "  push:",
  "    tags: [\"v*\"]",
  "permissions:",
  "  contents: read",
  "concurrency:",
  "  group: release",
  "  cancel-in-progress: false",
  "jobs:",
  "  build:",
  "    runs-on: macos-latest",
  "    timeout-minutes: 180",
  "    permissions:",
  "      contents: read",
  "      actions: read",
  "    outputs:",
  "      sha256: ${{ steps.pack.outputs.sha256 }}",
  "    steps:",
  "      - uses: actions/checkout@v7.0.1",
  "        with:",
  "          fetch-depth: 0",
  "          persist-credentials: false",
  "      - uses: pnpm/action-setup@v6.1.1",
  "      - uses: actions/setup-node@v7.1.0",
  "        with:",
  "          node-version: 22.18.0",
  "      - name: The tag is the package's version",
  "        run: |",
  "          version=$(node -p 'require(\"./package.json\").version')",
  "          [ \"$GITHUB_REF_NAME\" = \"v$version\" ] || { echo \"error: release: the tag $GITHUB_REF_NAME is not v$version\"; exit 1; }",
  "      - name: The changelog has the version's section, dated",
  "        run: |",
  "          version=$(node -p 'require(\"./package.json\").version')",
  "          grep -Eq \"^## \\[$version\\] - [0-9]{4}-[0-9]{2}-[0-9]{2}$\" CHANGELOG.md || { echo \"error: release: CHANGELOG.md has no section for $version\"; exit 1; }",
  "      - name: The tagged commit is on main",
  "        run: |",
  "          git fetch --no-tags origin main",
  "          git merge-base --is-ancestor \"$GITHUB_SHA\" origin/main || { echo \"error: release: the tag $GITHUB_REF_NAME is not on main\"; exit 1; }",
  "      - name: The tagged commit passed the checks",
  "        env:",
  "          GH_TOKEN: ${{ github.token }}",
  "        run: |",
  "          passed=$(gh run list --repo \"$GITHUB_REPOSITORY\" --workflow ci.yml --commit \"$GITHUB_SHA\" --status success --json databaseId --jq length)",
  "          [ \"$passed\" -ge 1 ] || { echo \"error: release: the checks have not passed on $GITHUB_SHA\"; exit 1; }",
  "      - run: pnpm install --frozen-lockfile",
  "      - run: pnpm typecheck",
  "      - run: pnpm lint",
  "      - run: pnpm test",
  "      - run: pnpm mutants",
  "      - name: The mutants left alive are exactly those the register lists",
  "        run: node --input-type=module -e 'import { survivorsCommand, processIo } from \"./gates/survivors.ts\"; process.exitCode = survivorsCommand(process.argv.slice(1), processIo);' mutants-survived.txt reports/mutation/mutation.json",
  "      - name: The packed package holds exactly its files, and runs, its built entry through its launcher",
  "        id: pack",
  "        run: |",
  "          npm pack --pack-destination \"$RUNNER_TEMP\"",
  "          tar -xzf \"$RUNNER_TEMP\"/machine-gate-*.tgz -C \"$RUNNER_TEMP\"",
  "          node --input-type=module -e 'import { packCommand, processIo } from \"./gates/pack.ts\"; process.exitCode = packCommand(process.argv.slice(1), processIo);' \"$RUNNER_TEMP/package\" src",
  "          sh \"$RUNNER_TEMP/package/machine-gate\" --help > \"$RUNNER_TEMP/help.txt\"",
  "          head -1 \"$RUNNER_TEMP/help.txt\" | grep -qxF \"usage: $RUNNER_TEMP/package/machine-gate [--light | --heavy | --measure] [--gpu] [--] <command> [<argument>...]\"",
  "          mv \"$RUNNER_TEMP\"/machine-gate-*.tgz \"$RUNNER_TEMP/package.tgz\"",
  "          echo \"sha256=$(shasum -a 256 \"$RUNNER_TEMP/package.tgz\" | cut -d ' ' -f 1)\" >> \"$GITHUB_OUTPUT\"",
  "      - uses: actions/upload-artifact@v7.0.2",
  "        with:",
  "          name: package",
  "          path: ${{ runner.temp }}/package.tgz",
  "          if-no-files-found: error",
  "  publish:",
  "    needs: build",
  "    runs-on: macos-latest",
  "    environment: release",
  "    timeout-minutes: 20",
  "    permissions:",
  "      contents: read",
  "      id-token: write",
  "    steps:",
  "      - uses: actions/download-artifact@v8.0.2",
  "        with:",
  "          name: package",
  "          path: ${{ runner.temp }}",
  "      - name: The tarball is the one the build checked",
  "        env:",
  "          SHA256: ${{ needs.build.outputs.sha256 }}",
  "        run: |",
  "          echo \"$SHA256  $RUNNER_TEMP/package.tgz\" | shasum -a 256 -c",
  "      - uses: actions/setup-node@v7.1.0",
  "        with:",
  "          node-version: 26.15.1",
  "          registry-url: https://registry.npmjs.org",
  "      - name: npm 11.21.3, as the pinned Node ships it, for trusted publishing (11.5.1 or later)",
  "        run: |",
  "          [ \"$(npm --version)\" = \"11.21.3\" ] || { echo \"error: release: npm $(npm --version) is not the 11.21.3 Node 26.15.1 ships\"; exit 1; }",
  "      - name: Publish",
  "        run: npm publish \"$RUNNER_TEMP/package.tgz\" --ignore-scripts --tag latest",
];

describe("the workflows", () => {
  it("say in the checks' header that they run on macOS alone, and why", () => {
    const header = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8").split("\n").filter((line) => line.startsWith("#")).map((line) => line.replace(/^# ?/u, "")).join(" ");
    expect(header.includes("on macOS, the one system machine-gate runs on today (on any other its entry refuses to start; a Linux job comes with the Linux readers)")).toBe(true);
  });

  it("say in each header what the mutation job holds for 0.1.0-alpha.1 and 0.1.0-alpha.2: survivors reported, each listed, the list held to the run", () => {
    const said = "report the mutants left alive without failing for 0.1.0-alpha.1 and 0.1.0-alpha.2 alone, and fail when mutants-survived.txt does not list exactly those the run left alive (gates/survivors.ts); from 0.1.0 they fail on any surviving mutant";
    const header = (name: string): string => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8").split("\n").filter((line) => line.startsWith("#")).map((line) => line.replace(/^# ?/u, "")).join(" ");
    expect([header("ci.yml").includes(said), header("release.yml").includes(said), `${header("ci.yml")} ${header("release.yml")}`.includes("which fail on any surviving mutant")]).toStrictEqual([true, true, false]);
  });

  it("test the Node versions the README names, the floor and the 23 line's edge being package.json's engines and .node-version", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8").replace(/\n */gu, " ");
    const engines: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect([
      CI.includes("        node: [22.18.0, 26.15.1]"),
      readme.includes("The checks run under Node 22.18.0 and 26.15.1 (the current LTS)"),
      readme.includes("macOS and Node 22.18 or later, and 23.6 or later on the 23 line, the first there that strips types by default (https://nodejs.org/en/blog/release/v23.6.0)."),
      typeof engines === "object" && engines !== null && "engines" in engines ? engines.engines : undefined,
      readFileSync(new URL("../.node-version", import.meta.url), "utf8"),
    ]).toStrictEqual([true, true, true, { node: "^22.18.0 || >=23.6.0" }, "22.18.0\n"]);
  });

  it("name only gates the tree holds: each ./gates/<x>.ts a step imports exists, so that no step runs a missing check", () => {
    const named = [...CI, ...RELEASE].flatMap((line) => [...line.matchAll(/\.\/(?<gate>gates\/[\w-]+\.ts)/gu)].map((found) => found.groups?.["gate"] ?? ""));
    expect([named.length > 0, named.filter((gate) => !existsSync(new URL(`../${gate}`, import.meta.url)))]).toStrictEqual([true, []]);
  });

  it("are exactly the checks and the release this law holds", () => {
    expect([meaningful(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")), meaningful(readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8"))]).toStrictEqual([{ lines: CI }, { lines: RELEASE }]);
  });
});
