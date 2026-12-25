/**
 * The code points written as `\uXXXX`, as ranges of their first and last: the controls (C0, DEL and C1), which drive a
 * terminal or forge a second line, and the characters that reorder or break a line where text is laid out
 * bidirectionally: the Arabic letter mark, the left-to-right and right-to-left marks, the line and paragraph separators
 * with the embeddings and overrides beside them, and the isolates. Every end of each range, and every neighbor, is a
 * vector of `test/escaped-vectors.json`.
 */
export const ESCAPED_RANGES: readonly (readonly [number, number])[] = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0x61c, 0x61c],
  [0x200e, 0x200f],
  [0x2028, 0x202e],
  [0x2066, 0x2069],
];

/**
 * Untrusted text in a message (another program's error, a file's name): cut to `max` characters (code points, so that
 * a surrogate pair is never split), marked `…` when it was cut, then each code point of `ESCAPED_RANGES` written as
 * `\uXXXX`, so that it can neither drive the terminal, forge a second line nor reorder the line, and the rest kept
 * readable.
 */
export function escaped(text: string, max: number): string {
  const characters = Array.from(text);
  const kept = characters.slice(0, max).map((character) => {
    const code = character.charCodeAt(0);
    return ESCAPED_RANGES.some(([first, last]) => code >= first && code <= last) ? `\\u${code.toString(16).padStart(4, "0")}` : character;
  });
  return `${kept.join("")}${characters.length > max ? "…" : ""}`;
}

/** `value`'s own words, never throwing: an error's message, a string itself, else what `String` gives, else "?". */
export function wordsOf(value: unknown): string {
  try {
    if (value instanceof Error) {
      return value.message;
    }
    return String(value);
  } catch {
    return "?";
  }
}
