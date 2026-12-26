/**
 * The gate of the test files: vitest runs `test/**\/*.test.ts` and nothing else, so a test named or placed otherwise
 * would never run. Every test is there, and every other TypeScript file under `test/` is a helper some test reaches
 * through its imports (`specifiers`), or a program a shell suite of the package runs by its path (`node test/<name>.ts`),
 * and every helper either reaches; nothing is a list to keep.
 */

import { dirname, join, normalize } from "node:path";
import { specifiers } from "./imports.ts";

/** A test file's name, as any runner would take it. */
const TEST_NAME = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;

/**
 * The problems of the package's files `files` (paths from its root, with their text), one line each: a test outside
 * `test/` or named otherwise than `.test.ts`, and a TypeScript file under `test/` that no test reaches, nor a shell
 * suite (a `.sh` file of `files`) runs as `node <path>`.
 */
export function strayTests(files: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  const tests = [...files.keys()].filter((path) => path.startsWith("test/") && path.endsWith(".test.ts"));
  for (const path of files.keys()) {
    if (TEST_NAME.test(path) && !tests.includes(path)) {
      problems.push(`${path}: a test vitest never runs (it runs test/**/*.test.ts)`);
    }
  }
  const reached = new Set<string>();
  const walk = (path: string): void => {
    const text = files.get(path);
    if (text === undefined || reached.has(path)) {
      return;
    }
    reached.add(path);
    for (const specifier of specifiers(path, text).filter((one) => one.startsWith("."))) {
      walk(normalize(join(dirname(path), specifier)));
    }
  };
  for (const test of tests) {
    walk(test);
  }
  // A program a suite runs is reached as a test is, its own imports with it: `node`, then its path, bare or under the
  // suite's own folder (zsh's `${0:A:h}/`), quoted or not, ending the word.
  const suites = [...files].filter(([path]) => path.endsWith(".sh")).map(([, text]) => text);
  // Stryker disable next-line StringLiteral: without m, the \s beside each anchor matches the line break ^ or $ would meet; without u, no escape of the pattern reads otherwise, and a lone surrogate at the end fails in both; equivalent.
  const flags = "mu";
  for (const path of files.keys()) {
    const run = new RegExp(`(?:^|\\s)node\\s+"?(?:\\$\\{0:A:h\\}/)?${path.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}"?(?=\\s|$)`, flags);
    if (path.startsWith("test/") && suites.some((text) => run.test(text))) {
      walk(path);
    }
  }
  for (const path of files.keys()) {
    if (path.startsWith("test/") && path.endsWith(".ts") && !TEST_NAME.test(path) && !reached.has(path)) {
      problems.push(`${path}: neither a test nor a helper a test reaches`);
    }
  }
  return problems;
}
