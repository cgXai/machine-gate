/**
 * The gate of the words the public text refuses (`REFUSED`): words that would tell of machinery or a history outside
 * this repository, which a reader of the package or the repository cannot see. In a TypeScript file it reads the
 * comments and the string and template literals, from the TypeScript parser's tree (`commentsOf`), never the code, so
 * that a keyword spelled the same is no finding; any other file it reads whole. A word wrapped across the lines of a
 * comment, of a run of line comments on lines that follow one another, or of a paragraph is read whole: each line
 * break, with the spaces and the comment leader (`*` or `//`) that open the next line, reads as one space. It guards
 * against the common, honest forms only: a word split across two literals joined by code is not read, and a phrase
 * that tells of the same things in other words is left to review.
 */

import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { commentsOf } from "./disables.ts";

/**
 * The refused words, each whole and in any case; the words of a phrase apart by spaces or by a line break (`BREAK`'s
 * form, spelled out in the pattern).
 */
export const REFUSED: readonly RegExp[] = [/\bprivate\b/giu, /\bthe(?:[ \t]*\r?\n[ \t]*(?:(?:\*(?!\/)|\/\/)[ \t]*)?|[ \t]+)series\b/giu];

/** A line break, the spaces around it and the comment leader that may open the next line: one space once read. */
const BREAK = /[ \t]*\r?\n[ \t]*(?:(?:\*(?!\/)|\/\/)[ \t]*)?/gu;

/** A piece of text a file holds and the line it starts on, counted from 1. */
interface Piece {
  /** The piece's text, as the file holds it. */
  readonly text: string;
  /** The line it starts on. */
  readonly line: number;
}

/** The pieces of `text`, the source of `file`, the gate reads: its comments and its literals' texts, in order. */
export function piecesOf(file: string, text: string): readonly Piece[] {
  if (!file.endsWith(".ts")) {
    return [{ text, line: 1 }];
  }
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, undefined, ts.ScriptKind.TS);
  const lineOf = (position: number): number => source.getLineAndCharacterOfPosition(position).line + 1;
  // A run of line comments on lines that follow one another is one piece, as a comment block reads.
  const blocks: { pos: number; end: number }[] = [];
  for (const range of commentsOf(source)) {
    const last = blocks.at(-1);
    const line = range.kind === ts.SyntaxKind.SingleLineCommentTrivia;
    if (last !== undefined && line && text.startsWith("//", last.pos) && /^[ \t]*\r?\n[ \t]*$/u.test(text.slice(last.end, range.pos))) {
      last.end = range.end;
    } else {
      blocks.push({ pos: range.pos, end: range.end });
    }
  }
  const pieces = blocks.map((block) => ({ text: text.slice(block.pos, block.end), line: lineOf(block.pos) }));
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      pieces.push({ text: node.text, line: lineOf(node.getStart(source)) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return pieces.sort((one, other) => one.line - other.line);
}

/**
 * Every refused word the files `texts` (path to text) hold, one `<file>:<line>: holds "<word>"` each, the line the
 * word opens on and the word as written, a line break inside it read as one space; by file in the map's order, then by
 * piece, then by place in the piece; empty when none holds one.
 */
export function wordProblems(texts: ReadonlyMap<string, string>): readonly string[] {
  return [...texts].flatMap(([file, text]) =>
    piecesOf(file, text).flatMap((piece) =>
      REFUSED.flatMap((word) => [...piece.text.matchAll(word)])
        .sort((one, other) => one.index - other.index)
        .map((found) => {
          const line = piece.line + piece.text.slice(0, found.index).split("\n").length - 1;
          return `${file}:${String(line)}: holds "${found[0].replace(BREAK, " ")}"`;
        }),
    ),
  );
}

/**
 * The files under `root`, by their paths relative to it, sorted: a walk that never enters a folder whose path `skipped`
 * matches (an install, a build, a report), so that its cost is the tree's own files, whatever is installed; a link is
 * read as what it points at, a file kept, a folder never entered.
 */
export function treeFiles(root: string, skipped: RegExp): readonly string[] {
  const found: string[] = [];
  const walk = (folder: string): void => {
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
      if (skipped.test(path)) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(path);
      } else if (entry.isFile() || (entry.isSymbolicLink() && statSync(join(root, path), { throwIfNoEntry: false })?.isFile() === true)) {
        found.push(path);
      }
    }
  };
  walk("");
  return found.sort();
}
