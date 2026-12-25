import { chmodSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { getSystemErrorMap } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { KNOWN, systemError } from "./system-error.ts";

/** The directories made by the tests, removed after each, whatever it asserted: their files opened again first. */
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    chmodSync(join(dir, "closed"), 0o600);
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("systemError", () => {
  it("is the error Node throws, whole, for each code the tests meet", () => {
    const dir = mkdtempSync(join(tmpdir(), "system-error-"));
    dirs.push(dir);
    const closed = join(dir, "closed");
    writeFileSync(closed, "x");
    chmodSync(closed, 0o000);
    expect(() => readFileSync(closed)).toThrow(systemError("EACCES", "open", closed));
    mkdirSync(join(dir, "taken"));
    writeFileSync(join(dir, "file"), "x");
    expect(() => {
      renameSync(join(dir, "file"), join(dir, "taken"));
    }).toThrow(systemError("EISDIR", "rename", join(dir, "file"), join(dir, "taken")));
    expect(() => {
      writeFileSync(join(dir, "file"), "y", { flag: "wx" });
    }).toThrow(systemError("EEXIST", "open", join(dir, "file")));
  });

  it("names no path for a call on an open file, as Node's own error, its fields included", () => {
    const dir = mkdtempSync(join(tmpdir(), "system-error-"));
    dirs.push(dir);
    writeFileSync(join(dir, "closed"), "x");
    const fd = openSync(join(dir, "closed"), "r");
    /** The error `act` throws, as its fields: the fake's and Node's compared whole, not by message alone. */
    const fields = (error: unknown): unknown => (error instanceof Error ? Object.fromEntries([...Object.entries(error), ["message", error.message]]) : error);
    let thrown: unknown;
    try {
      writeSync(fd, "y");
    } catch (error: unknown) {
      thrown = error;
    } finally {
      closeSync(fd);
    }
    expect(fields(thrown)).toStrictEqual(fields(systemError("EBADF", "write")));
  });

  it("gives each error the system's own number, and the code and words Node's table gives that number", () => {
    const known = Object.entries(KNOWN);
    const table = getSystemErrorMap();
    expect(known.map(([, { errno }]) => table.get(errno) ?? ["UNKNOWN", "unknown error"])).toStrictEqual(known.map(([, { code, words }]) => [code, words]));
    expect(known.map(([name, { errno }]) => [name, errno === -Reflect.get(constants.errno, name)])).toStrictEqual(known.map(([name]) => [name, true]));
  });
});
