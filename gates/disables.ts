/**
 * The gate of the proofs' bypasses: every comment that turns a mutant or a line off is in one register, with its
 * reason, and in no broader form than one line's named mutators.
 *
 * A comment is read from the TypeScript parser's tree, so that a directive inside a string or a template is no
 * comment and a block comment is one comment whatever its lines. A comment holding one of Stryker's disable or restore
 * directives, or a coverage tool's ignore hint (v8's, c8's, istanbul's), is either the one accepted form (`ACCEPTED`: a
 * line comment alone on its line, next-line, the mutators it names and a reason), or refused: every broader form (`disable all`, a restore, a disable with no `next-line`, a
 * block comment, a coverage ignore) would let the
 * coverage or the mutation score pass with the code it hides unproven. Each accepted comment is listed exactly once,
 * either as an equivalent mutant (no test anywhere can kill it) or as a reviewed bypass (a mutant no test can reach
 * yet, with why), and no entry names a comment that is gone.
 */

import ts from "typescript";

/** One comment that turns a proof off, where it stands and what it says. */
export interface Disable {
  /** The file, as the tree names it. */
  readonly file: string;
  /** Its line, from 1. */
  readonly line: number;
  /** The mutators it names, or `undefined` for a form the gate refuses. */
  readonly mutators: string | undefined;
  /** Its reason, or the whole comment for a form the gate refuses. */
  readonly reason: string;
}

/**
 * The one accepted form: a line comment naming its mutators, then a colon and a reason. Its reason runs to the end of
 * the comment with no end anchor: a line comment holds no line break, so `.*` takes the whole of the rest.
 */
const ACCEPTED = /^\/\/ Stryker disable next-line ([A-Z][A-Za-z]*(?:,[A-Z][A-Za-z]*)*): (\S.*)/u;

/** A comment holding a directive of Stryker (a disable or a restore) or of a coverage tool (an ignore), in any case. */
const NAMES_A_BYPASS = /stryker\s+(?:disable|restore)|\b(?:v8|c8|istanbul)\s+ignore/iu;

/** The comment ranges of `source`, each once, read from the full start and the end of every node of its tree. */
export function commentsOf(source: ts.SourceFile): readonly ts.CommentRange[] {
  const text = source.getFullText();
  const seen = new Map<number, ts.CommentRange>();
  const add = (ranges: readonly ts.CommentRange[] | undefined): void => {
    for (const range of ranges ?? []) {
      seen.set(range.pos, range);
    }
  };
  const visit = (node: ts.Node): void => {
    add(ts.getLeadingCommentRanges(text, node.getFullStart()));
    add(ts.getTrailingCommentRanges(text, node.getEnd()));
    for (const child of node.getChildren(source)) {
      visit(child);
    }
  };
  visit(source);
  return [...seen.values()].sort((one, other) => one.pos - other.pos);
}

/** The comments of `text`, the source of `file`, that turn a proof off, each in its accepted form or refused. */
export function disablesOf(file: string, text: string): readonly Disable[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, undefined, ts.ScriptKind.TS);
  const found: Disable[] = [];
  for (const range of commentsOf(source)) {
    const comment = text.slice(range.pos, range.end);
    if (!NAMES_A_BYPASS.test(comment)) {
      continue;
    }
    const line = source.getLineAndCharacterOfPosition(range.pos).line + 1;
    // `ACCEPTED` opens with `//`, which a block comment never does: it alone tells the line comment apart.
    const accepted = ACCEPTED.test(comment);
    // The accepted form's mutators and reason, as `ACCEPTED` reads them, rewritten out of the comment.
    found.push(accepted ? { file, line, mutators: comment.replace(ACCEPTED, "$1"), reason: comment.replace(ACCEPTED, "$2") } : { file, line, mutators: undefined, reason: comment });
  }
  return found;
}

/** One entry of a register: the file, the mutators and the reason of one accepted comment. */
export interface Entry {
  /** The file the comment stands in, as the tree names it. */
  readonly file: string;
  /** The mutators it names, as the comment lists them; `*` for a whole file left out of the proofs. */
  readonly mutators: string;
  /** Its reason, as the comment writes it. */
  readonly reason: string;
}

/**
 * The entries of the register `name` held as `text`: one per line, `<file>` TAB `<mutators>` TAB `<reason>`, the
 * mutators `*` for a whole file left out of the proofs, blank lines and lines starting with `#` left out; or the first
 * line in any other shape, by its number, refused.
 */
export function registerOf(name: string, text: string): { readonly entries: readonly Entry[] } | { readonly error: string } {
  const entries: Entry[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    if (line.trim() === "" || line.startsWith("#")) {
      continue;
    }
    const [file, mutators, reason, ...rest] = line.split("\t");
    if (file === undefined || mutators === undefined || reason === undefined || rest.length > 0 || file === "" || reason === "" || !/^(?:\*|[A-Z][A-Za-z]*(?:,[A-Z][A-Za-z]*)*)$/u.test(mutators)) {
      return { error: `${name}, line ${String(index + 1)}: not <file> TAB <mutators> TAB <reason>` };
    }
    entries.push({ file, mutators, reason });
  }
  return { entries };
}

/** The key that ties a comment to its entry. */
function keyOf(one: { readonly file: string; readonly mutators: string; readonly reason: string }): string {
  return `${one.file}\t${one.mutators}\t${one.reason}`;
}

/**
 * Whether the comment `one` is listed in `entries`: an entry of its file with its mutators and reason. A comment in a
 * refused form, which names no mutators, is listed nowhere.
 */
export function listedIn(one: Disable, entries: readonly Entry[]): boolean {
  const { mutators } = one;
  return mutators !== undefined && entries.some((entry) => keyOf(entry) === keyOf({ file: one.file, mutators, reason: one.reason }));
}

/**
 * What is wrong between the comments `found` and the two registers: a refused form, a comment listed in neither or in
 * both, an entry listed twice, and an entry no comment answers; each one line, in that order, empty when all agree.
 */
export function problemsOf(found: readonly Disable[], equivalent: readonly Entry[], bypasses: readonly Entry[]): readonly string[] {
  const problems: string[] = [];
  // Each key's entry kept with its count, so that a problem names the entry itself, never the key split back.
  const listed = new Map<string, { readonly entry: Entry; readonly count: number }>();
  for (const entry of [...equivalent, ...bypasses].filter((one) => one.mutators !== "*")) {
    listed.set(keyOf(entry), { entry, count: (listed.get(keyOf(entry))?.count ?? 0) + 1 });
  }
  const answered = new Map<string, number>();
  for (const one of found) {
    if (one.mutators === undefined) {
      problems.push(`${one.file}:${String(one.line)}: a broader form than one line's named mutators: ${JSON.stringify(one.reason.slice(0, 80))}`);
      continue;
    }
    const key = keyOf({ file: one.file, mutators: one.mutators, reason: one.reason });
    answered.set(key, (answered.get(key) ?? 0) + 1);
    if (!listed.has(key)) {
      problems.push(`${one.file}:${String(one.line)}: ${one.mutators} is listed in no register`);
    }
  }
  for (const [key, { entry, count }] of listed) {
    if (count > (answered.get(key) ?? 0)) {
      problems.push(`${entry.file}: ${entry.mutators}: ${count > 1 ? "listed more often than the tree holds it" : "listed, but no comment of the tree says it"}`);
    }
  }
  return problems;
}

/**
 * What is wrong between the scope of the coverage and that of the mutants, and the whole files the bypasses review
 * (`*`): each glob the coverage includes that Stryker's positive globs do not mutate, and the converse, compared as
 * written; each file excluded from one and not the other (the coverage's excluded files against Stryker's negated
 * globs); each excluded file no bypass reviews; and each review of a file nothing excludes; one line each, in that
 * order, empty when all agree. So no source can be measured and not mutated, or mutated and not measured.
 */
export function scopeProblems(coverageInclude: readonly string[], coverageExclude: readonly string[], strykerMutate: readonly string[], bypasses: readonly Entry[]): readonly string[] {
  const reviewed = bypasses.filter((one) => one.mutators === "*").map((one) => one.file);
  const mutated = strykerMutate.filter((glob) => !glob.startsWith("!"));
  const unmutated = strykerMutate.filter((glob) => glob.startsWith("!")).map((glob) => glob.slice(1));
  return [
    ...coverageInclude.filter((glob) => !mutated.includes(glob)).map((glob) => `${glob}: measured but not mutated`),
    ...mutated.filter((glob) => !coverageInclude.includes(glob)).map((glob) => `${glob}: mutated but not measured`),
    ...coverageExclude.filter((file) => !unmutated.includes(file)).map((file) => `${file}: excluded from the coverage but mutated`),
    ...unmutated.filter((file) => !coverageExclude.includes(file)).map((file) => `${file}: excluded from the mutants but measured`),
    ...coverageExclude.filter((file) => !reviewed.includes(file)).map((file) => `${file}: excluded with no reviewed bypass`),
    ...reviewed.filter((file) => !coverageExclude.includes(file)).map((file) => `${file}: reviewed as excluded, but nothing excludes it`),
  ];
}
