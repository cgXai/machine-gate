import { describe, expect, it } from "vitest";
import { markdownProse, rerunShown, scriptShown, shellWord, WORD_SHOWN, wordShown } from "../src/lock/words.ts";

describe("a command line's words in a message", () => {
  it("keeps a plain entry as it is and single-quotes any other, its own quotes written '\\''", () => {
    expect(["machine-gate", "/opt/m-g/bin/run.sh", "a,b:c+d@e%f", "/my tools/run", "it's", "$HOME", ""].map(shellWord)).toStrictEqual([
      "machine-gate",
      "/opt/m-g/bin/run.sh",
      "a,b:c+d@e%f",
      "'/my tools/run'",
      "'it'\\''s'",
      "'$HOME'",
      "''",
    ]);
  });

  it("shows the entry quoted, then escaped and cut at WORD_SHOWN, and a given word escaped and cut at 40", () => {
    expect(WORD_SHOWN).toBe(300);
    expect([scriptShown("/a b\u001b"), scriptShown(`/${"d".repeat(400)}`), wordShown(`\u202e${"w".repeat(50)}`), wordShown("ok")]).toStrictEqual([
      "'/a b\\u001b'",
      `/${"d".repeat(299)}…`,
      `\\u202e${"w".repeat(39)}…`,
      "ok",
    ]);
  });
});

describe("the hint that reruns a command", () => {
  it("shows the command whole at 300 characters, counted by code point, and past them the entry's usage, never a cut command", () => {
    expect(WORD_SHOWN).toBe(300);
    const at = ["x", "a".repeat(298)];
    const past = ["x", "a".repeat(299)];
    expect([rerunShown(at, "p"), rerunShown(past, "p"), rerunShown(["x", "\u{1f600}".repeat(296)], "p"), rerunShown(["x", "\u{1f600}".repeat(297)], "p")]).toStrictEqual([
      `x ${"a".repeat(298)}`,
      "p --help",
      // A word not of the plain letters is quoted: 296 code points and two quotes after "x " are 300.
      `x '${"\u{1f600}".repeat(296)}'`,
      "p --help",
    ]);
  });

  it("counts the quotes its words take, and escapes a control character within the bound", () => {
    // A word with a space takes two quotes: 296 letters and a space are 299 characters quoted, one past the bound.
    expect([rerunShown(["x", `${"a".repeat(294)} b`], "p"), rerunShown(["x", `${"a".repeat(295)} b`], "p"), rerunShown(["x", "a\u001bb"], "'/my tools/p' ")]).toStrictEqual([
      `x '${"a".repeat(294)} b'`,
      "p --help",
      "x 'a\\u001bb'",
    ]);
  });
});

describe("markdownProse", () => {
  it("writes <, > and & as entities outside code spans, and leaves code spans as written, since a page shows entities in them as typed", () => {
    expect([
      markdownProse("a mode tolerates an app (tolerate = <name>) & more"),
      markdownProse("`<prefix>LOCK` beside <x> and `a & b` -> c"),
      markdownProse("an unclosed ` keeps <y>"),
      markdownProse(""),
    ]).toStrictEqual([
      "a mode tolerates an app (tolerate = &lt;name&gt;) &amp; more",
      "`<prefix>LOCK` beside &lt;x&gt; and `a & b` -&gt; c",
      "an unclosed ` keeps &lt;y&gt;",
      "",
    ]);
  });
});
