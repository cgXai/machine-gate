/**
 * Words of a command line shown in a message: the lock's entry as a hint names it, and the words a user gave, so that a
 * hint runs as written and no word given can break the line.
 */

import { escaped } from "../escaped.ts";

/** How much of a word a message shows, in characters: our choice, a long path's worth. */
export const WORD_SHOWN = 300;

/**
 * `script` (the lock's entry as it was run) as one shell word: as it is when it holds only characters no shell reads
 * apart, single-quoted otherwise, each of its own single quotes written `'\''`, so that a hint naming it runs as written.
 */
export function shellWord(script: string): string {
  return /^[\w./,:+@%-]+$/u.test(script) ? script : `'${script.replaceAll("'", "'\\''")}'`;
}

/**
 * `script` as a hint shows it: one shell word (`shellWord`), then escaped and cut at `WORD_SHOWN` (`escaped`), so that
 * a control character in it can break no line; such a word, escaped, no longer runs as written, which only a path
 * holding a control character meets.
 */
export function scriptShown(script: string): string {
  return escaped(shellWord(script), WORD_SHOWN);
}

/**
 * The one form of a usage error under the settings' name `tool`: what is wrong, then where the usage is, as the hint
 * `(see: <script> --help)` that runs as written, `script` as `scriptShown` gives it.
 */
export function usageError(tool: string, reason: string, script: string): string {
  return `error: ${tool}: ${reason} (see: ${script} --help)`;
}

/**
 * The one form of a refusal the machine or its files cause (a store, a lock's directory, a place, the waiting room, a
 * disturbers file naming the lock's own process) under the settings' name `tool`: what is wrong, and no hint, since
 * the usage `--help` prints says nothing of them and no command a hint could name is safe for each.
 */
export function refusalLine(tool: string, reason: string): string {
  return `error: ${tool}: ${reason}`;
}

/**
 * A command line as a hint shows it: each word one shell word (`shellWord`), the line escaped and cut at `WORD_SHOWN`,
 * so that the hint runs as written unless a word holds a control character or the line is longer than that.
 */
export function commandShown(words: readonly string[]): string {
  return escaped(words.map((word) => shellWord(word)).join(" "), WORD_SHOWN);
}

/**
 * A command line the user gave, as the hint that reruns it shows it: whole, each word one shell word (`shellWord`), the
 * line escaped, while it is at most `WORD_SHOWN` characters before escaping; past that, never cut (a cut command would
 * run as another), but the entry's usage, `<script> --help`, `script` as `scriptShown` gives it.
 */
export function rerunShown(words: readonly string[], script: string): string {
  const line = words.map((word) => shellWord(word)).join(" ");
  return Array.from(line).length <= WORD_SHOWN ? escaped(line, WORD_SHOWN) : `${script} --help`;
}

/** A word the user gave (an option, a class), as an error quotes it: escaped and cut at 40 characters. */
export function wordShown(word: string): string {
  return escaped(word, 40);
}

/** A code span of Markdown: what a page shows as typed, entities included. */
const CODE_SPAN = /(`[^`]*`)/u;

/**
 * `text` as Markdown prose shows it: `&`, `<` and `>` written as entities outside code spans, so that a page renders
 * `<name>` rather than dropping it as a tag; a code span is left as written, since a page shows entities in it as
 * typed. The README's blocks written from the code go through it.
 */
export function markdownProse(text: string): string {
  return text
    .split(CODE_SPAN)
    .map((part, at) => (at % 2 === 1 ? part : part.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")))
    .join("");
}
