import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closure, hookImports, specifiers } from "../gates/imports.ts";

/** The trees the tests made, removed after each. */
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A tree of the files `files`, by their paths. */
function tree(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "imports-"));
  made.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

describe("a module's imports", () => {
  it("are every import and re-export, type-only ones included, and every dynamic import of a literal, never of a computed name", () => {
    const text = 'import a from "./a.ts";\nimport type { B } from "./b.ts";\nexport { c } from "./c.ts";\nexport * from "./d.ts";\nconst e = await import("./e.ts");\nconst f = await import(name);\nconst g = `./g.ts`;\n// import h from "./h.ts";\n';
    expect(specifiers("m.ts", text)).toStrictEqual(["./a.ts", "./b.ts", "./c.ts", "./d.ts", "./e.ts"]);
  });

  it("reach every module however indirectly, through relative specifiers only, each once, a cycle ended", () => {
    const root = tree({
      "src/entry.ts": 'import "./one.ts";\nimport "node:fs";\nimport "typescript";\n',
      "src/one.ts": 'export * from "./two/two.ts";\n',
      "src/two/two.ts": 'import type { X } from "../one.ts";\nconst three = await import("../three.ts");\n',
      "src/three.ts": "",
      "src/unreached.ts": "",
    });
    expect(closure(join(root, "src"), "entry.ts")).toStrictEqual(["entry.ts", "one.ts", "three.ts", "two/two.ts"]);
  });
});

describe("a hook's type", () => {
  /** A module whose hook type reaches a banned module's type through a local alias and a nested interface. */
  const TEXT = [
    'import type { Deep } from "./banned.ts";',
    'import type { Fine } from "./fine.ts";',
    'import type { Other } from "./other-banned.ts";',
    "type Alias = Inner;",
    "interface Inner { readonly deep: Deep; readonly fine: Fine; readonly self: Alias }",
    "export interface Hooks { readonly sweep: (alias: Alias) => void; readonly keep: Other }",
  ].join("\n");

  it("names each type it takes from a banned module, however deeply through local types, the other members apart", () => {
    expect([hookImports(TEXT, "m.ts", "Hooks", "sweep", ["./banned.ts", "./other-banned.ts"]), hookImports(TEXT, "m.ts", "Hooks", "keep", ["./banned.ts", "./other-banned.ts"]), hookImports(TEXT, "m.ts", "Hooks", "sweep", ["./none.ts"])]).toStrictEqual([
      ["Deep from ./banned.ts"],
      ["Other from ./other-banned.ts"],
      [],
    ]);
  });

  it("reads every name an import binds and every type taken from a module in the type itself", () => {
    const text = [
      'import "./side.ts";',
      'import Def from "./banned.ts";',
      'import * as ns from "./banned.ts";',
      'import { type Fine } from "./fine.ts";',
      'export interface Hooks { readonly a: Def; readonly b: ns.Deep.Deeper; readonly c: import("./banned.ts").T; readonly d: import("./fine.ts").U; readonly e: Fine }',
    ].join("\n");
    expect(["a", "b", "c", "d", "e"].map((member) => hookImports(text, "m.ts", "Hooks", member, ["./banned.ts"]))).toStrictEqual([
      ["Def from ./banned.ts"],
      ["ns from ./banned.ts"],
      ['import("./banned.ts").T from ./banned.ts'],
      [],
      [],
    ]);
  });

  it("refuses a member or an owner that is not there, and an owner that is no interface, never reading them as clean", () => {
    expect([hookImports(TEXT, "m.ts", "Hooks", "renamed", ["./banned.ts"]), hookImports(TEXT, "m.ts", "Missing", "sweep", ["./banned.ts"]), hookImports(TEXT, "m.ts", "Alias", "sweep", ["./banned.ts"])]).toStrictEqual([
      ["no renamed member in Hooks"],
      ["no sweep member in Missing"],
      ["no sweep member in Alias"],
    ]);
  });
});
