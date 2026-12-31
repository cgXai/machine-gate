/**
 * The words the public text refuses (`../gates/public-words.ts`): no comment, string or template literal of a
 * TypeScript file, and no other file of the repository, holds one, so that neither the package nor the repository
 * tells of machinery or a history a reader cannot see. The refused words are built from parts here, so that this file
 * passes the gate it tests.
 */

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { piecesOf, treeFiles, wordProblems } from "../gates/public-words.ts";

/** The repository's root. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The first refused word, built from parts. */
const ONE = ["pri", "vate"].join("");

/** The second refused word, a phrase, built from parts. */
const TWO = ["the", "series"].join(" ");

/** The directories no commit holds: the ignored outputs and git's own. */
const UNTRACKED = /^(?:node_modules|coverage|reports|dist|\.stryker-tmp|\.git)(?:\/|$)/u;

describe("the refused words", () => {
  it("are read in each form a TypeScript file holds text in: a line comment, a block comment, a doc comment, a string and a template literal, each part of it", () => {
    const text = [
      `// a ${ONE} note`,
      `/* ${TWO} */`,
      `/** A ${ONE.toUpperCase()} tool. */`,
      `const a = "${TWO}";`,
      `const b = '${ONE}';`,
      `const c = \`${ONE}\`;`,
      `const d = \`x\${a}${ONE}\${b}y\${c}${TWO}\`;`,
    ].join("\n");
    expect(wordProblems(new Map([["src/a.ts", text]]))).toStrictEqual([
      `src/a.ts:1: holds "${ONE}"`,
      `src/a.ts:2: holds "${TWO}"`,
      `src/a.ts:3: holds "${ONE.toUpperCase()}"`,
      `src/a.ts:4: holds "${TWO}"`,
      `src/a.ts:5: holds "${ONE}"`,
      `src/a.ts:6: holds "${ONE}"`,
      `src/a.ts:7: holds "${ONE}"`,
      `src/a.ts:7: holds "${TWO}"`,
    ]);
  });

  it("are never read in a TypeScript file's code: a keyword or a name spelled the same is no finding", () => {
    const text = `class A {\n  ${ONE} x = 1;\n}\nconst ${ONE}Name = 2;\n`;
    expect(wordProblems(new Map([["src/b.ts", text]]))).toStrictEqual([]);
  });

  it("are read whole across the lines of a comment, a doc comment and a paragraph, each at the line its first word opens on", () => {
    const [first, second] = TWO.split(" ");
    const texts = new Map([
      ["src/c.ts", `const x = 1;\n// kept with ${String(first)}\n// ${String(second)}, then more\n/**\n * kept with ${String(first)}\n *   ${String(second)}\n */\n// ${String(second)} after a block\n// one ${String(first)}\n\n// ${String(second)} after a blank line\n`],
      ["README.md", `# Title\n\nA paragraph with ${String(first)}\n${String(second)} in it, and a ${ONE}\nword.\n`],
    ]);
    expect(wordProblems(texts)).toStrictEqual([`src/c.ts:2: holds "${TWO}"`, `src/c.ts:5: holds "${TWO}"`, `README.md:3: holds "${TWO}"`, `README.md:4: holds "${ONE}"`]);
  });

  it("are whole words only: a word holding one, or a phrase cut by another word, is no finding", () => {
    const [first, second] = TWO.split(" ");
    const texts = new Map([
      ["notes.txt", `un${ONE}d ${ONE}ly x${ONE} ${String(first)}${String(second)} ${String(first)} one ${String(second)}\n`],
      ["src/d.ts", `// ${String(first)} ${String(second)}s\n`],
    ]);
    expect(wordProblems(texts)).toStrictEqual([]);
  });

  it("are read in a file of another kind whole, its code and its quotes included", () => {
    expect(wordProblems(new Map([["machine-gate", `#!/bin/sh\nexec node x # ${ONE}\n`], ["package.json", `{\n  "description": "${ONE}"\n}\n`]]))).toStrictEqual([
      `machine-gate:2: holds "${ONE}"`,
      `package.json:2: holds "${ONE}"`,
    ]);
  });

  it("give the pieces of a TypeScript file in the order of their lines, and any other file as one piece", () => {
    expect([piecesOf("e.ts", 'const a = "x"; // y\n/* z */'), piecesOf("e.md", "one\ntwo")]).toStrictEqual([
      [
        { text: "// y", line: 1 },
        { text: "x", line: 1 },
        { text: "/* z */", line: 2 },
      ],
      [{ text: "one\ntwo", line: 1 }],
    ]);
  });
});

describe("the tree's walk", () => {
  it("never enters a skipped folder, keeps a file a link points at, and enters no folder a link points at", () => {
    const root = mkdtempSync(join(tmpdir(), "walk-"));
    try {
      mkdirSync(join(root, "skip/deep"), { recursive: true });
      mkdirSync(join(root, "keep/inner"), { recursive: true });
      writeFileSync(join(root, "skip/deep/a.ts"), "");
      writeFileSync(join(root, "keep/inner/b.ts"), "");
      writeFileSync(join(root, "c.md"), "");
      symlinkSync(join(root, "c.md"), join(root, "link.md"));
      symlinkSync(join(root, "keep"), join(root, "folder-link"));
      symlinkSync(join(root, "gone"), join(root, "dangling"));
      // An unreadable skipped folder: a walk that entered it would throw.
      chmodSync(join(root, "skip"), 0o000);
      expect(treeFiles(root, /^skip(?:\/|$)/u)).toStrictEqual(["c.md", "keep/inner/b.ts", "link.md"]);
    } finally {
      chmodSync(join(root, "skip"), 0o700);
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the repository's files", () => {
  it("hold none of the refused words: the tree", () => {
    const texts = new Map(treeFiles(ROOT, UNTRACKED).map((path) => [path, readFileSync(join(ROOT, path), "utf8")]));
    // The controls: the walk reads the package's sources, its tests, its gates and its Markdown.
    expect(["src/lock/run.ts", "test/public-words.test.ts", "gates/public-words.ts", "README.md", "CHANGELOG.md", ".github/workflows/ci.yml"].filter((path) => !texts.has(path))).toStrictEqual([]);
    expect(wordProblems(texts)).toStrictEqual([]);
  });
});
