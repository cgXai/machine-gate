import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import config from "../vitest.config.ts";
import { configProblems } from "../gates/configs.ts";

/** Stryker's configuration as the law holds it, whole. */
const STRYKER = {
  $schema: "./node_modules/@stryker-mutator/core/schema/stryker-schema.json",
  testRunner: "vitest",
  checkers: ["typescript"],
  tsconfigFile: "tsconfig.json",
  concurrency: 2,
  vitest: { configFile: "vitest.config.ts", pool: "forks" },
  mutate: ["src/**/*.ts", "gates/**/*.ts", "!src/cli/bin.ts", "!src/cli/keeper.ts"],
  reporters: ["clear-text", "json"],
  // `break` is also tied to the version by the mutation tests' bar (release.test.ts): a change of the bar edits both.
  thresholds: { high: 100, low: 100, break: 0 },
  coverageAnalysis: "perTest",
  tempDirName: ".stryker-tmp",
  plugins: ["@stryker-mutator/vitest-runner", "@stryker-mutator/typescript-checker"],
} as const;

/** Vitest's configuration as the law holds it, whole. */
const VITEST = {
  test: {
    allowOnly: false,
    include: ["test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "gates/**/*.ts"],
      exclude: ["src/cli/bin.ts", "src/cli/keeper.ts"],
      reporter: ["text", "json-summary"],
      thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
    },
  },
} as const;

/** The package's scripts as the law holds them, whole, so that `check` keeps running the tests and their coverage. */
const SCRIPTS = {
  build: "tsc -p tsconfig.build.json",
  typecheck: "tsc --noEmit",
  lint: "eslint . --max-warnings 0",
  test: "vitest run --coverage",
  mutants: "stryker run stryker.config.json",
  check: "pnpm typecheck && pnpm lint && pnpm test",
  prepack: "pnpm build",
} as const;

/** The JSON file `name` at the package's root, parsed. */
function json(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));
}

/** A copy of `value` whose key at `path` holds `replacement`, or is left out for `undefined`. */
function changed(value: unknown, path: readonly string[], replacement: unknown): unknown {
  const [key, ...rest] = path;
  if (key === undefined) {
    return replacement;
  }
  const entries = Object.entries(typeof value === "object" && value !== null ? value : {});
  const next = changed(entries.find(([one]) => one === key)?.[1], rest, replacement);
  return Object.fromEntries([...entries.filter(([one]) => one !== key), ...(next === undefined ? [] : [[key, next] as const])]);
}

describe("the proof tools' configurations", () => {
  it("are each the one the law holds, whole: the tree", () => {
    const manifest = json("package.json");
    const scripts = typeof manifest === "object" && manifest !== null && "scripts" in manifest ? manifest.scripts : undefined;
    expect([
      ...configProblems("stryker.config.json", json("stryker.config.json"), STRYKER),
      ...configProblems("vitest.config.ts", config, VITEST),
      ...configProblems("package.json scripts", scripts, SCRIPTS),
    ]).toStrictEqual([]);
  });

  it("refuse each way a source could leave the mutants, the coverage or the tests, one line naming its key", () => {
    // Each way: the configuration, the key's path, the value it is changed to (`undefined`: removed), and the line.
    const ways: readonly (readonly [string, unknown, readonly string[], unknown, string])[] = [
      ["stryker.config.json", STRYKER, ["mutate"], ["src/lock/**/*.ts", "gates/**/*.ts", "!src/cli/bin.ts", "!src/cli/keeper.ts"], 'stryker.config.json: mutate: ["src/lock/**/*.ts","gates/**/*.ts","!src/cli/bin.ts","!src/cli/keeper.ts"], where the law holds ["src/**/*.ts","gates/**/*.ts","!src/cli/bin.ts","!src/cli/keeper.ts"]'],
      ["stryker.config.json", STRYKER, ["mutate"], [...STRYKER.mutate, "!src/lock/rules.ts"], 'stryker.config.json: mutate: ["src/**/*.ts","gates/**/*.ts","!src/cli/bin.ts","!src/cli/keeper.ts","!src/lock/rules.ts"], where the law holds ["src/**/*.ts","gates/**/*.ts","!src/cli/bin.ts","!src/cli/keeper.ts"]'],
      ["stryker.config.json", STRYKER, ["ignoreStatic"], true, "stryker.config.json: ignoreStatic: true, where the law holds absent"],
      ["stryker.config.json", STRYKER, ["mutator", "excludedMutations"], ["StringLiteral"], 'stryker.config.json: mutator: {"excludedMutations":["StringLiteral"]}, where the law holds absent'],
      ["stryker.config.json", STRYKER, ["ignorers"], ["console"], 'stryker.config.json: ignorers: ["console"], where the law holds absent'],
      ["stryker.config.json", STRYKER, ["disableTypeChecks"], "src/**/*.ts", 'stryker.config.json: disableTypeChecks: "src/**/*.ts", where the law holds absent'],
      ["stryker.config.json", STRYKER, ["timeoutFactor"], 3, "stryker.config.json: timeoutFactor: 3, where the law holds absent"],
      ["stryker.config.json", STRYKER, ["timeoutMS"], 100, "stryker.config.json: timeoutMS: 100, where the law holds absent"],
      ["stryker.config.json", STRYKER, ["thresholds", "high"], 80, "stryker.config.json: thresholds.high: 80, where the law holds 100"],
      ["stryker.config.json", STRYKER, ["coverageAnalysis"], "off", 'stryker.config.json: coverageAnalysis: "off", where the law holds "perTest"'],
      ["stryker.config.json", STRYKER, ["checkers"], undefined, 'stryker.config.json: checkers: absent, where the law holds ["typescript"]'],
      ["stryker.config.json", STRYKER, ["vitest", "configFile"], "vitest.fast.config.ts", 'stryker.config.json: vitest.configFile: "vitest.fast.config.ts", where the law holds "vitest.config.ts"'],
      ["stryker.config.json", STRYKER, ["vitest", "pool"], "threads", 'stryker.config.json: vitest.pool: "threads", where the law holds "forks"'],
      ["vitest.config.ts", VITEST, ["test", "coverage", "include"], ["src/**/*.ts"], 'vitest.config.ts: test.coverage.include: ["src/**/*.ts"], where the law holds ["src/**/*.ts","gates/**/*.ts"]'],
      ["vitest.config.ts", VITEST, ["test", "coverage", "exclude"], [...VITEST.test.coverage.exclude, "src/lock/rules.ts"], 'vitest.config.ts: test.coverage.exclude: ["src/cli/bin.ts","src/cli/keeper.ts","src/lock/rules.ts"], where the law holds ["src/cli/bin.ts","src/cli/keeper.ts"]'],
      ["vitest.config.ts", VITEST, ["test", "coverage", "thresholds", "branches"], 99, "vitest.config.ts: test.coverage.thresholds.branches: 99, where the law holds 100"],
      ["vitest.config.ts", VITEST, ["test", "coverage", "thresholds"], undefined, 'vitest.config.ts: test.coverage.thresholds: absent, where the law holds {"lines":100,"branches":100,"functions":100,"statements":100}'],
      ["vitest.config.ts", VITEST, ["test", "include"], ["test/lock/**/*.test.ts"], 'vitest.config.ts: test.include: ["test/lock/**/*.test.ts"], where the law holds ["test/**/*.test.ts"]'],
      ["vitest.config.ts", VITEST, ["test", "exclude"], ["test/run.test.ts"], 'vitest.config.ts: test.exclude: ["test/run.test.ts"], where the law holds absent'],
      ["vitest.config.ts", VITEST, ["test", "allowOnly"], true, "vitest.config.ts: test.allowOnly: true, where the law holds false"],
      ["vitest.config.ts", VITEST, ["test", "passWithNoTests"], true, "vitest.config.ts: test.passWithNoTests: true, where the law holds absent"],
      ["package.json scripts", SCRIPTS, ["test"], "vitest run", 'package.json scripts: test: "vitest run", where the law holds "vitest run --coverage"'],
      ["package.json scripts", SCRIPTS, ["mutants"], "stryker run", 'package.json scripts: mutants: "stryker run", where the law holds "stryker run stryker.config.json"'],
      ["package.json scripts", SCRIPTS, ["mutants"], "stryker run stryker.config.json --mutate src/lock/rules.ts", 'package.json scripts: mutants: "stryker run stryker.config.json --mutate src/lock/rules.ts", where the law holds "stryker run stryker.config.json"'],
      ["package.json scripts", SCRIPTS, ["check"], "pnpm typecheck && pnpm lint", 'package.json scripts: check: "pnpm typecheck && pnpm lint", where the law holds "pnpm typecheck && pnpm lint && pnpm test"'],
    ];
    expect(ways.map(([name, held, path, value]) => configProblems(name, changed(held, path, value), held))).toStrictEqual(ways.map(([, , , , line]) => [line]));
  });

  it("are compared key by key in sorted order, and as a whole where either is not an object", () => {
    const two = changed(changed(STRYKER, ["ignoreStatic"], true), ["disableTypeChecks"], false);
    expect([
      configProblems("stryker.config.json", two, STRYKER),
      configProblems("a.json", null, { a: 1 }),
      configProblems("a.json", [1], { a: 1 }),
      configProblems("a.json", { a: 1 }, [1]),
      configProblems("a.json", { a: [1, 2] }, { a: [1, 2] }),
    ]).toStrictEqual([
      ["stryker.config.json: disableTypeChecks: false, where the law holds absent", "stryker.config.json: ignoreStatic: true, where the law holds absent"],
      ['a.json: the whole configuration: null, where the law holds {"a":1}'],
      ['a.json: the whole configuration: [1], where the law holds {"a":1}'],
      ['a.json: the whole configuration: {"a":1}, where the law holds [1]'],
      [],
    ]);
  });
});
