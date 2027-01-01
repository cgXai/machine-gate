import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import config from "../vitest.config.ts";
import { disablesOf, listedIn, problemsOf, registerOf, scopeProblems, type Entry } from "../gates/disables.ts";

/** The package's root, the directory every path of the registers starts from. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The TypeScript sources of the package's code, tests and gates, as the registers name them. */
function sources(): readonly string[] {
  return ["src", "test", "gates"].flatMap((top) =>
    readdirSync(join(ROOT, top), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .map((file) => relative(ROOT, join(ROOT, top, file)))
      .sort(),
  );
}

/** The entries of the register `name` at the root, or the test fails on its refusal. */
function register(name: string): readonly Entry[] {
  const read = registerOf(name, readFileSync(join(ROOT, name), "utf8"));
  expect("error" in read ? read.error : "read").toBe("read");
  return "entries" in read ? read.entries : [];
}

describe("the mutation run's pool", () => {
  it("is the tests' own, forks, so that a test emulating a time zone or a directory sees it under the mutants too: the tree", () => {
    const stryker: unknown = JSON.parse(readFileSync(join(ROOT, "stryker.config.json"), "utf8"));
    const runner = typeof stryker === "object" && stryker !== null && "vitest" in stryker ? stryker.vitest : undefined;
    const pool = typeof runner === "object" && runner !== null && "pool" in runner ? runner.pool : "threads, the runner's default";
    // Vitest's own default pool is forks; Stryker's runner defaults to threads, where a stubbed TZ moves no clock.
    expect([pool, config.test?.pool ?? "forks"]).toStrictEqual(["forks", "forks"]);
  });
});

describe("the disable comments", () => {
  it("are each in one register, in the one form, and every entry answers one: the tree", () => {
    const found = sources().flatMap((file) => disablesOf(file, readFileSync(join(ROOT, file), "utf8")));
    // The control: the tree holds disable comments for the gate to see.
    expect(found.length).toBe(register("mutants-equivalent.txt").length + register("proof-bypasses.txt").filter((one) => one.mutators !== "*").length);
    expect(problemsOf(found, register("mutants-equivalent.txt"), register("proof-bypasses.txt"))).toStrictEqual([]);
  });

  it("leave out of the coverage and of the mutants the same files, each reviewed: the tree", () => {
    const mutate: unknown = JSON.parse(readFileSync(join(ROOT, "stryker.config.json"), "utf8"));
    const globs = typeof mutate === "object" && mutate !== null && "mutate" in mutate && Array.isArray(mutate.mutate) ? mutate.mutate.map(String) : [];
    const include = config.test?.coverage?.include ?? [];
    const exclude = config.test?.coverage?.exclude ?? [];
    // The control: something is included and excluded, so that the comparison compares.
    expect(include.length > 0 && exclude.length > 0 && globs.length > 0).toBe(true);
    expect(scopeProblems(include, exclude, globs, register("proof-bypasses.txt"))).toStrictEqual([]);
  });

  it("are listed when an entry names their file, mutators and reason, and a refused form never", () => {
    const entries: readonly Entry[] = [{ file: "a.ts", mutators: "Regex", reason: "why" }];
    expect([
      listedIn({ file: "a.ts", line: 1, mutators: "Regex", reason: "why" }, entries),
      listedIn({ file: "b.ts", line: 1, mutators: "Regex", reason: "why" }, entries),
      listedIn({ file: "a.ts", line: 1, mutators: "StringLiteral", reason: "why" }, entries),
      listedIn({ file: "a.ts", line: 1, mutators: "Regex", reason: "another" }, entries),
      listedIn({ file: "a.ts", line: 1, mutators: undefined, reason: "why" }, [...entries, { file: "a.ts", mutators: "*", reason: "why" }]),
      listedIn({ file: "a.ts", line: 1, mutators: "Regex", reason: "why" }, []),
    ]).toStrictEqual([true, false, false, false, false, false]);
  });

  it("are read in the one form, its mutators and reason, and a line apart", () => {
    expect(disablesOf("a.ts", "const a = 1;\n// Stryker disable next-line StringLiteral,ConditionalExpression: no test can tell them apart\nconst b = 'x';\n")).toStrictEqual([
      { file: "a.ts", line: 2, mutators: "StringLiteral,ConditionalExpression", reason: "no test can tell them apart" },
    ]);
  });

  it("refuse every broader form, each also rewrapped as a block comment, and in any case", () => {
    const forms = [
      "// Stryker disable all",
      "// Stryker restore all",
      "// Stryker disable StringLiteral: no next-line",
      "/* Stryker disable next-line StringLiteral: a block comment */",
      "/*\n * Stryker disable all\n */",
      "// stryker disable next-line StringLiteral: in lower case",
      "// Stryker disable next-line StringLiteral:",
      "/* v8 ignore next */",
      "// c8 ignore next",
      "/* istanbul ignore else */",
      "/*\n * v8 ignore start\n */",
    ];
    expect(forms.map((form) => disablesOf("b.ts", `let x = 0;\n${form}\nx += 1;\n`))).toStrictEqual(forms.map((form) => [{ file: "b.ts", line: 2, mutators: undefined, reason: form }]));
    expect(problemsOf(disablesOf("b.ts", "// Stryker disable all\n"), [], [])).toStrictEqual(['b.ts:1: a broader form than one line\'s named mutators: "// Stryker disable all"']);
  });

  it("are not seen inside a string, a template or a template's text after a substitution", () => {
    const text = 'const s = "// Stryker disable all";\nconst t = `${s} // Stryker disable all`;\nconst u = `/* v8 ignore next */`;\n// A comment about a Stryker run is no directive.\n';
    expect(disablesOf("c.ts", text)).toStrictEqual([]);
  });

  it("refuse a comment listed nowhere, an entry no comment answers, and one listed twice or in both registers", () => {
    const found = disablesOf("d.ts", "// Stryker disable next-line StringLiteral: one\nconst a = 'a';\n// Stryker disable next-line ArrowFunction: two\nconst f = () => a;\n");
    const one: Entry = { file: "d.ts", mutators: "StringLiteral", reason: "one" };
    const gone: Entry = { file: "e.ts", mutators: "BlockStatement", reason: "gone" };
    expect([problemsOf(found, [one], [gone]), problemsOf(found.slice(0, 1), [one], [one])]).toStrictEqual([
      ["d.ts:3: ArrowFunction is listed in no register", "e.ts: BlockStatement: listed, but no comment of the tree says it"],
      ["d.ts: StringLiteral: listed more often than the tree holds it"],
    ]);
    // A whole file's bypass is no comment's entry.
    expect(problemsOf([], [], [{ file: "f.ts", mutators: "*", reason: "an entry point" }])).toStrictEqual([]);
  });
});

describe("a register", () => {
  it("reads its entries, a whole file's included, and leaves out blank lines and comments", () => {
    expect(registerOf("r", "# head\n\nsrc/a.ts\tStringLiteral,ArrowFunction\twhy\nsrc/b.ts\t*\tan entry\n")).toStrictEqual({
      entries: [
        { file: "src/a.ts", mutators: "StringLiteral,ArrowFunction", reason: "why" },
        { file: "src/b.ts", mutators: "*", reason: "an entry" },
      ],
    });
  });

  it("refuses the first line of any other shape, by its number", () => {
    const shapes = ["src/a.ts\tStringLiteral", "src/a.ts\tStringLiteral\twhy\tmore", "\tStringLiteral\twhy", "src/a.ts\tStringLiteral\t", "src/a.ts\tstringLiteral\twhy", "src/a.ts\tString Literal\twhy", "src/a.ts\t*,StringLiteral\twhy", "src/a.ts\t\twhy"];
    expect(shapes.map((shape) => registerOf("r", `# head\n${shape}\nsrc/ok.ts\tStringLiteral\twhy\n`))).toStrictEqual(shapes.map(() => ({ error: "r, line 2: not <file> TAB <mutators> TAB <reason>" })));
  });
  it("leaves out a line of spaces as a blank line", () => {
    expect(registerOf("r", "   \nsrc/a.ts\tStringLiteral\twhy\n")).toStrictEqual({ entries: [{ file: "src/a.ts", mutators: "StringLiteral", reason: "why" }] });
  });
});

describe("the scope of the proofs", () => {
  it("refuses a file left out of one tool and not the other, one no bypass reviews, and a review nothing excludes", () => {
    const reviewed: Entry[] = [{ file: "src/a.ts", mutators: "*", reason: "an entry" }, { file: "src/gone.ts", mutators: "*", reason: "gone" }, { file: "src/c.ts", mutators: "StringLiteral", reason: "a comment's" }];
    expect(scopeProblems(["src/**/*.ts"], ["src/a.ts", "src/b.ts"], ["src/**/*.ts", "!src/a.ts", "!src/d.ts"], reviewed)).toStrictEqual([
      "src/b.ts: excluded from the coverage but mutated",
      "src/d.ts: excluded from the mutants but measured",
      "src/b.ts: excluded with no reviewed bypass",
      "src/gone.ts: reviewed as excluded, but nothing excludes it",
    ]);
  });

  it("refuses a source the coverage measures and Stryker does not mutate, and one Stryker mutates and the coverage does not measure", () => {
    // Each way a positive glob can differ: narrowed in Stryker, widened in Stryker, and a glob only one of them holds.
    const ways: readonly (readonly [readonly string[], readonly string[], readonly string[]])[] = [
      [["src/**/*.ts", "gates/**/*.ts"], ["src/lock/**/*.ts", "gates/**/*.ts"], ["src/**/*.ts: measured but not mutated", "src/lock/**/*.ts: mutated but not measured"]],
      [["src/**/*.ts"], ["src/**/*.ts", "gates/**/*.ts"], ["gates/**/*.ts: mutated but not measured"]],
      [["src/**/*.ts", "gates/**/*.ts"], ["src/**/*.ts"], ["gates/**/*.ts: measured but not mutated"]],
    ];
    expect(ways.map(([include, mutate]) => scopeProblems(include, [], mutate, []))).toStrictEqual(ways.map(([, , problems]) => problems));
  });
});

describe("the disable comments, at their edges", () => {
  it("refuse the accepted form standing after other text in its comment", () => {
    const comment = "// note // Stryker disable next-line StringLiteral: why";
    expect(disablesOf("g.ts", `${comment}\nconst a = 'a';\n`)).toStrictEqual([{ file: "g.ts", line: 1, mutators: undefined, reason: comment }]);
  });

  it("see a directive whose words several spaces part, Stryker's and a coverage tool's", () => {
    const forms = ["// Stryker  disable all", "/* v8  ignore next */"];
    expect(forms.map((form) => disablesOf("h.ts", `${form}\nconst a = 1;\n`))).toStrictEqual(forms.map((form) => [{ file: "h.ts", line: 1, mutators: undefined, reason: form }]));
  });

  it("are listed in the order they stand, the last statement's trailing comment last", () => {
    const text = "const a = 'a'; // Stryker disable next-line StringLiteral: one\nconst b = 'b'; // Stryker disable next-line StringLiteral: two\n";
    expect(disablesOf("i.ts", text)).toStrictEqual([
      { file: "i.ts", line: 1, mutators: "StringLiteral", reason: "one" },
      { file: "i.ts", line: 2, mutators: "StringLiteral", reason: "two" },
    ]);
  });

  it("quote a refused comment by its first 80 characters only", () => {
    const comment = `// Stryker disable all ${"x".repeat(100)}`;
    expect(problemsOf(disablesOf("b.ts", `${comment}\n`), [], [])).toStrictEqual([`b.ts:1: a broader form than one line's named mutators: "// Stryker disable all ${"x".repeat(57)}"`]);
  });
});
