import { defineConfig } from "vitest/config";

// 100% everywhere; the entries (src/cli/bin.ts and src/cli/keeper.ts) only wire the real process.
export default defineConfig({
  test: {
    allowOnly: false,
    include: ["test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "gates/**/*.ts"],
      exclude: ["src/cli/bin.ts", "src/cli/keeper.ts"],
      reporter: ["text", "json-summary"],
      thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
    },
  },
});
