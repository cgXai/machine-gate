/** The import closure of a module, for the laws that read what the run ships. */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { specifiersOf } from "../gates/names.ts";

/** The sources the run reaches, itself included, however indirectly: path to text. */
export function closure(entry: string): ReadonlyMap<string, string> {
  const seen = new Map<string, string>();
  const walk = (file: string): void => {
    if (seen.has(file)) {
      return;
    }
    const text = readFileSync(file, "utf8");
    seen.set(file, text);
    for (const specifier of specifiersOf(file, text).filter((one) => one.startsWith("."))) {
      walk(resolve(dirname(file), specifier));
    }
  };
  walk(entry);
  return seen;
}
