/**
 * The packed package's file list (`../gates/pack.ts`): exactly the launcher, the manifest, the README, the changelog,
 * the licences and one built `dist/<x>.js` per `src/<x>.ts`, nothing missing and nothing more, so that a source, a
 * test or a file not meant to ship that would ship is seen before the package is published; and the links of the shipped
 * Markdown files, each resolving to a shipped file or into the repository at the version's tag.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectedFiles, filesUnder, linkProblems, packCommand, packProblems, processIo, type PackIo } from "../gates/pack.ts";

/** The directories the tests made, removed after each. */
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A fresh directory holding `files`, each with a line of text, its links resolved. */
function treeWith(files: readonly string[]): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pack-")));
  made.push(dir);
  for (const file of files) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), "x\n");
  }
  return dir;
}

/** The files every package ships, whatever its sources. */
const FIXED = ["CHANGELOG.md", "LICENSE-APACHE", "LICENSE-MIT", "README.md", "machine-gate", "package.json"];

describe("the packed package's files", () => {
  it("are the fixed files and one built file per source, in order", () => {
    expect(expectedFiles(["cli/bin.ts", "escaped.ts", "lock/run.ts"])).toStrictEqual([...FIXED, "dist/cli/bin.js", "dist/escaped.js", "dist/lock/run.js"].sort());
  });

  it("hold no problem when the tarball ships exactly them", () => {
    expect(packProblems([...FIXED, "dist/escaped.js"], ["escaped.ts"])).toStrictEqual([]);
  });

  it("name each file missing and each file more, a source, a test, a map or a file not meant to ship among them", () => {
    expect(packProblems(["machine-gate", "package.json", "README.md", "LICENSE-MIT", "LICENSE-APACHE", "src/escaped.ts", "test/run.test.ts", "dist/escaped.js.map", "notes/unshipped.txt"], ["escaped.ts", "lock/run.ts"])).toStrictEqual([
      "missing: CHANGELOG.md",
      "missing: dist/escaped.js",
      "missing: dist/lock/run.js",
      "not expected: dist/escaped.js.map",
      "not expected: notes/unshipped.txt",
      "not expected: src/escaped.ts",
      "not expected: test/run.test.ts",
    ]);
  });

  it("read a source that is no TypeScript as no source, and a declaration as no source either", () => {
    expect(expectedFiles(["notes.md", "lock/types.d.ts", "lock/run.ts"])).toStrictEqual([...FIXED, "dist/lock/run.js"].sort());
  });

  it("read as a source only a whole name ending in .ts: no later line of a name, no suffix after it", () => {
    expect(expectedFiles(["notes\nrun.ts", "lock/run.ts.orig", "escaped.ts"])).toStrictEqual([...FIXED, "dist/escaped.js"].sort());
  });
});

/** The package's manifest. */
const MANIFEST: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

/** The manifest's field `key`, or undefined. */
function field(key: string): unknown {
  return typeof MANIFEST === "object" && MANIFEST !== null && key in MANIFEST ? Object.entries(MANIFEST).find(([name]) => name === key)?.[1] : undefined;
}

/** The repository's web address, from the manifest's `repository.url`, its `git+` and `.git` dropped. */
function repositoryPage(): string {
  const repository = field("repository");
  const url: unknown = typeof repository === "object" && repository !== null ? Object.entries(repository).find(([name]) => name === "url")?.[1] : undefined;
  return typeof url === "string" ? url.replace(/^git\+/u, "").replace(/\.git$/u, "") : "";
}

describe("the links of the shipped Markdown files", () => {
  const REPO = "https://github.com/Owner/tool";
  const SHIPPED = ["CHANGELOG.md", "LICENSE-MIT", "README.md", "docs/guide.md"];
  /** The problems of `lines`, one case a line, in a README of the package above at version 1.2.3. */
  const problems = (lines: readonly string[], file = "README.md"): readonly string[] => linkProblems(file, lines.join("\n"), SHIPPED, REPO, "1.2.3");
  /** A refusal of a form the law does not read, as it says it. */
  const unread = (line: number, form: string, shown: string): string => `README.md:${String(line)}: ${form}, which this check does not read: ${shown}`;
  /** A refusal of a repository link at `revision`, quoted, or at none. */
  const at = (line: number, revision: string | undefined, target: string): string =>
    `README.md:${String(line)}: links the repository at ${revision === undefined ? "no revision" : `'${revision}'`}, not at the tag 'v1.2.3': ${target}`;

  it("pass a shipped relative link, a fragment, an outside link, a link into the repository's files at the tag in every spelling, and its pages without files", () => {
    expect(
      problems([
        '[a](LICENSE-MIT) [b](./CHANGELOG.md#unreleased) [c](#usage) [d](docs/../README.md) [e](README.md "a title") ![f](LICENSE-MIT)',
        "[g](https://other.org/x) [h](mailto:a@b.c) [i](https://other.org/Owner/tool/blob/main/x) [j](https://github.com/other/tool/blob/main/x)",
        `[k](${REPO}/blob/v1.2.3/CONTRIBUTING.md) [l](http://www.GitHub.com/owner/TOOL.git/tree/v1.2.3/test/) [m](https://raw.githubusercontent.com/owner/tool/v1.2.3/README.md)`,
        `[n](${REPO}) [o](${REPO}/issues) [p](https://github.com:443/owner/tool/blob/v1.2.3/x) [q](${REPO}/releases/tag/v1.2.3) [r](${REPO}/blob/refs/tags/v1.2.3/x)`,
        `[s](https://github.dev/owner/tool/blob/v1.2.3/x) [t](${REPO}/blob/v1.2.3/a(b)/x) [u](`,
        "LICENSE-MIT)",
        `Bare, as a page turns it into a link: ${REPO}/blob/v1.2.3/x. Cloned: git clone ${REPO}.git, and (www.github.com/owner/tool/tree/v1.2.3).`,
        "In code a page renders no link: `[v](CONTRIBUTING.md)`, `<a href=x>`, ``a ` <b>``, `${REPO}/blob/main/x`; and a < b. <!-- a comment's marks -->",
        "```sh",
        `curl ${REPO}/raw/main/x # [x](CONTRIBUTING.md) <b>`,
        "```",
        "````md",
        "~~~",
        "```",
        "```` not a close",
        "[y](CONTRIBUTING.md) <i>",
        "  ````",
      ]),
    ).toStrictEqual([]);
    expect(problems(["[a](guide.md) [b](../README.md)"], "docs/guide.md")).toStrictEqual([]);
  });

  it("refuse a relative link to a file the package does not ship, naming the file, its line and the target", () => {
    expect(problems(["x", "See [CONTRIBUTING.md](CONTRIBUTING.md) and [t](./test/a.ts#L1).", "[u](../README.md) [v](/README.md) [w](README.md/)", "<!-- [x](docs/a.md) -->, read though a page hides it; \\`[y](docs/b.md)`", "```a`b is no fence, so [z](docs/c.md) is read"])).toStrictEqual([
      "README.md:2: links CONTRIBUTING.md, which the package does not ship",
      "README.md:2: links ./test/a.ts#L1, which the package does not ship",
      "README.md:3: links ../README.md, which the package does not ship",
      "README.md:3: links /README.md, which the package does not ship",
      "README.md:3: links README.md/, which the package does not ship",
      "README.md:4: links docs/a.md, which the package does not ship",
      "README.md:4: links docs/b.md, which the package does not ship",
      "README.md:5: links docs/c.md, which the package does not ship",
    ]);
  });

  it("refuse a link or a bare URL into the repository's files at another revision than the version's tag, or at none, in every spelling", () => {
    expect(
      problems([
        `[a](${REPO}/blob/main/A.md)`,
        "[b](HTTPS://GITHUB.COM/OWNER/Tool/tree/v1.2.2/test)",
        `[c](${REPO}/blob)`,
        "[d](https://www.github.com/owner/tool.git/raw/main/x)",
        `[e](${REPO}//blame//main/x)`,
        `[f](${REPO}/%62lob/main/x)`,
        "[g](https://raw.githubusercontent.com/OWNER/tool/main/x)",
        `See ${REPO}/blob/main/y.`,
        `[h](${REPO}/Blob/V1.2.3/x)`,
        "[i](https://raw.githubusercontent.com/owner/tool/)",
        "_https://github.com/owner/tool/blob/main/x_",
        "www.github.com/owner/tool/blob/main/x",
        "[j](https://github.com./owner/tool/blob/main/x)",
        `[k](${REPO}/blob/refs/heads/main/x)`,
        "[l](https://github.dev/owner/tool/edit/main/x)",
        `[m]( ${REPO}/commits/main/x)`,
      ]),
    ).toStrictEqual([
      at(1, "main", `${REPO}/blob/main/A.md`),
      at(2, "v1.2.2", "HTTPS://GITHUB.COM/OWNER/Tool/tree/v1.2.2/test"),
      at(3, undefined, `${REPO}/blob`),
      at(4, "main", "https://www.github.com/owner/tool.git/raw/main/x"),
      at(5, "main", `${REPO}//blame//main/x`),
      at(6, "main", `${REPO}/%62lob/main/x`),
      at(7, "main", "https://raw.githubusercontent.com/OWNER/tool/main/x"),
      at(8, "main", `${REPO}/blob/main/y`),
      at(9, "V1.2.3", `${REPO}/Blob/V1.2.3/x`),
      at(10, undefined, "https://raw.githubusercontent.com/owner/tool/"),
      at(11, "main", "https://github.com/owner/tool/blob/main/x"),
      at(12, "main", "www.github.com/owner/tool/blob/main/x"),
      at(13, "main", "https://github.com./owner/tool/blob/main/x"),
      at(14, "main", `${REPO}/blob/refs/heads/main/x`),
      at(15, "main", "https://github.dev/owner/tool/edit/main/x"),
      at(16, "main", `${REPO}/commits/main/x`),
    ]);
  });

  it("refuse every form they do not read: HTML or an autolink outside code on any line, a definition in any container, an unread target or page", () => {
    expect(
      problems([
        "[a]: CONTRIBUTING.md",
        "> [b]: CONTRIBUTING.md",
        "- [c]: CONTRIBUTING.md",
        "[^1]: a footnote",
        "<a",
        '  href="CONTRIBUTING.md">contributing</a>',
        '<source media="(prefers-color-scheme: dark)" srcset="docs/dark.png">',
        `<${REPO}/blob/main/x>`,
        "[d](<x y>) [e](x%20y) [f](x?y) [g]()",
        "[h](https://user@github.com/owner/tool/blob/main/x) [i](https://:pw@github.com/owner/tool/blob/v1.2.3/x)",
        "[j](https://github.com:8443/owner/tool/blob/main/x)",
        `[k](${REPO}/blob/%E0%A4%A/x) [l](https://[x/y)`,
        `[m](${REPO}/archive/main.zip) [n](https://codeload.github.com/owner/tool/zip/main) [o](${REPO}/compare/v1...main)`,
        "[p](https://github.com/&#79;wner/tool/blob/main/x) [q](CONTRIBUTING&#46;md) [r](CONTRIBUTING\\.md)",
      ]),
    ).toStrictEqual([
      unread(1, "a reference or footnote definition", "[a]: CONTRIBUTING.md"),
      unread(2, "a reference or footnote definition", "> [b]: CONTRIBUTING.md"),
      unread(3, "a reference or footnote definition", "- [c]: CONTRIBUTING.md"),
      unread(4, "a reference or footnote definition", "[^1]: a footnote"),
      unread(5, "an HTML tag or an autolink", "<a"),
      unread(6, "an HTML tag or an autolink", "</a>"),
      unread(7, "an HTML tag or an autolink", "<source"),
      unread(8, "an HTML tag or an autolink", `<${REPO}/blob/main/x>`),
      unread(9, "an HTML tag or an autolink", "<x"),
      unread(9, "a target in angle brackets", "<x"),
      unread(9, "a target holding %, ?, & or a backslash", "x%20y"),
      unread(9, "a target holding %, ?, & or a backslash", "x?y"),
      unread(9, "an empty link target", ""),
      unread(10, "a repository link with a user or a port", "https://user@github.com/owner/tool/blob/main/x"),
      unread(10, "a repository link with a user or a port", "https://:pw@github.com/owner/tool/blob/v1.2.3/x"),
      unread(11, "a repository link with a user or a port", "https://github.com:8443/owner/tool/blob/main/x"),
      unread(12, "a repository link it cannot decode", `${REPO}/blob/%E0%A4%A/x`),
      unread(12, "a link it cannot parse", "https://[x/y"),
      unread(13, "a repository page this check does not read", `${REPO}/archive/main.zip`),
      unread(13, "a repository page this check does not read", "https://codeload.github.com/owner/tool/zip/main"),
      unread(13, "a repository page this check does not read", `${REPO}/compare/v1...main`),
      unread(14, "a link holding &, which a page may read as an entity", "https://github.com/&#79;wner/tool/blob/main/x"),
      unread(14, "a target holding %, ?, & or a backslash", "CONTRIBUTING&#46;md"),
      unread(14, "a target holding %, ?, & or a backslash", "CONTRIBUTING\\.md"),
    ]);
  });

  it("read a fence as a page does: three or more backticks or tildes at a line's start, closed by the same character at least as long with nothing after it", () => {
    const hidden = "[z](docs/c.md)";
    const refused = ["README.md:3: links docs/c.md, which the package does not ship"];
    expect([
      // No fence; then opened and closed: the link after the close is read.
      problems(["x", "y", hidden]),
      problems(["```", "```", hidden]),
      problems(["```", "````", hidden]),
      problems(["~~~", "~~~ ", hidden]),
      // Not closed: by a shorter run, the other character, or a run with words after it.
      problems(["````", "```", hidden]),
      problems(["```", "~~~", hidden]),
      problems(["```", "``` x", hidden]),
      // Opened: tildes whose words hold a backtick, which backticks' words may not.
      problems(["~~~ a`b", hidden]),
      // Not opened: a run past a line's start, two tildes, one backtick.
      problems(["a ~~~", "x", hidden]),
      problems(["~~strike~~", "x", hidden]),
      problems(["` lone", "x", hidden]),
    ]).toStrictEqual([refused, refused, refused, refused, [], [], [], [], refused, refused, refused]);
  });

  it("read a code span as a page does: any run of backticks closed by a run as long, across a line but never a blank line", () => {
    const refused = (line: number): readonly string[] => [`README.md:${String(line)}: links docs/c.md, which the package does not ship`];
    expect([
      problems(["``[z](docs/c.md)``"]),
      problems(["`a", "[z](docs/c.md)", "b`"]),
      problems(["`a", "", "[z](docs/c.md) b`"]),
      problems(["`a", "  ", "[z](docs/c.md) b`"]),
      problems(["`a", "\t", "[z](docs/c.md) b`"]),
    ]).toStrictEqual([[], [], refused(3), refused(3), refused(3)]);
  });

  it("read a target up to its balanced closing parenthesis or the text's end, and a bare URL without an unbalanced parenthesis or a final mark", () => {
    expect([
      problems(["[a](docs(1).md) [b](docs((2)).md)x"]),
      problems(["[c](docs/c.md"]),
      problems([`${REPO}/blob/main/a(b) and ${REPO}/blob/main/c)d, (${REPO}/blob/main/e)`]),
      problems(["http://github.com/owner/tool/blob/main/x"]),
    ]).toStrictEqual([
      ["README.md:1: links docs(1).md, which the package does not ship", "README.md:1: links docs((2)).md, which the package does not ship"],
      ["README.md:1: links docs/c.md, which the package does not ship"],
      [at(1, "main", `${REPO}/blob/main/a(b)`), at(1, "main", `${REPO}/blob/main/c)d`), at(1, "main", `${REPO}/blob/main/e`)],
      [at(1, "main", "http://github.com/owner/tool/blob/main/x")],
    ]);
  });

  it("read the revision a page names after refs/heads/ or refs/tags/ only, and the repository's pages that show no files as passing", () => {
    expect([
      problems([`[a](${REPO}/blob/v1.2.3/tags/x) [b](${REPO}/blob/v1.2.3/heads/x) [c](${REPO}/blob/refs/v1.2.3)`]),
      problems([`[d](${REPO}/actions) [e](${REPO}/discussions) [f](${REPO}/pull/1) [g](${REPO}/pulls) [h](${REPO}/security) [i](${REPO}/tags) [j](${REPO}/wiki)`]),
    ]).toStrictEqual([[at(1, "refs", `${REPO}/blob/refs/v1.2.3`)], []]);
  });

  it("read as outside the repository another name, another host, and a name or host that holds the repository's only past its start or end", () => {
    expect(
      problems([
        "[a](https://github.com/owner/tooling/blob/main/x) [b](https://github.com/owner/to.gitol/blob/main/x)",
        "[c](https://github.www.com/owner/tool/blob/main/x) [d](README.md#a:b)",
      ]),
    ).toStrictEqual([]);
  });

  it("read a raw link as the repository's only for a repository on GitHub, and one with no owner or name as its own root", () => {
    expect([
      linkProblems("README.md", "[a](https://raw.githubusercontent.com/owner/tool/main/x)", SHIPPED, "https://example.org/owner/tool", "1.2.3"),
      linkProblems("README.md", "[a](https://raw.githubusercontent.com/)", SHIPPED, "https://github.com", "1.2.3"),
    ]).toStrictEqual([[], ["README.md:1: links the repository at no revision, not at the tag 'v1.2.3': https://raw.githubusercontent.com/"]]);
  });

  it("count lines across every line break a file may hold, and show a definition as its whole line, trimmed, the last one included", () => {
    expect([
      linkProblems("README.md", "a\r\nb\r[z](docs/c.md)\n  [y]: x\n[w]: v", SHIPPED, REPO, "1.2.3"),
    ]).toStrictEqual([
      [
        "README.md:3: links docs/c.md, which the package does not ship",
        unread(4, "a reference or footnote definition", "[y]: x"),
        unread(5, "a reference or footnote definition", "[w]: v"),
      ],
    ]);
  });

  it("read a fence whose words hold a line separator as a fence, as a page does, since only a line feed or a carriage return ends its line", () => {
    expect(problems(["```\u2028x", "[z](docs/c.md)", "```", "[y](docs/c.md)"])).toStrictEqual(["README.md:4: links docs/c.md, which the package does not ship"]);
    // A closing run followed by a blank other than a space or a tab closes nothing on a page, so the page's own close
    // after it ends the fence there, and the link after that is read: by the gate too.
    for (const blank of ["\u00a0", "\u2028", "\u3000"]) {
      expect(problems(["```", "code", `\`\`\`${blank}`, "```", "[z](docs/c.md)"])).toStrictEqual(["README.md:5: links docs/c.md, which the package does not ship"]);
    }
    expect(problems(["```", "code", "``` \t", "[z](docs/c.md)"])).toStrictEqual(["README.md:4: links docs/c.md, which the package does not ship"]);
  });

  it("read a bare URL up to a space, a tab, a line break or a `<`, as GitHub's autolinks end, never at another blank", () => {
    // A page keeps a line tabulation, a form feed, a no-break space, a line separator or an ideographic space inside
    // the URL; the control characters and the line separator are shown escaped.
    expect(["\u000b", "\f", "\u00a0", "\u2028", "\u3000"].map((blank) => problems([`www.github.com/owner/tool/blob/main/x${blank}y`]))).toStrictEqual([
      [at(1, "main", "www.github.com/owner/tool/blob/main/x\\u000by")],
      [at(1, "main", "www.github.com/owner/tool/blob/main/x\\u000cy")],
      [at(1, "main", "www.github.com/owner/tool/blob/main/x\u00a0y")],
      [at(1, "main", "www.github.com/owner/tool/blob/main/x\\u2028y")],
      [at(1, "main", "www.github.com/owner/tool/blob/main/x\u3000y")],
    ]);
    // A space, a tab, a carriage return, a line feed and a `<` end it (a `<` before a space, which opens no tag).
    expect([" ", "\t", "\r", "\n", "< "].map((end) => problems([`www.github.com/owner/tool/blob/main/x${end}y`]))).toStrictEqual(
      Array.from({ length: 5 }, () => [at(1, "main", "www.github.com/owner/tool/blob/main/x")]),
    );
  });

  it("read a link's target up to a space or an ASCII control character alone, as a page does, never at another blank", () => {
    // A page keeps a no-break space, a line separator or an ideographic space inside the target, so it links to no
    // shipped file; the line separator is shown escaped.
    expect(["\u00a0", "\u2028", "\u3000"].map((blank) => problems([`[z](docs/guide.md${blank}x)`]))).toStrictEqual([
      ["README.md:1: links docs/guide.md\u00a0x, which the package does not ship"],
      ["README.md:1: links docs/guide.md\\u2028x, which the package does not ship"],
      ["README.md:1: links docs/guide.md\u3000x, which the package does not ship"],
    ]);
    // A space, a tab and every other ASCII control character end it, and the shipped file before them is read.
    expect(["[z](docs/guide.md \"t\")", "[z](docs/guide.md\t\"t\")", "[z](docs/guide.md\u007f)", "[z](docs/guide.md\u0001)"].map((line) => problems([line]))).toStrictEqual([[], [], [], []]);
  });

  it("hold in the README and the changelog the package ships, against its files and its version's tag", () => {
    const sources = filesUnder(fileURLToPath(new URL("../src", import.meta.url)));
    const shipped = expectedFiles(sources);
    const repository = repositoryPage();
    const version = field("version");
    expect([repository, typeof version]).toStrictEqual(["https://github.com/cgXai/machine-gate", "string"]);
    // Every Markdown file the package ships, from the one list of its files.
    const markdown = shipped.filter((file) => file.endsWith(".md"));
    const found = markdown.flatMap((file) => linkProblems(file, readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), shipped, repository, String(version)));
    expect([markdown, found]).toStrictEqual([["CHANGELOG.md", "README.md"], []]);
  });
});

describe("filesUnder", () => {
  it("lists every file under a directory by its path from it, a link as a file, never a directory", () => {
    const dir = treeWith(["a.txt", "dist/cli/bin.js"]);
    mkdirSync(join(dir, "empty"));
    symlinkSync("a.txt", join(dir, "link"));
    expect(filesUnder(dir)).toStrictEqual(["a.txt", "dist/cli/bin.js", "link"]);
  });

  it("lists them sorted by path whatever order a directory lists them in: a directory's files before or after a file its name opens", () => {
    // Each pair sorts the other way from how a walk meets it in name order: `a/x` after `a.txt`, `b/x` before `b0`, so
    // that a walk in name order or its reverse leaves one pair out of order unless the result is sorted.
    const dir = treeWith(["a/x", "a.txt", "b/x", "b0", "c/x", "c.txt", "d/x", "d0"]);
    expect(filesUnder(dir)).toStrictEqual(["a.txt", "a/x", "b/x", "b0", "c.txt", "c/x", "d/x", "d0"]);
  });
});

/** An io over real directories, its lines kept. */
function io(): PackIo & { readonly out: string[]; readonly err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, say: (line) => out.push(line), fail: (line) => err.push(line), files: filesUnder };
}

/**
 * The command the usage error names: the gate as the workflows run it, given `--help` after `--`, without which node
 * reads `--help` as its own option. Written out, never read from the gate.
 */
const HINTED = "node --input-type=module -e 'import { packCommand, processIo } from \"./gates/pack.ts\"; process.exitCode = packCommand(process.argv.slice(1), processIo);' -- --help";

/** The gate's usage, line by line. */
const USAGE = [
  "usage: pack <unpacked package directory> <sources directory>",
  "Checks that the unpacked package holds exactly its files: the launcher, the manifest, the README, the changelog, the",
  "licences and one built dist/<x>.js per source <x>.ts. Exit 0 when it does, 1 when it does not or a directory cannot",
  "be read, 2 for a usage error.",
];

describe("packCommand", () => {
  it("passes an unpacked package that ships exactly its files, saying nothing, exit 0", () => {
    const sources = treeWith(["escaped.ts", "lock/run.ts"]);
    const unpacked = treeWith([...FIXED, "dist/escaped.js", "dist/lock/run.js"]);
    const seen = io();
    expect([packCommand([unpacked, sources], seen), seen.out, seen.err]).toStrictEqual([0, [], []]);
  });

  it("says each problem on stdout and one error line on stderr, exit 1", () => {
    const sources = treeWith(["escaped.ts"]);
    const unpacked = treeWith([...FIXED, "dist/escaped.js", "src/escaped.ts"]);
    const seen = io();
    expect([packCommand([unpacked, sources], seen), seen.out, seen.err]).toStrictEqual([1, ["not expected: src/escaped.ts"], ["error: pack: 1 problem in the packed package's files"]]);
    const twice = treeWith([...FIXED, "src/escaped.ts", "test/a.test.ts"]);
    const more = io();
    expect([packCommand([twice, sources], more), more.out, more.err]).toStrictEqual([1, ["missing: dist/escaped.js", "not expected: src/escaped.ts", "not expected: test/a.test.ts"], ["error: pack: 3 problems in the packed package's files"]]);
  });

  it("refuses any other arguments as a usage error naming the command that prints the usage, exit 2, nothing read", () => {
    const seen = io();
    expect([packCommand([], seen), packCommand(["a"], seen), packCommand(["a", "b", "c"], seen), packCommand(["--help", "a"], seen), packCommand(["a", "-b"], seen), seen.out]).toStrictEqual([2, 2, 2, 2, 2, []]);
    expect(seen.err).toStrictEqual(Array.from({ length: 5 }, () => `error: pack: expected the unpacked package's directory and the sources' directory (see: ${HINTED})`));
  });

  it("prints its usage for --help on stdout alone, exit 0", () => {
    const seen = io();
    expect([packCommand(["--help"], seen), seen.out, seen.err]).toStrictEqual([0, USAGE, []]);
  });

  it("prints that usage when its hint is run as written, from the package's root", () => {
    const run = spawnSync("sh", ["-c", HINTED], { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8" });
    expect([run.status, run.stdout, run.stderr]).toStrictEqual([0, `${USAGE.join("\n")}\n`, ""]);
  });

  it("names a licence missing from the package", () => {
    const shipped = [...FIXED.filter((file) => file !== "LICENSE-APACHE"), "dist/escaped.js"];
    expect(packProblems(shipped, ["escaped.ts"])).toStrictEqual(["missing: LICENSE-APACHE"]);
  });

  it("says the directory it cannot read in one line, the package's or the sources', exit 1", () => {
    const missing = join(treeWith([]), "missing");
    const unpacked = treeWith(FIXED);
    const first = io();
    expect([packCommand([missing, unpacked], first), first.out, first.err]).toStrictEqual([1, [], [`error: pack: cannot read ${missing}: ENOENT`]]);
    const second = io();
    expect([packCommand([unpacked, missing], second), second.out, second.err]).toStrictEqual([1, [], [`error: pack: cannot read ${missing}: ENOENT`]]);
  });

  it("names a failure with no code by its message, and a thrown value that is no error by its text", () => {
    const failing = (thrown: unknown): PackIo & { readonly err: string[] } => {
      const err: string[] = [];
      return { err, say: () => undefined, fail: (line) => err.push(line), files: () => { throw thrown; } };
    };
    const message = failing(new Error("it broke"));
    const text = failing("a string");
    expect([packCommand(["/a", "/b"], message), message.err, packCommand(["/a", "/b"], text), text.err]).toStrictEqual([1, ["error: pack: cannot read /a: it broke"], 1, ["error: pack: cannot read /a: a string"]]);
  });
});

describe("processIo", () => {
  it("writes a problem on stdout and a summary on stderr, each one line, and reads the real file system", () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      processIo.say("missing: README.md");
      processIo.fail("error: pack: 1 problem in the packed package's files");
      expect([out.mock.calls, err.mock.calls]).toStrictEqual([[["missing: README.md\n"]], [["error: pack: 1 problem in the packed package's files\n"]]]);
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
    expect(processIo.files(treeWith(["a/b.txt"]))).toStrictEqual(["a/b.txt"]);
  });
});
