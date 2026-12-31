/**
 * The law of the proof tools' configurations: Stryker's configuration, vitest's configuration and the package's
 * scripts are each held whole to the values a test writes as literals (`configProblems`), so that no setting can
 * narrow what the tests measure or the mutants reach (a key added such as `ignoreStatic`, a mutator excluded, a
 * threshold lowered, a narrower `include`, a script that runs another configuration) with every check green. A
 * deliberate change of a setting edits the law in the same change.
 */

import { isDeepStrictEqual } from "node:util";

/** What a value is shown as in a problem: its JSON, or `absent` for a key the configuration does not hold. */
function shown(value: unknown): string {
  return value === undefined ? "absent" : JSON.stringify(value);
}

/** Whether `value` is an object whose keys the comparison walks one by one: an object, neither an array nor null. */
function walked(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The differences between `held` and `expected` under the keys `path`, one line each, keys in sorted order. */
function differences(name: string, held: unknown, expected: unknown, path: readonly string[]): readonly string[] {
  if (walked(held) && walked(expected)) {
    const keys = [...new Set([...Object.keys(expected), ...Object.keys(held)])].sort();
    return keys.flatMap((key) => differences(name, held[key], expected[key], [...path, key]));
  }
  if (isDeepStrictEqual(held, expected)) {
    return [];
  }
  return [`${name}: ${path.length === 0 ? "the whole configuration" : path.join(".")}: ${shown(held)}, where the law holds ${shown(expected)}`];
}

/**
 * What differs between the configuration `name` as the tree holds it (`held`) and as the law writes it (`expected`):
 * every key either holds and the other does not, and every value that differs, an array compared whole; one line
 * each, naming the key's path, in sorted order of the keys; empty when they agree.
 */
export function configProblems(name: string, held: unknown, expected: unknown): readonly string[] {
  return differences(name, held, expected, []);
}
