/**
 * The gate of what the shipped comments name: a module a comment names (`name.ts`) is a module of the tree, and an
 * option it names (`--name`) is one the usage prints, so that no comment describes a module or an option the
 * package does not hold. Comments are read from the TypeScript parser's tree (`commentsOf`), and the modules a file
 * reaches from its imports, read the same way.
 */

import ts from "typescript";
import { commentsOf } from "./disables.ts";

/** A module named in prose: a file name ending in `.ts`, with no directory, as a comment names a sibling. */
const MODULE = /(?<![\w./-])([a-z][\w-]*\.ts)(?![\w.])/gu;

/** An option named in prose: two dashes then a lower-case word, not part of a longer word or path. */
const OPTION = /(?<![\w-])(--[a-z][a-z-]*[a-z])(?![\w-])/gu;

/** The text of every comment of `text`, the source of `file`. */
export function commentTexts(file: string, text: string): readonly string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, undefined, ts.ScriptKind.TS);
  return commentsOf(source).map((range) => text.slice(range.pos, range.end));
}

/** The modules and the options the comments of `text` name, each once, in their order. */
export function namedIn(file: string, text: string): { readonly modules: readonly string[]; readonly options: readonly string[] } {
  const comments = commentTexts(file, text);
  return {
    // Matched in each comment apart, so that no match spans two; each pattern's match is its name whole: its
    // lookarounds take no character.
    modules: [...new Set(comments.flatMap((comment) => [...comment.matchAll(MODULE)].map((found) => found[0])))],
    options: [...new Set(comments.flatMap((comment) => [...comment.matchAll(OPTION)].map((found) => found[0])))],
  };
}

/**
 * The module specifiers `text`, the source of `file`, names: its imports and re-exports, type-only ones included, and
 * its dynamic imports of a string.
 */
export function specifiersOf(file: string, text: string): readonly string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, undefined, ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments;
      if (argument !== undefined && ts.isStringLiteral(argument)) {
        found.push(argument.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * What the comments of the files `texts` (path to source) name that is not there: a module that is no file of
 * `modules` (their base names), an option the `usage` does not print; one line each, by file, empty when all agree.
 */
export function unnamedProblems(texts: ReadonlyMap<string, string>, modules: readonly string[], usage: string): readonly string[] {
  const printed = new Set([...usage.matchAll(OPTION)].map((found) => found[0]));
  return [...texts].flatMap(([file, text]) => {
    const named = namedIn(file, text);
    return [
      ...named.modules.filter((one) => !modules.includes(one)).map((one) => `${file}: names the module ${one}, which the tree does not hold`),
      ...named.options.filter((one) => !printed.has(one)).map((one) => `${file}: names the option ${one}, which the usage does not print`),
    ];
  });
}

/** The names `text`, the source of `file`, exports by a declaration: functions, classes, constants, types and interfaces. */
export function exportsOf(file: string, text: string): readonly string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, undefined, ts.ScriptKind.TS);
  const names: string[] = [];
  for (const statement of source.statements) {
    const exported = ts.canHaveModifiers(statement) && (ts.getModifiers(statement) ?? []).some((one) => one.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) {
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      names.push(...statement.declarationList.declarations.flatMap((one) => boundNames(one.name)));
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) && statement.name !== undefined) {
      names.push(statement.name.text);
    }
  }
  return names;
}

/** How often each identifier stands in `text`, the source of `file`, outside its comments and strings. */
export function identifiersOf(file: string, text: string): readonly string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, undefined, ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      found.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The names a declaration binds: its identifier, or each name of a destructuring, however nested, holes skipped. */
function boundNames(name: ts.BindingName): string[] {
  return ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : boundNames(element.name)));
}

/**
 * The exports of the files `texts` (path to source) that nothing uses: no other of them nor any of `readers` names
 * it, and its own file names it only where it declares it; machinery only a test reaches, one `<file>: <name>` each.
 */
export function unreadExports(texts: ReadonlyMap<string, string>, readers: ReadonlyMap<string, string>): readonly string[] {
  const named = [...texts, ...readers].map(([file, text]) => ({ file, identifiers: identifiersOf(file, text) }));
  return [...texts].flatMap(([file, text]) => {
    const own = identifiersOf(file, text);
    return exportsOf(file, text)
      .filter((name) => own.filter((one) => one === name).length < 2 && !named.some((other) => other.file !== file && other.identifiers.includes(name)))
      .map((name) => `${file}: ${name}`);
  });
}
