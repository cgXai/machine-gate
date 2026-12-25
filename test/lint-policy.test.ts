/**
 * The lint policy proven to refuse: each ban of `eslint.config.js` refuses its fixture under the file it applies to,
 * with its rule and its message whole, and a clean neighbour passes, so that a ban weakened, dropped or reworded fails
 * here. Only the restriction rules run on the fixtures (`ruleFilter`), which need no type information. The messages
 * are written out here, never read from the policy: ESLint's own words around them are its documented formats.
 */

import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** The package's root, whose policy the fixtures are linted under. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The rules the fixtures prove: the restrictions, which read syntax alone. */
const RESTRICTIONS = ["no-restricted-syntax", "no-restricted-globals", "no-restricted-imports", "no-restricted-properties"];

/** The policy's reason for a clock read refused. */
const CLOCK = "Read no clock: the entries (src/cli/bin.ts, and src/cli/keeper.ts for a reservation's end) give the lock its clock, so that every test controls time.";

/** The policy's reason for a sleep refused. */
const SLEEP = "A test waits for an event, never for a time.";

/** The policy's reason for a test focused, skipped or inverted. */
const FOCUS = "Never focus, skip or invert a test: run it, fix it, or discuss it.";

/** Each refusal of `code` as the file `path` of the package, `<rule>: <message>`, in order. */
async function refusing(code: string, path: string): Promise<string[]> {
  const lint = new ESLint({
    cwd: ROOT,
    overrideConfig: { languageOptions: { parserOptions: { projectService: false } } },
    ruleFilter: ({ ruleId }) => RESTRICTIONS.includes(ruleId),
  });
  const [result] = await lint.lintText(code, { filePath: `${ROOT}${path}` });
  return (result?.messages ?? []).map((message) => `${message.ruleId ?? "fatal"}: ${message.message}`);
}

/** Lints each `[code, path]` of `fixtures`: what each gives, beside its code. */
async function each(fixtures: readonly (readonly [string, string])[]): Promise<(readonly [string, readonly string[]])[]> {
  return Promise.all(fixtures.map(async ([code, path]) => [code, await refusing(code, path)] as const));
}

describe("the lint policy", () => {
  it("refuses a test focused, skipped or inverted, in every form, with its message, and lets a test run", async () => {
    const forms = ["it.only", "it.skip", "it.todo", "it.fails", "describe.skip", "test.only", "test.skipIf(true)", "it.runIf(false)", "describe.concurrent.only"];
    expect(await each([...forms.map((form) => [`${form}("x", () => undefined);\n`, "test/fixture.test.ts"] as const), ['it("x", () => undefined);\n', "test/fixture.test.ts"]])).toStrictEqual([
      ...forms.map((form) => [`${form}("x", () => undefined);\n`, [`no-restricted-syntax: ${FOCUS}`]]),
      ['it("x", () => undefined);\n', []],
    ]);
  });

  it("refuses each sleep in a test, global, through the global object or imported, with its message, and lets the timers be named outside tests", async () => {
    expect(
      await each([
        ["setTimeout(() => undefined, 5);\n", "test/fixture.test.ts"],
        ["globalThis.setTimeout(() => undefined, 5);\n", "test/fixture.test.ts"],
        ["setInterval(() => undefined, 5);\n", "test/fixture.test.ts"],
        ["globalThis.setInterval(() => undefined, 5);\n", "test/fixture.test.ts"],
        ['import { setTimeout as later } from "node:timers/promises";\nvoid later;\n', "test/fixture.test.ts"],
        ['import timers from "node:timers";\nvoid timers;\n', "test/fixture.test.ts"],
        ['import { setTimeout as later } from "timers/promises";\nvoid later;\n', "test/fixture.test.ts"],
        ['import timers from "timers";\nvoid timers;\n', "test/fixture.test.ts"],
        ['import { setTimeout as later } from "node:timers/promises";\nvoid later;\n', "src/fixture.ts"],
        ["setTimeout(() => undefined, 5);\n", "src/fixture.ts"],
      ]),
    ).toStrictEqual([
      ["setTimeout(() => undefined, 5);\n", [`no-restricted-globals: Unexpected use of 'setTimeout'. ${SLEEP}`]],
      ["globalThis.setTimeout(() => undefined, 5);\n", [`no-restricted-globals: Unexpected use of 'setTimeout'. ${SLEEP}`]],
      ["setInterval(() => undefined, 5);\n", [`no-restricted-globals: Unexpected use of 'setInterval'. ${SLEEP}`]],
      ["globalThis.setInterval(() => undefined, 5);\n", [`no-restricted-globals: Unexpected use of 'setInterval'. ${SLEEP}`]],
      ['import { setTimeout as later } from "node:timers/promises";\nvoid later;\n', [`no-restricted-imports: 'node:timers/promises' import is restricted from being used. ${SLEEP}`]],
      ['import timers from "node:timers";\nvoid timers;\n', [`no-restricted-imports: 'node:timers' import is restricted from being used. ${SLEEP}`]],
      ['import { setTimeout as later } from "timers/promises";\nvoid later;\n', [`no-restricted-imports: 'timers/promises' import is restricted from being used. ${SLEEP}`]],
      ['import timers from "timers";\nvoid timers;\n', [`no-restricted-imports: 'timers' import is restricted from being used. ${SLEEP}`]],
      ['import { setTimeout as later } from "node:timers/promises";\nvoid later;\n', []],
      ["setTimeout(() => undefined, 5);\n", []],
    ]);
  });

  it("refuses the sleeps that block or abort by time everywhere, the entries included, with their message", async () => {
    const sleeps = ["AbortSignal.timeout(5);\n", "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);\n", "void Atomics.waitAsync(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);\n"];
    const names = ["AbortSignal.timeout", "Atomics.wait", "Atomics.waitAsync"];
    const fixtures = ["src/fixture.ts", "src/cli/bin.ts", "test/fixture.test.ts"].flatMap((path) => sleeps.map((code) => [code, path] as const));
    expect(await each(fixtures)).toStrictEqual(fixtures.map(([code], index) => [code, [`no-restricted-properties: '${names[index % 3] ?? ""}' is restricted from being used. ${SLEEP}`]]));
  });

  it("refuses each clock read outside the entries with its message, and lets the entries read it", async () => {
    const reads: readonly (readonly [string, string])[] = [
      ["const now = Date.now();\n", `no-restricted-properties: 'Date.now' is restricted from being used. ${CLOCK}`],
      ["const now = performance.now();\n", `no-restricted-properties: 'performance.now' is restricted from being used. ${CLOCK}`],
      ["const now = process.hrtime();\n", `no-restricted-properties: 'process.hrtime' is restricted from being used. ${CLOCK}`],
      ["const now = process.hrtime.bigint();\n", `no-restricted-properties: 'process.hrtime' is restricted from being used. ${CLOCK}`],
      ["const now = process.uptime();\n", `no-restricted-properties: 'process.uptime' is restricted from being used. ${CLOCK}`],
      ["const now = new Date();\n", `no-restricted-syntax: ${CLOCK}`],
      ["const now = Date();\n", `no-restricted-syntax: ${CLOCK}`],
      ["const now = globalThis.Date();\n", `no-restricted-syntax: ${CLOCK}`],
      ["const now = new globalThis.Date();\n", `no-restricted-syntax: ${CLOCK}`],
    ];
    const outside = await each(reads.map(([code]) => [code, "src/fixture.ts"] as const));
    const inTests = await each(reads.map(([code]) => [code, "test/fixture.test.ts"] as const));
    const entries = await each(["src/cli/bin.ts", "src/cli/keeper.ts"].flatMap((path) => reads.map(([code]) => [code, path] as const)));
    expect([outside, inTests, entries]).toStrictEqual([
      reads.map(([code, said]) => [code, [said]]),
      reads.map(([code, said]) => [code, [said]]),
      [...reads, ...reads].map(([code]) => [code, []]),
    ]);
  });

  it("refuses an enum and a global augmentation anywhere with their message, and lets a date be made from a time", async () => {
    expect(
      await each([
        ["enum E { A }\n", "src/fixture.ts"],
        ["enum E { A }\n", "src/cli/bin.ts"],
        ["declare global { interface Window { gate: string } }\nexport {};\n", "src/fixture.ts"],
        ["declare global { interface Window { gate: string } }\nexport {};\n", "test/fixture.test.ts"],
        ["const at = new Date(0);\n", "src/fixture.ts"],
      ]),
    ).toStrictEqual([
      ["enum E { A }\n", ["no-restricted-syntax: Use a union of string literals or an `as const` object."]],
      ["enum E { A }\n", ["no-restricted-syntax: Use a union of string literals or an `as const` object."]],
      ["declare global { interface Window { gate: string } }\nexport {};\n", ["no-restricted-syntax: No global augmentation."]],
      ["declare global { interface Window { gate: string } }\nexport {};\n", ["no-restricted-syntax: No global augmentation."]],
      ["const at = new Date(0);\n", []],
    ]);
  });
});
