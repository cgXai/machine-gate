import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeWhole } from "../src/lock/files.ts";
import { systemError } from "./system-error.ts";

/** The directories made by the tests, removed after each. */
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A fresh directory. */
function fresh(): string {
  const dir = mkdtempSync(join(tmpdir(), "lock-files-"));
  dirs.push(dir);
  return dir;
}

describe("a file written whole", () => {
  it("is renamed over the file, for this user alone, its temporary gone", () => {
    const dir = fresh();
    writeFileSync(join(dir, "mode"), "old\n");
    writeWhole(join(dir, "mode"), "new\n", join(dir, "mode.t1"));
    expect([readFileSync(join(dir, "mode"), "utf8"), statSync(join(dir, "mode")).mode & 0o777, readdirSync(dir)]).toStrictEqual(["new\n", 0o600, ["mode"]]);
  });

  it("leaves the directory as it was when the rename fails, its temporary removed, and throws as the file system says", () => {
    const dir = fresh();
    mkdirSync(join(dir, "taken"));
    writeFileSync(join(dir, "taken", "inside"), "");
    expect(() => {
      writeWhole(join(dir, "taken"), "x\n", join(dir, "taken.t1"));
    }).toThrow(systemError("EISDIR", "rename", join(dir, "taken.t1"), join(dir, "taken")));
    expect(readdirSync(dir)).toStrictEqual(["taken"]);
  });

  it("closes the temporary it wrote, leaving no file open", () => {
    const dir = fresh();
    const open = (): number => readdirSync("/dev/fd").length;
    const before = open();
    writeWhole(join(dir, "mode"), "new\n", join(dir, "mode.t1"));
    writeWhole(join(dir, "mode"), "newer\n", join(dir, "mode.t2"));
    expect([open(), readFileSync(join(dir, "mode"), "utf8")]).toStrictEqual([before, "newer\n"]);
  });

  it("refuses a temporary that is already there, a link included, and removes nothing it did not make", () => {
    const dir = fresh();
    writeFileSync(join(dir, "victim"), "mine");
    symlinkSync(join(dir, "victim"), join(dir, "file.t1"));
    expect(() => {
      writeWhole(join(dir, "file"), "x\n", join(dir, "file.t1"));
    }).toThrow(systemError("EEXIST", "open", join(dir, "file.t1")));
    expect([readdirSync(dir).sort(), readFileSync(join(dir, "victim"), "utf8")]).toStrictEqual([["file.t1", "victim"], "mine"]);
  });
});
