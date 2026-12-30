/**
 * The gate of the packed package's files: the unpacked tarball holds exactly the launcher, the manifest, the README,
 * the changelog, the licences and one built `dist/<x>.js` per source `src/<x>.ts` (`expectedFiles`), nothing missing
 * and nothing more, so that a source, a test, a map or a private file that would ship is refused before the package
 * is published; and every link of a shipped Markdown file resolves, a relative one to a shipped file and one into the
 * repository's files at the version's tag (`linkProblems`, held by the package's tests). The workflows run it on the
 * tarball they pack (`packCommand`, through `processIo`); its exit codes follow the tools' contract: 0 when the files
 * are exactly those, 1 when they are not or a directory cannot be read, 2 for a usage error.
 */

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { escaped } from "../src/escaped.ts";

/** The files every package ships, whatever its sources: the launcher, the manifest, the README, the changelog, the licences. */
const FIXED: readonly string[] = ["CHANGELOG.md", "LICENSE-APACHE", "LICENSE-MIT", "README.md", "machine-gate", "package.json"];

/** A source the build turns into a shipped file: TypeScript, a declaration apart, which the build emits nothing for. */
const BUILT = /^(?<stem>.+)(?<!\.d)\.ts$/u;

/** The files the package ships for the sources `sources` (paths under `src/`), sorted: `FIXED`, then `dist/<x>.js` per `<x>.ts`. */
export function expectedFiles(sources: readonly string[]): readonly string[] {
  const built = sources.flatMap((source) => {
    const stem = BUILT.exec(source)?.groups?.["stem"];
    return stem === undefined ? [] : [`dist/${stem}.js`];
  });
  return [...FIXED, ...built].sort();
}

/** Each file of `shipped` missing from what `sources` require, then each more, each one line, sorted within its kind. */
export function packProblems(shipped: readonly string[], sources: readonly string[]): readonly string[] {
  const expected = expectedFiles(sources);
  const missing = expected.filter((file) => !shipped.includes(file)).map((file) => `missing: ${file}`);
  const more = [...shipped].sort().filter((file) => !expected.includes(file)).map((file) => `not expected: ${escaped(file, 200)}`);
  return [...missing, ...more];
}

/** An inline link's opening and target, `](target`, up to the target's first space or closing parenthesis. */
const INLINE_LINK = /\]\([^)\s]*/gu;

/** A reference definition, `[label]: target`, opening its line: a form the law does not read, so refused. */
const REFERENCE_LINK = /^ {0,3}\[[^\]]+\]:/u;

/** A target with a scheme (`https:`, `mailto:`), which points outside the package. */
const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;

/**
 * The problems of the links of the Markdown file `file`, whose text is `text`, in a package shipping `shipped`, one line
 * each in their order: a relative target (a fragment apart) that the package does not ship, which breaks on the
 * registry's page and in the installed package; a link into the repository `repository` (its `blob/` or `tree/`
 * pages) that names another revision than the tag `v<version>`, which would show other files than the version's; and
 * a reference definition, a form this law does not read. A target opening with `#` stays within the file.
 */
export function linkProblems(file: string, text: string, shipped: readonly string[], repository: string, version: string): readonly string[] {
  const problems: string[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    const at = `${file}:${String(index + 1)}`;
    if (REFERENCE_LINK.test(line)) {
      problems.push(`${at}: a reference link, which this check does not read; write it inline: ${escaped(line, 200)}`);
    }
    for (const match of line.matchAll(INLINE_LINK)) {
      const target = match[0].slice("](".length);
      if (target.startsWith("#")) {
        continue;
      }
      if (SCHEME.test(target)) {
        const [kind, revision] = target.startsWith(`${repository}/`) ? target.slice(repository.length + 1).split("/") : [];
        if ((kind === "blob" || kind === "tree") && revision !== `v${version}`) {
          problems.push(`${at}: links the repository at ${revision === undefined ? "no revision" : escaped(revision, 200)}, not at the tag v${escaped(version, 200)}: ${escaped(target, 200)}`);
        }
        continue;
      }
      const path = target.replace(/#.*$/u, "").replace(/^\.\//u, "");
      if (!shipped.includes(path)) {
        problems.push(`${at}: links ${escaped(target, 200)}, which the package does not ship`);
      }
    }
  }
  return problems;
}

/** Every file under `dir`, by its path from it with `/` between its parts, sorted; a link counts as a file, a directory never. */
export function filesUnder(dir: string): readonly string[] {
  const files: string[] = [];
  const walk = (at: string, prefix: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        walk(join(at, entry.name), `${prefix}${entry.name}/`);
      } else {
        files.push(`${prefix}${entry.name}`);
      }
    }
  };
  walk(dir, "");
  return files.sort();
}

/** What the command reads and writes: its lines on stdout and stderr, and the files under a directory. */
export interface PackIo {
  /** Writes one line on stdout: a problem. */
  readonly say: (line: string) => void;
  /** Writes one line on stderr: the summary or an error. */
  readonly fail: (line: string) => void;
  /** The files under a directory (`filesUnder`); throws when it cannot be read. */
  readonly files: (dir: string) => readonly string[];
}

/** The process's own io: stdout, stderr and the real file system. */
export const processIo: PackIo = {
  say: (line) => process.stdout.write(`${line}\n`),
  fail: (line) => process.stderr.write(`${line}\n`),
  files: filesUnder,
};

/** The code of a file-system error, or its message when it has none. */
function causeOf(error: unknown): string {
  if (error instanceof Error) {
    return "code" in error && typeof error.code === "string" ? error.code : error.message;
  }
  return String(error);
}

/**
 * The gate as the workflows run it, from the package's root; its arguments follow it, after `--` when one starts with a
 * dash, which node would otherwise read as its own option.
 */
export const PACK_COMMAND = "node --input-type=module -e 'import { packCommand, processIo } from \"./gates/pack.ts\"; process.exitCode = packCommand(process.argv.slice(1), processIo);'";

/** The gate's usage, line by line, which `--help` prints. */
export const PACK_USAGE: readonly string[] = [
  "usage: pack <unpacked package directory> <sources directory>",
  "Checks that the unpacked package holds exactly its files: the launcher, the manifest, the README, the changelog, the",
  "licences and one built dist/<x>.js per source <x>.ts. Exit 0 when it does, 1 when it does not or a directory cannot",
  "be read, 2 for a usage error.",
];

/**
 * Checks the unpacked package in `args[0]` against the sources in `args[1]`: each problem on stdout and one summary on
 * stderr, exit 1; nothing, exit 0; one line and exit 1 when a directory cannot be read. `--help` alone prints the usage
 * on stdout, exit 0; any other arguments, or an argument opening with a dash (an option, when `--help` is the only
 * one), are a usage error naming the command that prints it, exit 2.
 */
export function packCommand(args: readonly string[], io: PackIo): number {
  if (args.length === 1 && args[0] === "--help") {
    for (const line of PACK_USAGE) {
      io.say(line);
    }
    return 0;
  }
  const [unpacked, sources] = args;
  if (args.length !== 2 || unpacked === undefined || sources === undefined || args.some((arg) => arg.startsWith("-"))) {
    io.fail(`error: pack: expected the unpacked package's directory and the sources' directory (see: ${PACK_COMMAND} -- --help)`);
    return 2;
  }
  const read = (dir: string): readonly string[] | undefined => {
    try {
      return io.files(dir);
    } catch (error: unknown) {
      io.fail(`error: pack: cannot read ${escaped(dir, 200)}: ${escaped(causeOf(error), 200)}`);
      return undefined;
    }
  };
  const shipped = read(unpacked);
  const sourceFiles = shipped === undefined ? undefined : read(sources);
  if (shipped === undefined || sourceFiles === undefined) {
    return 1;
  }
  const problems = packProblems(shipped, sourceFiles);
  for (const problem of problems) {
    io.say(problem);
  }
  if (problems.length > 0) {
    io.fail(`error: pack: ${String(problems.length)} problem${problems.length === 1 ? "" : "s"} in the packed package's files`);
    return 1;
  }
  return 0;
}
