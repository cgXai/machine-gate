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
  const REPO = "https://example.org/owner/tool";
  const SHIPPED = ["CHANGELOG.md", "LICENSE-MIT", "README.md"];

  it("pass a relative link to a shipped file, ./ or a fragment after it, a fragment alone, and an outside or tagged link", () => {
    const text = ["[a](LICENSE-MIT) [b](./CHANGELOG.md#unreleased) [c](#usage)", "[d](https://other.org/x) [e](mailto:a@b.c)", `[f](${REPO}/blob/v1.2.3/CONTRIBUTING.md) [g](${REPO}/tree/v1.2.3/test) [h](${REPO}) [i](${REPO}/issues)`].join("\n");
    expect(linkProblems("README.md", text, SHIPPED, REPO, "1.2.3")).toStrictEqual([]);
  });

  it("refuse a relative link to a file the package does not ship, naming the file, its line and the target", () => {
    expect(linkProblems("README.md", "x\nSee [CONTRIBUTING.md](CONTRIBUTING.md) and [t](./test/a.ts#L1).", SHIPPED, REPO, "1.2.3")).toStrictEqual([
      "README.md:2: links CONTRIBUTING.md, which the package does not ship",
      "README.md:2: links ./test/a.ts#L1, which the package does not ship",
    ]);
  });

  it("refuse a link into the repository's files at another revision than the version's tag, or at none", () => {
    expect(linkProblems("CHANGELOG.md", `[a](${REPO}/blob/main/A.md) [b](${REPO}/tree/v1.2.2/test) [c](${REPO}/blob)`, SHIPPED, REPO, "1.2.3")).toStrictEqual([
      `CHANGELOG.md:1: links the repository at main, not at the tag v1.2.3: ${REPO}/blob/main/A.md`,
      `CHANGELOG.md:1: links the repository at v1.2.2, not at the tag v1.2.3: ${REPO}/tree/v1.2.2/test`,
      `CHANGELOG.md:1: links the repository at no revision, not at the tag v1.2.3: ${REPO}/blob`,
    ]);
  });

  it("refuse a reference definition, indented up to three spaces, which they do not read", () => {
    expect(linkProblems("README.md", "[a]: CONTRIBUTING.md\n   [b]: x\n    [c]: code", SHIPPED, REPO, "1.2.3")).toStrictEqual([
      "README.md:1: a reference link, which this check does not read; write it inline: [a]: CONTRIBUTING.md",
      "README.md:2: a reference link, which this check does not read; write it inline:    [b]: x",
    ]);
  });

  it("hold in the README and the changelog the package ships, against its files and its version's tag", () => {
    const sources = filesUnder(fileURLToPath(new URL("../src", import.meta.url)));
    const shipped = expectedFiles(sources);
    const repository = repositoryPage();
    const version = field("version");
    expect([repository, typeof version]).toStrictEqual(["https://github.com/cgXai/machine-gate", "string"]);
    const problems = ["README.md", "CHANGELOG.md"].flatMap((file) =>
      linkProblems(file, readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), shipped, repository, String(version)),
    );
    expect(problems).toStrictEqual([]);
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
