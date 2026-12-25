import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { homedir } from "node:os";
import { KEYS } from "../src/lock/settings.ts";
import { leaked, REAL_LOCKS, realDir, shut, tidy } from "./machine.ts";

describe("the tests' scratch discipline", () => {
  it("reports a real lock a test made, never one that was there before the tests", () => {
    const at = realDir("leak-");
    const made = join(at, "made");
    const before = join(at, "before");
    mkdirSync(before);
    const was = new Set([before]);
    // The control first: nothing reported while nothing is made.
    expect(leaked([made, before], was)).toStrictEqual([]);
    mkdirSync(made);
    expect(leaked([made, before], was)).toStrictEqual([made]);
  });

  it("guards the tool's default store under the real home, which holds its default lock", () => {
    expect(REAL_LOCKS).toStrictEqual([join(homedir(), ".local", "state", "machine-gate")]);
    expect(KEYS.lock.fallback.startsWith(`${KEYS.state_dir.fallback}/`)).toBe(true);
  });

  it("removes every directory and gives back every mode past a failure, and reports each failure in order", () => {
    const done: string[] = [];
    const problems = tidy([["/a", 0o600], ["/b", 0o700]], ["/x", "/y", "/z"], {
      exists: (path) => path !== "/gone",
      chmod: (path, mode) => {
        if (path === "/b") {
          throw new Error("EPERM b");
        }
        done.push(`chmod ${path} ${mode.toString(8)}`);
      },
      remove: (dir) => {
        if (dir === "/x") {
          throw new Error("EBUSY x");
        }
        done.push(`rm ${dir}`);
      },
    });
    expect([done, problems]).toStrictEqual([
      ["chmod /a 600", "rm /y", "rm /z"],
      ["mode of /b: EPERM b", "removal of /x: EBUSY x"],
    ]);
  });

  it("leaves a shut path that is gone, and reports nothing when all goes well", () => {
    const done: string[] = [];
    const problems = tidy([["/gone", 0o600]], ["/x"], {
      exists: (path) => path !== "/gone",
      chmod: (path) => {
        done.push(`chmod ${path}`);
      },
      remove: (dir) => {
        done.push(`rm ${dir}`);
      },
    });
    expect([done, problems]).toStrictEqual([["rm /x"], []]);
  });

  it("shuts a path to the mode it is given, which the scratch removal after the test gives back first", () => {
    const at = realDir("shut-");
    writeFileSync(join(at, "f"), "x", { mode: 0o640 });
    shut(join(at, "f"), 0o000);
    expect([statSync(join(at, "f")).mode & 0o777, existsSync(join(at, "f"))]).toStrictEqual([0o000, true]);
  });
});
