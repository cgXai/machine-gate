/**
 * The gates of what a module imports, read from the TypeScript compiler's own parse of each module: the modules a file
 * reaches, however indirectly (`closure`), and the names a hook's type takes from banned modules (`hookImports`), so
 * that the run is proven to reach no module of a policy but through its hooks.
 */

import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

/**
 * The module specifiers the source `text` of `file` names, as the TypeScript compiler parses it: its imports and
 * re-exports, type-only ones included, and its dynamic imports of a string literal.
 */
export function specifiers(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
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
 * The modules `entry` (a path under `root`) imports, itself included, however indirectly, through relative specifiers
 * only, by their paths relative to `root`, sorted; each module read once, so that a cycle ends.
 */
export function closure(root: string, entry: string): string[] {
  const seen = new Set<string>();
  const walk = (file: string): void => {
    if (seen.has(file)) {
      return;
    }
    seen.add(file);
    for (const specifier of specifiers(file, readFileSync(file, "utf8")).filter((one) => one.startsWith("."))) {
      walk(resolve(dirname(file), specifier));
    }
  };
  walk(join(root, entry));
  return [...seen].map((file) => relative(root, file)).sort();
}

/**
 * The names the member `member` of the interface `owner` reads in the module text `text` (named `file`), however deeply
 * through the module's own interfaces and types, that the module imports from one of `banned`, each as
 * `<name> from <module>`, sorted; the one line `no <member> member in <owner>` when there is no such member, so that a
 * rename is refused, never read as a type that names nothing.
 */
export function hookImports(text: string, file: string, owner: string, member: string, banned: readonly string[]): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const imported = new Map<string, string>();
  const declared = new Map<string, ts.Node>();
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      // Every name the import binds: its default, its namespace (read at the left of a qualified type) and each named one.
      const clause = statement.importClause;
      const bindings = clause?.namedBindings;
      const bound = [...(clause?.name === undefined ? [] : [clause.name]), ...(bindings === undefined ? [] : ts.isNamespaceImport(bindings) ? [bindings.name] : bindings.elements.map((element) => element.name))];
      for (const name of bound) {
        imported.set(name.text, statement.moduleSpecifier.text);
      }
    }
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
      declared.set(statement.name.text, statement);
    }
  }
  const hooks = declared.get(owner);
  const found = hooks !== undefined && ts.isInterfaceDeclaration(hooks) ? hooks.members.find((one) => one.name !== undefined && ts.isIdentifier(one.name) && one.name.text === member) : undefined;
  if (found === undefined) {
    return [`no ${member} member in ${owner}`];
  }
  const names = new Set<string>();
  const seen = new Set<string>();
  const visit = (node: ts.Node): void => {
    // A type taken from a module in the type itself, `import("<module>").T`, named by its module.
    if (ts.isImportTypeNode(node)) {
      // Its argument is the module's quoted name.
      const from = node.argument.getText(source).slice(1, -1);
      if (banned.includes(from)) {
        names.add(`${node.getText(source)} from ${from}`);
      }
    }
    if (ts.isTypeReferenceNode(node)) {
      // A qualified name, `ns.T`, is read by its namespace, the name an import binds.
      const name = leftmost(node.typeName);
      const from = imported.get(name);
      if (from !== undefined && banned.includes(from)) {
        names.add(`${name} from ${from}`);
      }
      const local = declared.get(name);
      if (local !== undefined && !seen.has(name)) {
        seen.add(name);
        visit(local);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(found);
  return [...names].sort();
}

/** The leftmost name of a type's name: itself, or the namespace a qualified name starts with. */
function leftmost(name: ts.EntityName): string {
  return ts.isIdentifier(name) ? name.text : leftmost(name.left);
}
