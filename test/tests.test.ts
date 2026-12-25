import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { strayTests } from "../gates/tests.ts";

/** The package's root. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("the test files", () => {
  it("refuse a test outside test/ or named otherwise, and a file under test/ no test reaches, helpers of helpers kept", () => {
    const files = new Map([
      ["test/a.test.ts", 'import { m } from "./machine.ts";\n'],
      ["test/machine.ts", 'import { f } from "./deep/fake.ts";\n'],
      ["test/deep/fake.ts", ""],
      ["test/lost.ts", ""],
      ["test/b.spec.ts", ""],
      ["tests/c.test.ts", ""],
      ["src/d.test.ts", ""],
      ["src/e.ts", ""],
      ["test/fixtures/data.json", ""],
      // A program a suite runs by its path is reached, with what it imports; a near miss of that form is not.
      ["test-suite.sh", 'node "${0:A:h}/test/program.ts" "$here/x" 20 &\nnodes test/near.ts\nnode test/near.tsx\n'],
      ["test/program.ts", 'import { s } from "./deep/store.ts";\n'],
      ["test/deep/store.ts", ""],
      ["test/near.ts", ""],
    ]);
    expect(strayTests(files)).toStrictEqual([
      "test/b.spec.ts: a test vitest never runs (it runs test/**/*.test.ts)",
      "tests/c.test.ts: a test vitest never runs (it runs test/**/*.test.ts)",
      "src/d.test.ts: a test vitest never runs (it runs test/**/*.test.ts)",
      "test/lost.ts: neither a test nor a helper a test reaches",
      "test/near.ts: neither a test nor a helper a test reaches",
    ]);
  });

  it("are every test vitest runs, and every helper is reached: the tree", () => {
    const files = new Map(
      readdirSync(ROOT, { recursive: true, encoding: "utf8" })
        .filter((path) => !/^(?:node_modules|coverage|reports|dist|\.stryker-tmp)(?:\/|$)/u.test(path) && /\.(?:[cm]?[jt]sx?|sh)$/u.test(path))
        .map((path) => [path, readFileSync(join(ROOT, path), "utf8")]),
    );
    // The control: the tree holds tests and helpers for the gate to see.
    expect([files.has("test/tests.test.ts"), files.has("test/machine.ts")]).toStrictEqual([true, true]);
    expect(strayTests(files)).toStrictEqual([]);
  });
});
