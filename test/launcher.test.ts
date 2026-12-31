/**
 * The launcher, `machine-gate`, run by `sh` as an installed package or a clone runs it: it refuses a missing or old Node,
 * or one whose version it cannot read, with one line and exit 2, the command not run, and otherwise runs the entry with its own path and the arguments
 * unchanged: the TypeScript entry in a clone, the built one in a package, through any chain of symbolic links. Each
 * test runs under macOS's `/bin/sh` (bash in its POSIX mode) and under `/bin/dash`, the strict POSIX shell Debian's
 * and Ubuntu's `sh` is, so that the launcher holds to what POSIX sh gives on every machine that runs it.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/** The launcher of this tree. */
const LAUNCHER = join(dirname(fileURLToPath(import.meta.url)), "..", "machine-gate");

/** The directories the tests made, removed after each. */
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A fresh directory, its links resolved. */
function scratch(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "launcher-")));
  made.push(dir);
  return dir;
}

/**
 * A copy of the launcher in a fresh package directory, holding the clone's entry when `clone` and only the built one
 * otherwise, and a `node` in a directory of its own whose `--version` prints exactly `version` (no line break added,
 * so that an empty one prints nothing) and which otherwise prints the arguments it was given, one per line.
 */
function packageWith(clone: boolean, version: string): { readonly root: string; readonly launcher: string; readonly bin: string } {
  const root = scratch();
  const launcher = join(root, "machine-gate");
  copyFileSync(LAUNCHER, launcher);
  chmodSync(launcher, 0o755);
  mkdirSync(join(root, clone ? "src" : "dist", "cli"), { recursive: true });
  writeFileSync(join(root, clone ? "src/cli/bin.ts" : "dist/cli/bin.js"), "");
  const bin = join(root, "fake-bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "version"), version);
  writeFileSync(join(bin, "node"), `#!/bin/sh\nif [ "$1" = --version ]; then cat "${bin}/version"; exit 0; fi\nfor a in "$@"; do echo "arg:$a"; done\n`);
  chmodSync(join(bin, "node"), 0o755);
  return { root, launcher, bin };
}

/** The shells each test runs the launcher under: macOS's own `sh`, and dash, a strict POSIX shell. */
const SHELLS = ["/bin/sh", "/bin/dash"] as const;

/** Runs `launcher` with `args` by the shell `shell`, `PATH` set to `path`; its code, stdout and stderr. */
function launch(shell: string, launcher: string, args: readonly string[], path: string): { readonly code: number | null; readonly out: string; readonly err: string } {
  const ran = spawnSync(shell, [launcher, ...args], { env: { PATH: path }, encoding: "utf8" });
  return { code: ran.status, out: ran.stdout, err: ran.stderr };
}

describe("the shells the launcher is run under", () => {
  it("are two shells, dash no bash: the emulation of a strict sh is in force", () => {
    const probe = (shell: string): string => spawnSync(shell, ["-c", 'printf %s "${BASH_VERSION:-none}"'], { env: {}, encoding: "utf8" }).stdout;
    expect([probe("/bin/dash"), probe("/bin/sh") === "none"]).toStrictEqual(["none", false]);
  });
});

describe.each(SHELLS)("the launcher under %s", (shell) => {
  it("runs the clone's TypeScript entry with its own path and the arguments unchanged", () => {
    const { root, launcher, bin } = packageWith(true, "v22.18.0");
    expect(launch(shell, launcher, ["--light", "a b", ""], `${bin}:/usr/bin:/bin`)).toStrictEqual({ code: 0, out: `arg:${root}/src/cli/bin.ts\narg:${launcher}\narg:--light\narg:a b\narg:\n`, err: "" });
  });

  it("runs the built entry in a package, which holds no TypeScript entry", () => {
    const { root, launcher, bin } = packageWith(false, "v23.6.0");
    expect(launch(shell, launcher, ["true"], `${bin}:/usr/bin:/bin`)).toStrictEqual({ code: 0, out: `arg:${root}/dist/cli/bin.js\narg:${launcher}\narg:true\n`, err: "" });
  });

  it("finds its entry through a chain of links, relative and absolute, as npm's bin directory links it", () => {
    const { root, bin } = packageWith(false, "v22.18.0");
    const links = scratch();
    symlinkSync(join(root, "machine-gate"), join(links, "absolute"));
    mkdirSync(join(links, "bin"));
    symlinkSync("../absolute", join(links, "bin", "machine-gate"));
    const called = join(links, "bin", "machine-gate");
    expect(launch(shell, called, ["x"], `${bin}:/usr/bin:/bin`)).toStrictEqual({ code: 0, out: `arg:${root}/dist/cli/bin.js\narg:${called}\narg:x\n`, err: "" });
  });

  // One test per version, each a start of the launcher, so that no test's time grows with the table.
  // Below 22.18, at its edge and below; and on the 23 line, which strips types by default only from 23.6.0
  // (https://nodejs.org/en/blog/release/v23.6.0), its first release and the last before that edge.
  it.each(["v22.17.9", "v21.99.0", "v0.0.0", "v22.0.0-nightly2025", "v23.0.0", "v23.5.9"])("refuses a Node older than it runs on, at each edge and below, naming the version it read (%j), and exit 2, the command not run", (version) => {
    const { launcher, bin } = packageWith(true, version);
    expect(launch(shell, launcher, ["x"], `${bin}:/usr/bin:/bin`)).toStrictEqual({ code: 2, out: "", err: `error: machine-gate: node ${version} is older than it runs on: 22.18 or later, 23.6 or later on the 23 line; the command was not run\n` });
  });

  // At the edge, above it, a major of three digits (which a comparison of text would put under 22), the longest version
  // it reads (40 characters), and trailing line breaks, which a command's output drops.
  it.each(["v22.18.0", "v22.100.0", "v23.6.0", "v23.10.0", "v24.0.0", "v26.15.1", "v100.0.0", `v22.18.0-${"a".repeat(31)}`, "v22.18.0\n\n"])("runs under a Node of 22.18 or later, 23.6 or later on the 23 line (%j), its numbers compared as numbers", (version) => {
    const { root, launcher, bin } = packageWith(false, version);
    expect(launch(shell, launcher, ["x"], `${bin}:/usr/bin:/bin`)).toStrictEqual({ code: 0, out: `arg:${root}/dist/cli/bin.js\narg:${launcher}\narg:x\n`, err: "" });
  });

  /** The line of a Node whose version the launcher cannot read: it quotes none of what the Node printed. */
  const UNREAD = "error: machine-gate: cannot read the version node gives, and it needs Node 22.18 or later, 23.6 or later on the 23 line; the command was not run\n";

  // Nothing, a line break alone, no version, one without its `v` or its patch, a field that is no number, a trailing
  // blank, one character past the longest, a control sequence, a second line, a carriage return, a forged second line.
  it.each([
    "",
    "\n",
    "garbled",
    "22.18.0",
    "v22.18",
    "v22.x.0",
    "v23-nightly",
    "v22.18.0 ",
    `v22.18.0-${"a".repeat(32)}`,
    "v22.18.0\u001b[2J",
    "v22.18.0\nv22.18.0",
    "v22.18.0\r",
    "v99.0.0\nerror: forged",
  ])("refuses a Node whose version it cannot read (%j), quoting none of it, and exit 2, the command not run", (version) => {
    const { launcher, bin } = packageWith(true, version);
    expect(launch(shell, launcher, ["x"], `${bin}:/usr/bin:/bin`)).toStrictEqual({ code: 2, out: "", err: UNREAD });
  });

  it.each(["", "garbled"])("refuses a Node whose version it cannot read (%j) from an installed package too, the entry's kind aside", (version) => {
    const { launcher, bin } = packageWith(false, version);
    expect(launch(shell, launcher, ["x"], `${bin}:/usr/bin:/bin`)).toStrictEqual({ code: 2, out: "", err: UNREAD });
  });

  it("refuses with no Node on the path, with a line of its own naming the Node it needs, and exit 2, the command not run", () => {
    const { launcher } = packageWith(true, "v22.18.0");
    expect(launch(shell, launcher, ["x"], "/usr/bin:/bin")).toStrictEqual({ code: 2, out: "", err: "error: machine-gate: no node on PATH, and it needs Node 22.18 or later, 23.6 or later on the 23 line; the command was not run\n" });
  });
});
