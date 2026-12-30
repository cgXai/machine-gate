/**
 * The packed package's file list (`../gates/pack.ts`): exactly the launcher, the manifest, the README, the changelog,
 * the licences and one built `dist/<x>.js` per `src/<x>.ts`, nothing missing and nothing more, so that a source, a
 * test or a private file that would ship is seen before the package is published; and the links of the shipped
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

  it("name each file missing and each file more, a source, a test, a map or a private file among them", () => {
    expect(packProblems(["machine-gate", "package.json", "README.md", "LICENSE-MIT", "LICENSE-APACHE", "src/escaped.ts", "test/run.test.ts", "dist/escaped.js.map", "private/forbidden-words.txt"], ["escaped.ts", "lock/run.ts"])).toStrictEqual([
      "missing: CHANGELOG.md",
      "missing: dist/escaped.js",
      "missing: dist/lock/run.js",
      "not expected: dist/escaped.js.map",
      "not expected: private/forbidden-words.txt",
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
  const SHIPPED = ["CHANGELOG.md", "LICENSE-MIT", "README.md"];
  /** The problems of `lines`, one case a line, in a README of the package above at version 1.2.3. */
  const problems = (lines: readonly string[]): readonly string[] => linkProblems("README.md", lines.join("\n"), SHIPPED, REPO, "1.2.3");

  it("pass a shipped relative link, a fragment, an outside link, and a link into the repository's files at the tag in every spelling", () => {
    expect(
      problems([
        "[a](LICENSE-MIT) [b](./CHANGELOG.md#unreleased) [c](#usage) [d](docs/../README.md) [e](README.md \"a title\")",
        "[f](https://other.org/x) [g](mailto:a@b.c) [h](https://other.org/Owner/tool/blob/main/x) [i](https://github.com/other/tool/blob/main/x)",
        `[j](${REPO}/blob/v1.2.3/CONTRIBUTING.md) [k](http://www.GitHub.com/owner/TOOL.git/tree/v1.2.3/test/) [l](https://raw.githubusercontent.com/owner/tool/v1.2.3/README.md)`,
        `[m](${REPO}) [n](${REPO}/issues) [o](https://github.com:443/owner/tool/blob/v1.2.3/x)`,
        `Bare, as a page turns it into a link: ${REPO}/blob/v1.2.3/x. Cloned: git clone ${REPO}.git`,
      ]),
    ).toStrictEqual([]);
  });

  it("refuse a relative link to a file the package does not ship, naming the file, its line and the target", () => {
    expect(problems(["x", "See [CONTRIBUTING.md](CONTRIBUTING.md) and [t](./test/a.ts#L1).", "[u](../README.md) [v](/README.md)"])).toStrictEqual([
      "README.md:2: links CONTRIBUTING.md, which the package does not ship",
      "README.md:2: links ./test/a.ts#L1, which the package does not ship",
      "README.md:3: links ../README.md, which the package does not ship",
      "README.md:3: links /README.md, which the package does not ship",
    ]);
  });

  it("refuse a link into the repository's files at another revision than the version's tag, or at none, in every spelling", () => {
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
      ]),
    ).toStrictEqual([
      `README.md:1: links the repository at main, not at the tag v1.2.3: ${REPO}/blob/main/A.md`,
      "README.md:2: links the repository at v1.2.2, not at the tag v1.2.3: HTTPS://GITHUB.COM/OWNER/Tool/tree/v1.2.2/test",
      `README.md:3: links the repository at no revision, not at the tag v1.2.3: ${REPO}/blob`,
      "README.md:4: links the repository at main, not at the tag v1.2.3: https://www.github.com/owner/tool.git/raw/main/x",
      `README.md:5: links the repository at main, not at the tag v1.2.3: ${REPO}//blame//main/x`,
      `README.md:6: links the repository at main, not at the tag v1.2.3: ${REPO}/%62lob/main/x`,
      "README.md:7: links the repository at main, not at the tag v1.2.3: https://raw.githubusercontent.com/OWNER/tool/main/x",
      `README.md:8: links the repository at main, not at the tag v1.2.3: ${REPO}/blob/main/y`,
      `README.md:9: links the repository at V1.2.3, not at the tag v1.2.3: ${REPO}/Blob/V1.2.3/x`,
      "README.md:10: links the repository at no revision, not at the tag v1.2.3: https://raw.githubusercontent.com/owner/tool/",
    ]);
  });

  it("refuse every form they do not read: a reference, HTML, an autolink, an unread target, a link it cannot parse, a repository link with a user, a port or an undecodable part", () => {
    const unread = (line: number, form: string, text: string): string => `README.md:${String(line)}: ${form}, which this check does not read; write an inline link: ${text}`;
    expect(
      problems([
        "[a]: CONTRIBUTING.md",
        "   [b]: x",
        "    [c]: code, indented four spaces",
        '<a href="CONTRIBUTING.md">c</a>',
        '<img alt="x" src="x.png">',
        `<${REPO}/blob/main/x>`,
        "[d](<x y>)",
        "[e](x%20y) [f](x?y)",
        `[g](https://user@github.com/owner/tool/blob/main/x)`,
        "[h](https://github.com:8443/owner/tool/blob/main/x)",
        `[i](${REPO}/blob/%E0%A4%A/x)`,
        "[j](https://[x/y)",
        "[k](https://:pw@github.com/owner/tool/blob/v1.2.3/x)",
      ]),
    ).toStrictEqual([
      unread(1, "a reference link", "[a]: CONTRIBUTING.md"),
      unread(2, "a reference link", "   [b]: x"),
      unread(4, "an HTML link", '<a href="CONTRIBUTING.md">c</a>'),
      unread(5, "an HTML link", '<img alt="x" src="x.png">'),
      unread(6, "an autolink", `<${REPO}/blob/main/x>`),
      unread(7, "a target in angle brackets or holding % or ?", "<x"),
      unread(8, "a target in angle brackets or holding % or ?", "x%20y"),
      unread(8, "a target in angle brackets or holding % or ?", "x?y"),
      unread(9, "a repository link with a user or a port", "https://user@github.com/owner/tool/blob/main/x"),
      unread(10, "a repository link with a user or a port", "https://github.com:8443/owner/tool/blob/main/x"),
      unread(11, "a repository link it cannot decode", `${REPO}/blob/%E0%A4%A/x`),
      unread(12, "a link it cannot parse", "https://[x/y"),
      unread(13, "a repository link with a user or a port", "https://:pw@github.com/owner/tool/blob/v1.2.3/x"),
    ]);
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
