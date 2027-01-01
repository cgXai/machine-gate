/**
 * What the shipped comments name: every module a comment of the run's closure names is a module of that closure, and
 * every option it names is one the usage prints, for the run as it ships, with no hooks.
 */

import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { exportsOf, identifiersOf, namedIn, specifiersOf, unnamedProblems, unreadExports } from "../gates/names.ts";
import { machine, runs } from "./machine.ts";
import { closure } from "./closure.ts";

/** The run's module. */
const RUN = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "lock", "run.ts");

/** The package's shipped sources. */
const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

/**
 * The exports a test alone reads, each on purpose: the sources of the README's generated sections, which a test holds
 * equal to the README, so that the README is written from the code. Exactly these, by file under `src/` and name.
 */
const README_SOURCES = ["lock/disturbers.ts: refusalsList", "lock/exits.ts: exitsSection", "lock/rules.ts: rulesTable", "lock/settings.ts: schemaTable", "lock/settings.ts: variablesTable"];


describe("the comments the run ships", () => {
  it("name only modules it holds and options its usage prints: the tree", async () => {
    const fake = machine();
    expect(await runs(fake, ["--help"])).toBe(0);
    const texts = closure(RUN);
    // The controls: the closure holds the run's modules, and the usage prints its options.
    expect([texts.size > 10, fake.out.join("").includes("--reserve")]).toStrictEqual([true, true]);
    expect(unnamedProblems(texts, [...texts.keys()].map((file) => basename(file)), fake.out.join(""))).toStrictEqual([]);
  });
});

describe("the names a comment gives", () => {
  it("are read in line and block comments, never in code or strings, each once", () => {
    const text = [
      "// see `places.ts` and state.ts, then --keep and --mode-set",
      "/* rules.ts\n * --first */",
      'const a = "gone.ts --gone";',
      "const b = 1; // run.ts",
      "// places.ts again, --keep again",
    ].join("\n");
    expect(namedIn("a.ts", text)).toStrictEqual({ modules: ["places.ts", "state.ts", "rules.ts", "run.ts"], options: ["--keep", "--mode-set", "--first"] });
  });

  it("leave out a path, an extension of a longer name, a word with dashes inside and a single dash", () => {
    const text = "// src/lock/run.ts ../escaped.ts run.tsx a.ts.map x--keep -k --keep- --- --A";
    expect(namedIn("b.ts", text)).toStrictEqual({ modules: [], options: [] });
  });

  it("refuse a module the tree does not hold and an option the usage does not print, by file", () => {
    const texts = new Map([["src/a.ts", "// see sweep.ts and run.ts, --keep and --gpu"], ["src/b.ts", "// --first"]]);
    expect(unnamedProblems(texts, ["run.ts"], "usage: x [--gpu]")).toStrictEqual([
      "src/a.ts: names the module sweep.ts, which the tree does not hold",
      "src/a.ts: names the option --keep, which the usage does not print",
      "src/b.ts: names the option --first, which the usage does not print",
    ]);
  });

  it("read every form of import that names a module", () => {
    const text = 'import a from "./a.ts";\nimport type { B } from "./b.ts";\nexport { c } from "./c.ts";\nexport * from "./d.ts";\nconst e = await import("./e.ts");\nconst f = await import(name);\n';
    expect(specifiersOf("c.ts", text)).toStrictEqual(["./a.ts", "./b.ts", "./c.ts", "./d.ts", "./e.ts"]);
  });
});

describe("the exports the run ships", () => {
  it("are each used by a shipped source or their own module, but the README's sources: none is machinery only a test reaches: the tree", () => {
    const texts = closure(RUN);
    // The entry's logic, which the process's thin entry (`bin.ts`) calls with the real process.
    const entry = join(dirname(RUN), "..", "cli", "main.ts");
    // The control: the walk reads the exports, and the entry names the run.
    expect([[...texts].some(([file, text]) => file.endsWith("run.ts") && exportsOf(file, text).includes("run")), identifiersOf(entry, readFileSync(entry, "utf8")).includes("run")]).toStrictEqual([true, true]);
    // Every other shipped source reads them too (the entries, and any module only an embedder's hooks reach): an export one of them uses is no test's alone.
    const others = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .map((file) => join(SRC, file))
      .filter((file) => !texts.has(file));
    const readers = new Map([entry, ...others].map((file) => [file, readFileSync(file, "utf8")]));
    expect(unreadExports(texts, readers).map((line) => relative(SRC, line)).sort()).toStrictEqual([...README_SOURCES].sort());
  });
});

describe("an export", () => {
  it("is read in each form that declares one, never a re-export or a local", () => {
    const text = "export function f() {}\nexport class C {}\nexport const a = 1, b = 2;\nexport interface I {}\nexport type T = number;\nconst local = 3;\nexport { local };\nexport default 4;\n";
    expect(exportsOf("e.ts", text)).toStrictEqual(["f", "C", "a", "b", "I", "T"]);
  });

  it("reads no name from a default export's unnamed function or class", () => {
    expect([exportsOf("f.ts", "export default function () {}\n"), exportsOf("c.ts", "export default class {}\n")]).toStrictEqual([[], []]);
  });

  it("reads each name a destructuring declares, however nested, holes skipped", () => {
    const text = "const o = { a: 1, b: [2, 3, 4] };\nexport const { a, b: [c, , d] } = o;\n";
    expect(exportsOf("e.ts", text)).toStrictEqual(["a", "c", "d"]);
  });

  it("is never read from a statement whose modifiers hold no export", () => {
    expect(exportsOf("g.ts", "async function f() {}\ndeclare const d: number;\nabstract class A {}\n")).toStrictEqual([]);
  });

  it("is unread when no other file names it and its own names it only where it declares it", () => {
    const texts = new Map([
      ["a.ts", "export const used = 1;\nexport const inner = 2;\nexport const dead = 3;\nconst x = inner + 1;\n// dead in a comment\n"],
      ["b.ts", 'import { used } from "./a.ts";\nconst s = "dead";\n'],
    ]);
    expect([unreadExports(texts, new Map()), unreadExports(texts, new Map([["c.ts", "dead();"]]))]).toStrictEqual([["a.ts: dead"], []]);
    expect(identifiersOf("a.ts", "const a = a + b; // c\n")).toStrictEqual(["a", "a", "b"]);
  });
});
