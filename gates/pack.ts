/**
 * The gate of the packed package's files: the unpacked tarball holds exactly the launcher, the manifest, the README,
 * the changelog, the licences and one built `dist/<x>.js` per source `src/<x>.ts` (`expectedFiles`), nothing missing
 * and nothing more, so that a source, a test, a map or a private file that would ship is refused before the package
 * is published; and in a shipped Markdown file, every relative link names a shipped file and every link into the
 * repository's files names the version's tag, any other form of link refused (`linkProblems`, held by the package's
 * tests; it checks neither fragments nor what the tag holds). The workflows run it on the
 * tarball they pack (`packCommand`, through `processIo`); its exit codes follow the tools' contract: 0 when the files
 * are exactly those, 1 when they are not or a directory cannot be read, 2 for a usage error.
 */

import { readdirSync } from "node:fs";
import { join, posix } from "node:path";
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

/**
 * A URL a page turns into a link though no link syntax wraps it, up to a space or a character that closes a link or
 * quotes it, never one an inline link (`](`) or an autolink (`<`) opens: those are read as such.
 */
const BARE_URL = /(?<!\]\(|<)\bhttps?:\/\/[^\s)>\]"'`]+/giu;

/** What ends a sentence after a bare URL, which a page leaves out of the link. */
const SENTENCE_END = /[.,;:!]+$/u;

/** The forms of a line this law does not read, each refused with its name: links it would otherwise miss. */
const UNREAD_FORMS: readonly (readonly [RegExp, string])[] = [
  [/^ {0,3}\[[^\]]+\]:/u, "a reference link"],
  [/<[a-z][^>]*\s(?:href|src)\s*=/iu, "an HTML link"],
  [/<[a-z][a-z0-9+.-]*:[^>\s]*>/iu, "an autolink"],
];

/** A relative target this law does not read: in angle brackets, or holding an escape or a query it would have to undo. */
const UNREAD_TARGET = /^<|[%?]/u;

/** A target with a scheme (`https:`, `mailto:`), which points outside the package. */
const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;

/** The pages of a repository that show its files at a revision, the revision the part after them. */
const FILE_PAGES: readonly string[] = ["blob", "tree", "raw", "blame"];

/** The host GitHub serves a repository's raw files from, the revision the part after the owner and the name. */
const RAW_HOST = "raw.githubusercontent.com";

/**
 * Where the URL `target` points in the repository `repository` (its web address, `https://<host>/<owner>/<name>`):
 * `outside` when it is another host or repository, `unread` with why when it cannot be parsed or names the repository in
 * a form this law does not read, else the revision a page of its files names (`undefined` for none), or `page` for another page of it.
 * Scheme, host and owner compare without case, `http` as `https`, `www.` and a name's `.git` dropped, each part of the
 * path decoded and empty parts left out, so that no spelling of a link into the repository passes unchecked.
 */
function repositoryRevision(target: string, repository: string): { readonly kind: "outside" | "page" } | { readonly kind: "unread"; readonly why: string } | { readonly kind: "revision"; readonly revision: string | undefined } {
  const home = new URL(repository);
  const [owner = "", name = ""] = home.pathname.split("/").filter((part) => part !== "").map((part) => part.toLowerCase());
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return { kind: "unread", why: "a link it cannot parse" };
  }
  const host = url.hostname.replace(/^www\./u, "");
  const raw = host === RAW_HOST && home.hostname === "github.com";
  if (!["http:", "https:"].includes(url.protocol) || (host !== home.hostname && !raw)) {
    return { kind: "outside" };
  }
  let parts: readonly string[];
  try {
    parts = url.pathname.split("/").filter((part) => part !== "").map((part) => decodeURIComponent(part));
  } catch {
    return { kind: "unread", why: "a repository link it cannot decode" };
  }
  const [linkOwner = "", linkName = "", page = "", revision] = parts;
  if (linkOwner.toLowerCase() !== owner || linkName.toLowerCase().replace(/\.git$/u, "") !== name) {
    return { kind: "outside" };
  }
  if (url.username !== "" || url.password !== "" || url.port !== "") {
    return { kind: "unread", why: "a repository link with a user or a port" };
  }
  if (raw) {
    return { kind: "revision", revision: page === "" ? undefined : page };
  }
  return FILE_PAGES.includes(page.toLowerCase()) ? { kind: "revision", revision } : { kind: "page" };
}

/**
 * The problems of the links of the Markdown file `file`, whose text is `text`, in a package shipping `shipped`, one line
 * each in their order: a relative target (its fragment apart, its path normalized) that names no shipped file, which
 * breaks in the installed package; a link or a bare URL into the files of the repository `repository` that names
 * another revision than the tag `v<version>`, or none, in any spelling of the repository's address
 * (`repositoryRevision`); and each form this law does not read (`UNREAD_FORMS`, `UNREAD_TARGET`, a repository link with
 * a user, a port or a part it cannot decode), refused rather than passed. It does not check that a fragment names a
 * heading, nor that a file exists at the tag; a target opening with `#` stays within the file.
 */
export function linkProblems(file: string, text: string, shipped: readonly string[], repository: string, version: string): readonly string[] {
  const problems: string[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    const at = `${file}:${String(index + 1)}`;
    const unread = (form: string, shown: string): void => {
      problems.push(`${at}: ${form}, which this check does not read; write an inline link: ${escaped(shown, 200)}`);
    };
    for (const [form, name] of UNREAD_FORMS) {
      if (form.test(line)) {
        unread(name, line);
      }
    }
    const into = (target: string): void => {
      const where = repositoryRevision(target, repository);
      if (where.kind === "unread") {
        unread(where.why, target);
      } else if (where.kind === "revision" && where.revision !== `v${version}`) {
        problems.push(`${at}: links the repository at ${where.revision === undefined ? "no revision" : escaped(where.revision, 200)}, not at the tag v${escaped(version, 200)}: ${escaped(target, 200)}`);
      }
    };
    for (const match of line.matchAll(INLINE_LINK)) {
      const target = match[0].slice("](".length);
      if (target.startsWith("#")) {
        continue;
      }
      if (SCHEME.test(target)) {
        into(target);
        continue;
      }
      if (UNREAD_TARGET.test(target)) {
        unread("a target in angle brackets or holding % or ?", target);
        continue;
      }
      const path = posix.normalize(target.replace(/#.*$/u, ""));
      if (!shipped.includes(path)) {
        problems.push(`${at}: links ${escaped(target, 200)}, which the package does not ship`);
      }
    }
    for (const match of line.matchAll(BARE_URL)) {
      into(match[0].replace(SENTENCE_END, ""));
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
