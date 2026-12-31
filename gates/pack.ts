/**
 * The gate of the packed package's files: the unpacked tarball holds exactly the launcher, the manifest, the README,
 * the changelog, the licences and one built `dist/<x>.js` per source `src/<x>.ts` (`expectedFiles`), nothing missing
 * and nothing more, so that a source, a test, a map or a file not meant to ship that would ship is refused before the package
 * is published; and in a shipped Markdown file, read whole, its code apart, every relative link names a shipped file and
 * every link or bare URL into the repository's files names the version's tag, any form of link it does not read refused
 * (`linkProblems`, held by the package's tests; it checks neither fragments nor what the tag holds). The workflows run it on the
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

/**
 * A fence opening or closing a fenced code block: up to three spaces, then three or more backticks or tildes, then its
 * words to the line's end, which only a line feed or a carriage return makes (a line separator is one of its words).
 */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)/su;

/**
 * A code span: a run of backticks, not escaped, then the fewest characters up to a run of the same length, never
 * across a blank line, which ends the paragraph a code span lives in.
 */
const CODE_SPAN = /(?<![`\\])(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/gu;

/** An HTML tag, a declaration or an autolink: `<` then a letter, `/`, `!` or `?`, an HTML comment's own marks apart. */
const TAG = /<(?!!--)[a-z/!?][^\s>]*>?/giu;

/** What a reference or a footnote definition holds, wherever it stands: a label closed then a colon. */
const DEFINITION = /\]:/gu;

/** An inline link's opening, before its target. */
const OPENING = /\]\(/gu;

/**
 * A URL a page turns into a link though no link syntax wraps it: `http://`, `https://` or `www.` after no letter or
 * digit, up to a space, a tab, a line break or a `<`, as GitHub's renderer ends its autolinks: cmark-gfm's
 * `www_match` and `url_match` (extensions/autolink.c) stop at `cmark_isspace`, whose class (src/cmark_ctype.c) holds
 * those four alone, or at a `<` (its master read on 2026-12-31). So a line tabulation, a form feed, a no-break space
 * and the other Unicode blanks stay inside it. A carriage return is read as a line feed first.
 */
const BARE_URL = /(?<![a-z0-9])(?:https?:\/\/|www\.)[^ \t\n<]+/giu;

/** What a page leaves out of a bare URL at its end: punctuation that ends a sentence or marks emphasis. */
const TRAILING = /[?!.,:;*_~"']$/u;

/** A relative target this law does not read: holding an escape, a query, an entity or a backslash it would have to undo. */
const UNREAD_TARGET = /[%?&\\]/u;

/** A target with a scheme (`https:`, `mailto:`), which points outside the package. */
const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;

/** The pages of a repository that show its files at a revision, the revision the part after them. */
const FILE_PAGES: readonly string[] = ["blame", "blob", "commits", "edit", "raw", "tree"];

/** The pages of a repository that show none of its files at a revision: the repository's own page among them. */
const OTHER_PAGES: readonly string[] = ["", "actions", "discussions", "issues", "pull", "pulls", "releases", "security", "tags", "wiki"];

/** The host GitHub serves a repository's raw files from, the revision the part after the owner and the name. */
const RAW_HOST = "raw.githubusercontent.com";

/** The hosts that show a GitHub repository's pages as `github.com` does. */
const MIRROR_HOSTS: readonly string[] = ["github.dev"];

/** The hosts that serve a GitHub repository's archives, which this law does not read. */
const ARCHIVE_HOSTS: readonly string[] = ["codeload.github.com"];

/** `text` with every character but a line break written as a space: what a page renders no link in, kept in place. */
function blank(text: string): string {
  return text.replaceAll(/[^\n]/gu, " ");
}

/**
 * `text` with its fenced code blocks and code spans blanked (`blank`), lines and columns kept: a page renders no link
 * in code. A fence opens at a line's start, its backticks' info holding no backtick, and closes at a line of the same
 * character, at least as long, or at the end; a code span is `CODE_SPAN`. Indented code is read as text, refused
 * rather than passed where it holds a link.
 */
function withoutCode(text: string): string {
  const lines = text.split("\n");
  let open: string | undefined;
  const kept = lines.map((line) => {
    const fence = FENCE.exec(line);
    const run = fence?.[1] ?? "";
    // Stryker disable next-line StringLiteral: a fence's words always take part in its match, and with no fence the run is empty, which neither opens nor closes one, so the words are never read there and their default is never taken; equivalent.
    const info = fence?.[2] ?? "";
    if (open === undefined) {
      if (run !== "" && !(run.includes("`") && info.includes("`"))) {
        open = run;
        return blank(line);
      }
      return line;
    }
    // A run is one character repeated: one that holds the opening run is of its character and at least as long. A closing
    // run may be followed by spaces and tabs alone, as a page reads it: any other blank (a no-break space) closes nothing.
    if (run.includes(open) && /^[ \t]*$/u.test(info)) {
      open = undefined;
    }
    return blank(line);
  });
  return kept.join("\n").replaceAll(CODE_SPAN, (span) => blank(span));
}

/**
 * The target of the inline link whose `](` ends at `from` in `text`, and where it ends: spaces, tabs and one line break
 * skipped first, then up to a space, an ASCII control character or the parenthesis that closes the link, balanced
 * parentheses kept, as a page reads it; `angle` when it opens with `<`, which this law does not read.
 */
function targetAt(text: string, from: number): { readonly start: number; readonly end: number; readonly angle: boolean } {
  const after = text.slice(from);
  // The blanks' pattern matches nothing at the start too, so its first match is the one at the start.
  const start = from + after.length - after.replace(/[ \t]*(?:\n[ \t]*)?/u, "").length;
  let end = start;
  let depth = 0;
  for (const char of text.slice(start)) {
    // A space or an ASCII control character ends it: a page ends the target at a space, and reads no link at all at a
    // control character, which the gate reads as a link and so refuses only more; a no-break space and the other blanks
    // end nothing.
    if (char <= " " || char === "\u007f" || (char === ")" && depth === 0)) {
      break;
    }
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
    }
    end += char.length;
  }
  return { start, end, angle: text.charAt(start) === "<" };
}

/** `url` without what a page leaves out of a bare URL at its end: `TRAILING`, and a `)` it does not balance. */
function trimmed(url: string): string {
  let kept = url;
  for (;;) {
    if (TRAILING.test(kept)) {
      kept = kept.slice(0, -1);
    } else if (kept.endsWith(")") && kept.split(")").length > kept.split("(").length) {
      kept = kept.slice(0, -1);
    } else {
      return kept;
    }
  }
}

/** Where a URL points in a repository: elsewhere, a page with no files, a form this law does not read, or a revision. */
type Where = { readonly kind: "outside" | "page" } | { readonly kind: "unread"; readonly why: string } | { readonly kind: "revision"; readonly revision: string | undefined };

/** The revision `parts` name from `at` on: the part there, or the one after `refs/heads/` or `refs/tags/`. */
function revisionOf(parts: readonly string[], at: number): string | undefined {
  return parts[at] === "refs" && (parts[at + 1] === "heads" || parts[at + 1] === "tags") ? parts[at + 2] : parts[at];
}

/**
 * Where the URL `target` points in the repository `repository` (its web address, `https://<host>/<owner>/<name>`):
 * `outside` when it is another host or repository, `unread` with why when it cannot be parsed, holds `&`, names the
 * repository with a user, a port or a part it cannot decode, or names a page or a host neither list holds, else the
 * revision a page of its files names (`FILE_PAGES`, the raw host; `undefined` for none), or `page` for one of
 * `OTHER_PAGES`. Scheme, host and owner compare without case, `http` as `https`, `www.`, a host's final dot and a
 * name's `.git` dropped, the mirror hosts read as GitHub's, each part of the path decoded and empty parts left out, so
 * that no spelling of a link into the repository passes unchecked.
 */
function repositoryRevision(target: string, repository: string): Where {
  const home = new URL(repository);
  const [owner = "", name = ""] = home.pathname.split("/").filter((part) => part !== "").map((part) => part.toLowerCase());
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return { kind: "unread", why: "a link it cannot parse" };
  }
  if (target.includes("&")) {
    return { kind: "unread", why: "a link holding &, which a page may read as an entity" };
  }
  const host = url.hostname.replace(/\.$/u, "").replace(/^www\./u, "");
  const github = home.hostname === "github.com";
  const raw = github && host === RAW_HOST;
  const archive = github && ARCHIVE_HOSTS.includes(host);
  const same = host === home.hostname || (github && MIRROR_HOSTS.includes(host));
  if (!["http:", "https:"].includes(url.protocol) || !(same || raw || archive)) {
    return { kind: "outside" };
  }
  let parts: readonly string[];
  try {
    parts = url.pathname.split("/").filter((part) => part !== "").map((part) => decodeURIComponent(part));
  } catch {
    return { kind: "unread", why: "a repository link it cannot decode" };
  }
  const [linkOwner = "", linkName = "", page = ""] = parts;
  if (linkOwner.toLowerCase() !== owner || linkName.toLowerCase().replace(/\.git$/u, "") !== name) {
    return { kind: "outside" };
  }
  if (url.username !== "" || url.password !== "" || url.port !== "") {
    return { kind: "unread", why: "a repository link with a user or a port" };
  }
  if (raw) {
    return { kind: "revision", revision: revisionOf(parts, 2) };
  }
  if (FILE_PAGES.includes(page.toLowerCase())) {
    return { kind: "revision", revision: revisionOf(parts, 3) };
  }
  return !archive && OTHER_PAGES.includes(page.toLowerCase()) ? { kind: "page" } : { kind: "unread", why: "a repository page this check does not read" };
}

/**
 * The problems of the links of the Markdown file `file`, whose text is `text`, in a package shipping `shipped`, one line
 * each in their order in the text, read whole, its code apart (`withoutCode`), so that no form is missed for spanning
 * lines: a relative target (its fragment apart, resolved against the file's directory) that names no shipped file,
 * which breaks in the installed package; a link or a bare URL into the files of the repository `repository` that
 * names another revision than the tag `v<version>`, or none, in any spelling of the repository's address
 * (`repositoryRevision`); and each form this law does not read, refused rather than passed: an HTML tag or an
 * autolink (`TAG`), a reference or a footnote definition (`DEFINITION`), an empty target, a target in angle brackets
 * or one `UNREAD_TARGET` holds, and what `repositoryRevision` does not read. It does not check that a fragment names a
 * heading, nor that a file exists at the tag; a target opening with `#` stays within the file. An HTML comment's text
 * is read as text, its links checked though a page does not render them.
 */
export function linkProblems(file: string, text: string, shipped: readonly string[], repository: string, version: string): readonly string[] {
  const read = withoutCode(text.replaceAll("\r\n", "\n").replaceAll("\r", "\n"));
  const problems: (readonly [number, string])[] = [];
  const lineAt = (index: number): string => `${file}:${String(read.slice(0, index).split("\n").length)}`;
  const lineOf = (index: number): string => {
    const end = read.indexOf("\n", index);
    return read.slice(read.lastIndexOf("\n", index) + 1, end === -1 ? read.length : end);
  };
  const unread = (index: number, form: string, shown: string): void => {
    problems.push([index, `${lineAt(index)}: ${form}, which this check does not read: ${escaped(shown, 200)}`]);
  };
  const into = (index: number, url: string, shown: string): void => {
    const where = repositoryRevision(url, repository);
    if (where.kind === "unread") {
      unread(index, where.why, shown);
    } else if (where.kind === "revision" && where.revision !== `v${version}`) {
      const revision = where.revision === undefined ? "no revision" : `'${escaped(where.revision, 200)}'`;
      problems.push([index, `${lineAt(index)}: links the repository at ${revision}, not at the tag 'v${escaped(version, 200)}': ${escaped(shown, 200)}`]);
    }
  };
  let rest = read;
  for (const match of read.matchAll(TAG)) {
    unread(match.index, "an HTML tag or an autolink", match[0]);
    rest = rest.slice(0, match.index) + blank(match[0]) + rest.slice(match.index + match[0].length);
  }
  for (const match of read.matchAll(DEFINITION)) {
    unread(match.index, "a reference or footnote definition", lineOf(match.index).trim());
  }
  for (const match of read.matchAll(OPENING)) {
    const { start, end, angle } = targetAt(read, match.index + match[0].length);
    const target = read.slice(start, end);
    rest = rest.slice(0, start) + blank(target) + rest.slice(end);
    if (angle) {
      unread(start, "a target in angle brackets", target);
    } else if (target === "") {
      unread(start, "an empty link target", target);
    } else if (SCHEME.test(target)) {
      into(start, target, target);
    } else if (UNREAD_TARGET.test(target)) {
      unread(start, "a target holding %, ?, & or a backslash", target);
    } else if (!target.startsWith("#")) {
      const path = target.replace(/#.*/u, "");
      if (path.startsWith("/") || !shipped.includes(posix.normalize(posix.join(posix.dirname(file), path)))) {
        problems.push([start, `${lineAt(start)}: links ${escaped(target, 200)}, which the package does not ship`]);
      }
    }
  }
  for (const match of rest.matchAll(BARE_URL)) {
    const url = trimmed(match[0]);
    into(match.index, url.toLowerCase().startsWith("www.") ? `http://${url}` : url, url);
  }
  return problems.sort(([one], [other]) => one - other).map(([, problem]) => problem);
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
