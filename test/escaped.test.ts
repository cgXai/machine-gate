import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ESCAPED_RANGES, escaped, wordsOf } from "../src/escaped.ts";

/** The vectors file, as its test reads it: two lists of single code points. */
interface Vectors {
  /** The code points written as `\uXXXX`. */
  readonly escaped: readonly string[];
  /** The code points kept as they are. */
  readonly kept: readonly string[];
}

/** Whether `value` is a list of strings, each one code point. */
function codePoints(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === "string" && Array.from(item).length === 1);
}

/**
 * The vectors of `test/escaped-vectors.json`, refused unless they have exactly its shape.
 * @throws {Error} the file not holding two lists of code points.
 */
function vectors(): Vectors {
  const parsed: unknown = JSON.parse(readFileSync(join(import.meta.dirname, "escaped-vectors.json"), "utf8"));
  if (typeof parsed !== "object" || parsed === null || !("escaped" in parsed) || !("kept" in parsed) || !codePoints(parsed.escaped) || !codePoints(parsed.kept)) {
    throw new Error("test/escaped-vectors.json: not two lists of code points");
  }
  return { escaped: parsed.escaped, kept: parsed.kept };
}

describe("escaped", () => {
  it("keeps printable text, quotes and backslashes as they are", () => {
    expect(escaped(`ps: "x" \\ é ✓ ~`, 100)).toBe(`ps: "x" \\ é ✓ ~`);
  });
  it("writes every control character as \\uXXXX: C0, DEL and C1, at both ends of each range", () => {
    expect(escaped("a\u0000b\nc\r\u001b[2J\u001f d\u007f\u0080\u009f ", 100)).toBe("a\\u0000b\\u000ac\\u000d\\u001b[2J\\u001f d\\u007f\\u0080\\u009f ");
  });
  it("cuts to max characters before escaping, so an escape is never cut in half, and marks a text it cut", () => {
    expect(escaped("abc\ndef", 4)).toBe("abc\\u000a…");
    expect(escaped("abc\ndef", 3)).toBe("abc…");
    expect(escaped("abc", 3)).toBe("abc");
    expect(escaped("", 3)).toBe("");
  });
  it("writes each code point of its vectors as \\uXXXX, and keeps each neighbor, one by one and all at once", () => {
    const { escaped: written, kept } = vectors();
    const hex = (character: string): string => `\\u${(character.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`;
    expect([written.map((character) => escaped(`a${character}b`, 10)), kept.map((character) => escaped(character, 10)), escaped(written.join(""), 100)]).toStrictEqual([
      written.map((character) => `a${hex(character)}b`),
      kept,
      written.map(hex).join(""),
    ]);
  });

  it("has a vector at each end of every range it escapes, and one for each neighbor, so that a range added has its vectors", () => {
    const { escaped: written, kept } = vectors();
    const codes = (list: readonly string[]): number[] => list.map((character) => character.codePointAt(0) ?? -1);
    expect([
      ESCAPED_RANGES.flatMap(([first, last]) => [first, last]).filter((code) => !codes(written).includes(code)),
      ESCAPED_RANGES.flatMap(([first, last]) => [first - 1, last + 1]).filter((code) => code >= 0x20 && !codes(kept).includes(code) && !codes(written).includes(code)),
    ]).toStrictEqual([[], []]);
  });

  it("cuts by characters, never inside a surrogate pair", () => {
    expect([escaped("a\u{1f600}b", 2), escaped("\u{1f600}\u{1f600}", 1)]).toStrictEqual(["a\u{1f600}…", "\u{1f600}…"]);
  });
});

describe("an error's words", () => {
  it("are its message, a value's own text, or ? for one whose text throws, never throwing", () => {
    const throwing = {
      toString(): string {
        throw new Error("no text");
      },
    };
    expect([wordsOf(new Error("disk full")), wordsOf("EIO"), wordsOf(42), wordsOf(undefined), wordsOf(throwing)]).toStrictEqual(["disk full", "EIO", "42", "undefined", "?"]);
  });
});
