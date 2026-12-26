/**
 * The register of the mutants left alive (`../gates/survivors.ts`): `mutants-survived.txt` lists exactly the mutants
 * the mutation run's report leaves alive, survived or reached by no test, each as many times as the run has it, so that
 * a known limit is held by a gate and never by prose: a survivor the register does not list, or one it lists that the
 * run killed, fails the job.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { processIo, registerEntries, registerProblems, reportSurvivors, survivorsCommand, type SurvivorsIo } from "../gates/survivors.ts";

/** The directories the tests made, removed after each. */
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A mutant of a report, as Stryker's JSON reporter writes it: its mutator, its status and where it starts. */
function mutant(mutatorName: string, status: string, line: number, column: number): unknown {
  return { id: "1", mutatorName, replacement: "x", status, location: { start: { line, column }, end: { line, column: column + 1 } } };
}

/** A report of two files: one survivor twice at one place, one reached by no test, and mutants of every other status. */
const REPORT = {
  schemaVersion: "1.0",
  thresholds: { high: 100, low: 100 },
  files: {
    "src/lock/run.ts": {
      language: "typescript",
      source: "",
      mutants: [
        mutant("Regex", "Survived", 30, 18),
        mutant("Regex", "Survived", 30, 18),
        mutant("BooleanLiteral", "Killed", 2, 1),
        mutant("StringLiteral", "Timeout", 3, 1),
        mutant("BlockStatement", "CompileError", 4, 1),
        mutant("BlockStatement", "RuntimeError", 5, 1),
        mutant("BlockStatement", "Ignored", 6, 1),
        mutant("BlockStatement", "Pending", 7, 1),
      ],
    },
    "gates/a.ts": { language: "typescript", source: "", mutants: [mutant("ObjectLiteral", "NoCoverage", 9, 112)] },
  },
};

/** The register that matches `REPORT`, its comment first. */
const MATCHING = "# The mutants left alive.\ngates/a.ts:9:112 NoCoverage ObjectLiteral\nsrc/lock/run.ts:30:18 Survived Regex\nsrc/lock/run.ts:30:18 Survived Regex\n";

describe("reportSurvivors", () => {
  it("reads every mutant left alive, survived or reached by no test, once per mutant, sorted by file, line and column", () => {
    expect(reportSurvivors(REPORT)).toStrictEqual({ entries: ["gates/a.ts:9:112 NoCoverage ObjectLiteral", "src/lock/run.ts:30:18 Survived Regex", "src/lock/run.ts:30:18 Survived Regex"] });
  });

  it("sorts lines and columns as numbers, and two mutants at one place by status, then mutator", () => {
    const files = {
      "b.ts": { mutants: [mutant("Regex", "Survived", 10, 2), mutant("Regex", "Survived", 9, 30), mutant("Regex", "Survived", 9, 4), mutant("BlockStatement", "Survived", 9, 4), mutant("ArrayDeclaration", "NoCoverage", 9, 4)] },
      "a.ts": { mutants: [mutant("Regex", "Survived", 100, 1)] },
    };
    expect(reportSurvivors({ files })).toStrictEqual({
      entries: ["a.ts:100:1 Survived Regex", "b.ts:9:4 NoCoverage ArrayDeclaration", "b.ts:9:4 Survived BlockStatement", "b.ts:9:4 Survived Regex", "b.ts:9:30 Survived Regex", "b.ts:10:2 Survived Regex"],
    });
  });

  it("reads a report whose files hold no mutant, or none left alive, as no entry", () => {
    expect([reportSurvivors({ files: {} }), reportSurvivors({ files: { "a.ts": { mutants: [] } } }), reportSurvivors({ files: { "a.ts": { mutants: [mutant("Regex", "Killed", 1, 1)] } } })]).toStrictEqual([{ entries: [] }, { entries: [] }, { entries: [] }]);
  });

  it("refuses what is not a report, naming the first part it cannot read", () => {
    const at = (mutants: readonly unknown[]): unknown => ({ files: { "a.ts": { mutants } } });
    expect(
      [
        null,
        [],
        "files",
        {},
        { files: null },
        { files: [] },
        { files: { "a.ts": null } },
        { files: { "a.ts": {} } },
        { files: { "a.ts": { mutants: {} } } },
        at([null]),
        at([{ status: "Survived", location: { start: { line: 1, column: 1 } } }]),
        at([{ mutatorName: "Regex", location: { start: { line: 1, column: 1 } } }]),
        at([{ mutatorName: "Regex", status: "Survived" }]),
        at([{ mutatorName: "Regex", status: "Survived", location: null }]),
        at([{ mutatorName: "Regex", status: "Survived", location: {} }]),
        at([{ mutatorName: "Regex", status: "Survived", location: { start: null } }]),
        at([mutant("Regex", "Survived", 0, 1)]),
        at([mutant("Regex", "Survived", 1, 0)]),
        at([mutant("Regex", "Survived", 1.5, 1)]),
        at([{ mutatorName: "Regex", status: "Survived", location: { start: { line: "1", column: 1 } } }]),
        at([mutant("Regex", "Killed", 1, 1), mutant("Regex", "Dead", 1, 1)]),
        at([mutant("regex", "Survived", 1, 1)]),
        at([mutant("xRegex", "Survived", 1, 1)]),
        at([mutant("Regex", "Survived", 1, 1)].concat([mutant("Reg ex", "NoCoverage", 2, 1)])),
        { files: { "a b.ts": { mutants: [] } } },
        { files: { "": { mutants: [] } } },
      ].map(reportSurvivors),
    ).toStrictEqual([
      { error: "the report is not an object with its files" },
      { error: "the report is not an object with its files" },
      { error: "the report is not an object with its files" },
      { error: "the report is not an object with its files" },
      { error: "the report is not an object with its files" },
      { error: "the report is not an object with its files" },
      { error: "the report's file a.ts holds no list of mutants" },
      { error: "the report's file a.ts holds no list of mutants" },
      { error: "the report's file a.ts holds no list of mutants" },
      { error: "the report's mutant 1 of a.ts has no mutator, status and start line and column" },
      { error: "the report's mutant 1 of a.ts has no mutator, status and start line and column" },
      { error: "the report's mutant 1 of a.ts has no mutator, status and start line and column" },
      { error: "the report's mutant 1 of a.ts has no mutator, status and start line and column" },
      { error: "the report's mutant 1 of a.ts has no mutator, status and start line and column" },
      { error: "the report's mutant 1 of a.ts has no mutator, status and start line and column" },
      { error: "the report's mutant 1 of a.ts has no mutator, status and start line and column" },
      { error: "the report's mutant 1 of a.ts has no mutator, status and start line and column" },
      { error: "the report's mutant 1 of a.ts has no mutator, status and start line and column" },
      { error: "the report's mutant 1 of a.ts has no mutator, status and start line and column" },
      { error: "the report's mutant 1 of a.ts has no mutator, status and start line and column" },
      { error: "the report's mutant 2 of a.ts has a status Stryker does not write: Dead" },
      { error: "the report's mutant 1 of a.ts names a mutator the register cannot hold: regex" },
      { error: "the report's mutant 1 of a.ts names a mutator the register cannot hold: xRegex" },
      { error: "the report's mutant 2 of a.ts names a mutator the register cannot hold: Reg ex" },
      { error: "the report names a file the register cannot hold: a b.ts" },
      { error: "the report names a file the register cannot hold: " },
    ]);
  });

  it("escapes and bounds the text of the report it quotes, so that a name can neither drive the terminal nor forge a line", () => {
    expect([reportSurvivors({ files: { "a\nb.ts": { mutants: [] } } }), reportSurvivors({ files: { "a\u0000b.ts": { mutants: [] } } }), reportSurvivors({ files: { "a.ts": { mutants: [mutant("Regex", `x${"y".repeat(300)}\u001b`, 1, 1)] } } })]).toStrictEqual([
      { error: "the report names a file the register cannot hold: a\\u000ab.ts" },
      { error: "the report names a file the register cannot hold: a\\u0000b.ts" },
      { error: `the report's mutant 1 of a.ts has a status Stryker does not write: x${"y".repeat(199)}…` },
    ]);
  });
});

describe("registerEntries", () => {
  it("reads each entry once per line, comments apart, in the order the register gives", () => {
    expect([registerEntries(MATCHING), registerEntries("# Nothing left alive.\n"), registerEntries("")]).toStrictEqual([
      { entries: ["gates/a.ts:9:112 NoCoverage ObjectLiteral", "src/lock/run.ts:30:18 Survived Regex", "src/lock/run.ts:30:18 Survived Regex"] },
      { entries: [] },
      { entries: [] },
    ]);
  });

  it("refuses a line that is neither a comment nor an entry, a blank one included, and a register cut in a line, naming the line", () => {
    expect(
      [
        "a.ts:1:1 Survived Regex",
        "a.ts:1:1 Survived Regex\n\n",
        "a.ts:1:1 Killed Regex\n",
        "a.ts:0:1 Survived Regex\n",
        "a.ts:1:01 Survived Regex\n",
        "a.ts:1 Survived Regex\n",
        "a.ts:1:1  Survived Regex\n",
        "a.ts:1:1 Survived Regex \n",
        " # a comment\n",
        "a b.ts:1:1 Survived Regex\n",
        "a.ts:1:1 Survived regex\n",
        "a\u0000.ts:1:1 Survived Regex\n",
        `# ok\n${"x".repeat(300)}\u001b\n`,
      ].map(registerEntries),
    ).toStrictEqual([
      { error: "the register does not end with a line break" },
      { error: "line 2 of the register is no entry <file>:<line>:<column> Survived|NoCoverage <mutator>: " },
      { error: "line 1 of the register is no entry <file>:<line>:<column> Survived|NoCoverage <mutator>: a.ts:1:1 Killed Regex" },
      { error: "line 1 of the register is no entry <file>:<line>:<column> Survived|NoCoverage <mutator>: a.ts:0:1 Survived Regex" },
      { error: "line 1 of the register is no entry <file>:<line>:<column> Survived|NoCoverage <mutator>: a.ts:1:01 Survived Regex" },
      { error: "line 1 of the register is no entry <file>:<line>:<column> Survived|NoCoverage <mutator>: a.ts:1 Survived Regex" },
      { error: "line 1 of the register is no entry <file>:<line>:<column> Survived|NoCoverage <mutator>: a.ts:1:1  Survived Regex" },
      { error: "line 1 of the register is no entry <file>:<line>:<column> Survived|NoCoverage <mutator>: a.ts:1:1 Survived Regex " },
      { error: "line 1 of the register is no entry <file>:<line>:<column> Survived|NoCoverage <mutator>:  # a comment" },
      { error: "line 1 of the register is no entry <file>:<line>:<column> Survived|NoCoverage <mutator>: a b.ts:1:1 Survived Regex" },
      { error: "line 1 of the register is no entry <file>:<line>:<column> Survived|NoCoverage <mutator>: a.ts:1:1 Survived regex" },
      { error: "line 1 of the register is no entry <file>:<line>:<column> Survived|NoCoverage <mutator>: a\\u0000.ts:1:1 Survived Regex" },
      { error: `line 2 of the register is no entry <file>:<line>:<column> Survived|NoCoverage <mutator>: ${"x".repeat(200)}…` },
    ]);
  });
});

describe("registerProblems", () => {
  it("finds none when the register lists exactly the mutants alive, each as many times, in any order", () => {
    expect(registerProblems(["b 2", "a 1", "b 2"], ["a 1", "b 2", "b 2"])).toStrictEqual([]);
  });

  it("names the mutants alive it lacks in order, however the run gives them", () => {
    expect(registerProblems([], ["c 3", "a 1", "b 2"])).toStrictEqual(["not listed: a 1", "not listed: b 2", "not listed: c 3"]);
  });

  it("names each mutant alive the register lacks, then each it lists that is not alive, as many times as each differs", () => {
    expect([registerProblems(["a 1", "b 2"], ["a 1", "b 2", "b 2", "c 3"]), registerProblems(["c 3", "a 1", "a 1", "b 2"], ["a 1"]), registerProblems([], [])]).toStrictEqual([
      ["not listed: b 2", "not listed: c 3"],
      ["listed but not alive: a 1", "listed but not alive: b 2", "listed but not alive: c 3"],
      [],
    ]);
  });
});

/** An io that keeps what the command writes, and reads the files of `files` by their names. */
function io(files: Readonly<Record<string, string>> = {}): SurvivorsIo & { readonly out: string[]; readonly err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    say: (line) => out.push(line),
    fail: (line) => err.push(line),
    read: (path) => {
      const text = files[path];
      if (text === undefined) {
        throw Object.assign(new Error(`ENOENT: no such file, open '${path}'`), { code: "ENOENT" });
      }
      return text;
    },
  };
}

/** The command the usage error names, as a user runs it. */
const HINTED = "node --input-type=module -e 'import { survivorsCommand, processIo } from \"./gates/survivors.ts\"; process.exitCode = survivorsCommand(process.argv.slice(1), processIo);' -- --help";

/** The gate's usage, line by line. */
const USAGE = [
  "usage: survivors <register> <report>",
  "Checks that the register (mutants-survived.txt) lists exactly the mutants the mutation run's JSON report leaves",
  "alive, survived or reached by no test, each as many times as the run has it. Exit 0 when it does, 1 when it does not",
  "or a file cannot be read, 2 for a usage error.",
];

describe("survivorsCommand", () => {
  it("passes a register that lists exactly the report's survivors, saying nothing, exit 0", () => {
    const seen = io({ r: MATCHING, j: JSON.stringify(REPORT) });
    expect([survivorsCommand(["r", "j"], seen), seen.out, seen.err]).toStrictEqual([0, [], []]);
  });

  it("fails on a register one entry short, and on one listing a mutant the run killed, each problem on stdout, exit 1", () => {
    const short = io({ r: MATCHING.replace("src/lock/run.ts:30:18 Survived Regex\n", ""), j: JSON.stringify(REPORT) });
    const more = io({ r: `${MATCHING}src/lock/run.ts:2:1 Survived BooleanLiteral\n`, j: JSON.stringify(REPORT) });
    expect([survivorsCommand(["r", "j"], short), short.out, short.err, survivorsCommand(["r", "j"], more), more.out, more.err]).toStrictEqual([
      1,
      ["not listed: src/lock/run.ts:30:18 Survived Regex"],
      ["error: survivors: 1 difference between the register and the mutants the run left alive"],
      1,
      ["listed but not alive: src/lock/run.ts:2:1 Survived BooleanLiteral"],
      ["error: survivors: 1 difference between the register and the mutants the run left alive"],
    ]);
    const both = io({ r: "a.ts:1:1 Survived Regex\n", j: JSON.stringify(REPORT) });
    expect([survivorsCommand(["r", "j"], both), both.err]).toStrictEqual([1, ["error: survivors: 4 differences between the register and the mutants the run left alive"]]);
  });

  it("says in one line, exit 1, a file it cannot read, a report that is no JSON or no report, and a register it cannot read", () => {
    const cases: readonly (readonly [Readonly<Record<string, string>>, string])[] = [
      [{ j: "{}" }, "error: survivors: cannot read r: ENOENT"],
      [{ r: MATCHING }, "error: survivors: cannot read j: ENOENT"],
      [{ r: MATCHING, j: "{" }, "error: survivors: j is no JSON"],
      [{ r: MATCHING, j: "{}" }, "error: survivors: j: the report is not an object with its files"],
      [{ r: "x\n", j: JSON.stringify(REPORT) }, "error: survivors: r: line 1 of the register is no entry <file>:<line>:<column> Survived|NoCoverage <mutator>: x"],
    ];
    expect(
      cases.map(([files]) => {
        const seen = io(files);
        return [survivorsCommand(["r", "j"], seen), seen.out, seen.err];
      }),
    ).toStrictEqual(cases.map(([, line]) => [1, [], [line]]));
  });

  it("names a failure with no code by its message, and a thrown value that is no error by its text", () => {
    const failing = (thrown: unknown): SurvivorsIo & { readonly err: string[] } => {
      const err: string[] = [];
      return { err, say: () => undefined, fail: (line) => err.push(line), read: () => { throw thrown; } };
    };
    const message = failing(new Error("it broke"));
    const text = failing("a string");
    expect([survivorsCommand(["r", "j"], message), message.err, survivorsCommand(["r", "j"], text), text.err]).toStrictEqual([1, ["error: survivors: cannot read r: it broke"], 1, ["error: survivors: cannot read r: a string"]]);
  });

  it("refuses any other arguments as a usage error naming the command that prints the usage, exit 2, nothing read", () => {
    const seen = io();
    expect([survivorsCommand([], seen), survivorsCommand(["a"], seen), survivorsCommand(["a", "b", "c"], seen), survivorsCommand(["--help", "a"], seen), survivorsCommand(["a", "-b"], seen), seen.out]).toStrictEqual([2, 2, 2, 2, 2, []]);
    expect(seen.err).toStrictEqual(Array.from({ length: 5 }, () => `error: survivors: expected the register and the mutation report (see: ${HINTED})`));
  });

  it("prints its usage for --help on stdout alone, exit 0", () => {
    const seen = io();
    expect([survivorsCommand(["--help"], seen), seen.out, seen.err]).toStrictEqual([0, USAGE, []]);
  });

  it("prints that usage when its hint is run as written, from the package's root", () => {
    const run = spawnSync("sh", ["-c", HINTED], { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8" });
    expect([run.status, run.stdout, run.stderr]).toStrictEqual([0, `${USAGE.join("\n")}\n`, ""]);
  });
});

describe("processIo", () => {
  it("writes a problem on stdout and a summary on stderr, each one line, and reads a real file as UTF-8", () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      processIo.say("not listed: a.ts:1:1 Survived Regex");
      processIo.fail("error: survivors: 1 difference between the register and the mutants the run left alive");
      expect([out.mock.calls, err.mock.calls]).toStrictEqual([[["not listed: a.ts:1:1 Survived Regex\n"]], [["error: survivors: 1 difference between the register and the mutants the run left alive\n"]]]);
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "survivors-")));
    made.push(dir);
    writeFileSync(join(dir, "r.txt"), "é\n");
    expect(processIo.read(join(dir, "r.txt"))).toBe("é\n");
  });
});

describe("the register", () => {
  it("is one the gate reads, so that the job compares it with the run and never fails on its form", () => {
    expect("entries" in registerEntries(readFileSync(new URL("../mutants-survived.txt", import.meta.url), "utf8"))).toBe(true);
  });

  it("is counted in the contributing guide as it is: the mutants that survived, and those no test reaches", () => {
    const read = registerEntries(readFileSync(new URL("../mutants-survived.txt", import.meta.url), "utf8"));
    const entries = "entries" in read ? read.entries : [];
    const count = (status: string): number => entries.filter((entry) => entry.split(" ")[1] === status).length;
    const guide = readFileSync(new URL("../CONTRIBUTING.md", import.meta.url), "utf8").replace(/\n */gu, " ");
    expect([entries.length > 0, guide.includes(`left ${String(count("Survived"))} mutants alive and ${String(count("NoCoverage"))} no test reaches, each listed in \`mutants-survived.txt\``)]).toStrictEqual([true, true]);
  });
});
