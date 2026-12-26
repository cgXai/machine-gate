/**
 * The policy's data files the settings name, read at every poll: the priorities file (`priorities_file`), the list of
 * prefixes heavy runs may start under (`hold_heavy_file`), and the heartbeat (`heartbeat_file`) whose age closes the
 * floors. Each refusal is asserted whole, each limit at its edge and one past it.
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chargedTo, heartbeat, holdOf, holdReader, isUnder, parsePriorities, priorityOf, prioritiesReader } from "../src/lock/policy-files.ts";

/** The directories the tests made, removed after each. */
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A fresh directory of the test's own. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "policy-files-"));
  made.push(dir);
  return dir;
}

/** The range of a priority, written out here so that the code's is checked, never read back. */
const RANGE = "a whole number from 0 to 100: digits only, no sign, point, exponent or leading zero";

/** The priorities `text` gives as the file `/p/priorities.json`: its entries, or what is said of it. */
function read(text: string): readonly (readonly [string, number])[] | string {
  const result = parsePriorities(text, "/p/priorities.json");
  return "said" in result ? result.said : [...result.map.entries()];
}

describe("a priority", () => {
  it("is a whole number from 0 to 100, its edges accepted and every other form refused", () => {
    expect(["0", "1", "9", "10", "99", "100"].map((text) => priorityOf(text))).toStrictEqual([0, 1, 9, 10, 99, 100]);
    const refused = ["101", "1000", "-0", "-1", "+1", "00", "080", "080.0", "80.0", "80.", ".5", "8e1", "1e2", "0x10", "8 0", " 80", "80 ", "", "Infinity", "NaN", "٨٠"];
    expect(refused.map((text) => priorityOf(text))).toStrictEqual(refused.map(() => undefined));
  });
});

describe("the priorities file", () => {
  it("reads a table in the one form a JSON object of prefixes and whole numbers takes, every layout of blanks, a CRLF file's and an escaped key included", () => {
    expect(read('{\n  "/w/a": 80,\n  "/w/b-": 0,\n  "build": 100\n}\n')).toStrictEqual([
      ["/w/a", 80],
      ["/w/b-", 0],
      ["build", 100],
    ]);
    expect(read('{"/w/a":80,"/w/b":60}')).toStrictEqual([
      ["/w/a", 80],
      ["/w/b", 60],
    ]);
    expect(read('\r\n\t{ "x" : 1 } \r\n')).toStrictEqual([["x", 1]]);
    expect(read('{"a\\u002fb\\"c": 5}')).toStrictEqual([['a/b"c', 5]]);
    expect([read("{}"), read(" { \n } ")]).toStrictEqual([[], []]);
  });

  it("refuses every other text, with one line naming the file and the line of the first fault", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["", "/p/priorities.json:1: expected { to open the table, found the end of the file"],
      ["   \n", "/p/priorities.json:2: expected { to open the table, found the end of the file"],
      ["[1]", "/p/priorities.json:1: expected { to open the table, found '['"],
      ['{"a": 80,}', "/p/priorities.json:1: expected a prefix in double quotes, found '}'"],
      ['{"a": 80\n"b": 1}', "/p/priorities.json:2: expected , or } after a priority, found '\"'"],
      ['{"a" 80}', "/p/priorities.json:1: expected : after the prefix, found '8'"],
      ['{"a": 80', "/p/priorities.json:1: expected , or } after a priority, found the end of the file"],
      ['{"a": 80} x', "/p/priorities.json:1: text after the table's closing }: 'x'"],
      ['{"a": 80}{}', "/p/priorities.json:1: text after the table's closing }: '{'"],
      ['{"a": "80"}', `/p/priorities.json:1: '"80"' is not a priority: ${RANGE}`],
      ['{"a": null}', `/p/priorities.json:1: 'null' is not a priority: ${RANGE}`],
      ['{"a": true}', `/p/priorities.json:1: 'true' is not a priority: ${RANGE}`],
      ['{"a": {}}', `/p/priorities.json:1: '{' is not a priority: ${RANGE}`],
      ['{"a": }', `/p/priorities.json:1: '}' is not a priority: ${RANGE}`],
      ['{"a": @b}', `/p/priorities.json:1: '@' is not a priority: ${RANGE}`],
      ['{"a":', "/p/priorities.json:1: expected a priority, found the end of the file"],
      ...["101", "-1", "+1", "-0", "080", "80.0", "8e1", "1E2", "0.5"].map((number) => [`{\n"a": ${number}\n}`, `/p/priorities.json:2: '${number}' is not a priority: ${RANGE}`] as const),
      ['{\n"a": 8 0}', "/p/priorities.json:2: expected , or } after a priority, found '0'"],
      ['{\n"/w/a": 1,\n\n"/w/a": 2\n}', "/p/priorities.json:4: '/w/a' given twice, first on line 2"],
      ['{"": 1}', "/p/priorities.json:1: an empty prefix, which every run would match"],
      ['{"a\nb": 1}', "/p/priorities.json:1: a prefix holds a raw control character or is not closed by a double quote"],
      ['{"a', "/p/priorities.json:1: a prefix holds a raw control character or is not closed by a double quote"],
      ['{"a\\x": 1}', "/p/priorities.json:1: a prefix holds a raw control character or is not closed by a double quote"],
      ['{"\u001b[2J": 1}', "/p/priorities.json:1: a prefix holds a raw control character or is not closed by a double quote"],
      ['{"\\u001b[2J": 1, "\\u001b[2J": 2}', "/p/priorities.json:1: '\\u001b[2J' given twice, first on line 1"],
      ["\u001b[2J", "/p/priorities.json:1: expected { to open the table, found '\\u001b'"],
    ];
    for (const [text, said] of cases) {
      expect([text, read(text)]).toStrictEqual([text, said]);
    }
  });

  it("refuses a prefix whose escape is no JSON escape, never taking a later string for it, nor a \\u with fewer than four digits", () => {
    const cases: readonly (readonly [string, string])[] = [
      ['{"a\\q": 1, "b": 2}', "/p/priorities.json:1: a prefix holds a raw control character or is not closed by a double quote"],
      ['{"\\u12": 1}', "/p/priorities.json:1: a prefix holds a raw control character or is not closed by a double quote"],
      ['{"\\u004": 1, "b": 2}', "/p/priorities.json:1: a prefix holds a raw control character or is not closed by a double quote"],
    ];
    for (const [text, said] of cases) {
      expect([text, read(text)]).toStrictEqual([text, said]);
    }
  });

  it("reads a prefix that holds a space, the first character above the control characters", () => {
    expect([read('{"a b": 5}'), read('{" ": 7}')]).toStrictEqual([[["a b", 5]], [[" ", 7]]]);
  });

  it("is read again at each call, and said with its cause when it is missing, unreadable or malformed, every session then uncharged", () => {
    const dir = scratch();
    const file = join(dir, "priorities.json");
    const now = prioritiesReader(file);
    expect([now().said, now().charge("/w/a")]).toStrictEqual([`${file} does not exist`, undefined]);
    writeFileSync(file, '{"/w/a": 80, "/w": 20}');
    expect([now().said, now().charge("/w/a"), now().charge("/w/b"), now().charge("/x")]).toStrictEqual([undefined, { prefix: "/w/a", priority: 80 }, { prefix: "/w", priority: 20 }, undefined]);
    writeFileSync(file, '{"/w/a": 80.5}');
    expect([now().said, now().charge("/w/a")]).toStrictEqual([`${file}:1: '80.5' is not a priority: ${RANGE}`, undefined]);
    rmSync(file);
    mkdirSync(file);
    expect([now().said, now().charge("/w/a")]).toStrictEqual([`${file} cannot be read (is a directory)`, undefined]);
  });
});

describe("a run's charge", () => {
  it("is the longest prefix it starts with at a boundary: its own name, then - or /, or a prefix ending in either", () => {
    const prefixes = ["/d/kiln2", "/d/kiln2/sub", "/d/kiln-", "/d/", "build"];
    const cases: readonly (readonly [string, string | undefined])[] = [
      ["/d/kiln2", "/d/kiln2"],
      ["/d/kiln2-metal", "/d/kiln2"],
      ["/d/kiln2/sub", "/d/kiln2/sub"],
      ["/d/kiln2/sub/deeper", "/d/kiln2/sub"],
      ["/d/kiln2/subway", "/d/kiln2"],
      ["/d/kiln20", "/d/"],
      ["/d/kiln-anything", "/d/kiln-"],
      ["/d", undefined],
      ["/e/kiln2", undefined],
      ["build", "build"],
      ["builder", undefined],
      ["build-2", "build"],
    ];
    expect(cases.map(([name]) => [name, chargedTo(name, prefixes)])).toStrictEqual(cases);
  });

  it("is never an empty prefix, however the name begins, an empty name included", () => {
    expect([chargedTo("-x", [""]), chargedTo("/x", [""]), chargedTo("", [""]), chargedTo("x", [""])]).toStrictEqual([undefined, undefined, undefined, undefined]);
  });
});

describe("the list heavy runs may start under", () => {
  it("reads one absolute path per line, blank and # lines left out, a CRLF file's included", () => {
    expect(holdOf("# approved\n/w/a\n\n  \n/w/b c\r\n/\n", "/p/hold")).toStrictEqual({ prefixes: ["/w/a", "/w/b c", "/"] });
    expect([holdOf("", "/p/hold"), holdOf("# none\n", "/p/hold")]).toStrictEqual([{ prefixes: [] }, { prefixes: [] }]);
  });

  it("refuses every other line, with one line naming the file and the line", () => {
    const why = "is not an absolute path, written without blanks around it, . or .. parts, a doubled or a trailing /";
    const cases = ["w/a", "./w", "~/w", " /w/a", "/w/a ", "/w/./a", "/w/../a", "/w//a", "/w/a/", "\t/w"];
    for (const line of cases) {
      expect([line, holdOf(`/w/ok\n${line}\n`, "/p/hold")]).toStrictEqual([line, { said: `/p/hold:2: '${line.replace("\t", "\\u0009")}' ${why}` }]);
    }
  });

  it("is read again at each call, said with its cause when it is missing or unreadable", () => {
    const dir = scratch();
    const file = join(dir, "hold");
    const now = holdReader(file);
    expect(now()).toStrictEqual({ said: `${file} does not exist` });
    writeFileSync(file, "/w/a\n");
    expect(now()).toStrictEqual({ prefixes: ["/w/a"] });
    rmSync(file);
    mkdirSync(file);
    expect(now()).toStrictEqual({ said: `${file} cannot be read (is a directory)` });
  });

  it("holds a directory under a prefix: the prefix itself, a path inside it, never a sibling that starts alike", () => {
    const cases: readonly (readonly [string, string, boolean])[] = [
      ["/w/a", "/w/a", true],
      ["/w/a/b", "/w/a", true],
      ["/w/ab", "/w/a", false],
      ["/w", "/w/a", false],
      ["/anything", "/", true],
      ["/", "/", true],
    ];
    expect(cases.map(([cwd, prefix]) => [cwd, prefix, isUnder(cwd, prefix)])).toStrictEqual(cases);
  });
});

describe("the heartbeat", () => {
  /** A heartbeat file touched at `seconds` since the epoch, in a fresh directory. */
  function beatAt(seconds: number): string {
    const file = join(scratch(), "heartbeat");
    writeFileSync(file, "");
    utimesSync(file, seconds, seconds);
    return file;
  }

  it("is fresh up to its most age, at it included, and stale one second past it, its age said", () => {
    const file = beatAt(1_000_000);
    const most = 180_000;
    expect(heartbeat(file, most, 1_000_000_000 + most)).toStrictEqual({ stale: false });
    expect(heartbeat(file, most, 1_000_000_000 + most + 1000)).toStrictEqual({ stale: true, ageMs: most + 1000, why: `the heartbeat ${file} is stale` });
  });

  it("is fresh up to 5 seconds ahead of the clock, and stale one millisecond further, so that a touch in the future never keeps it fresh", () => {
    const file = beatAt(1_000_000);
    const most = 180_000;
    expect(heartbeat(file, most, 1_000_000_000)).toStrictEqual({ stale: false });
    expect(heartbeat(file, most, 999_995_000)).toStrictEqual({ stale: false });
    expect(heartbeat(file, most, 999_994_999)).toStrictEqual({ stale: true, ageMs: -5001, why: `the heartbeat ${file} is ahead of the clock` });
    // Far ahead, a day: stale, whatever the most age.
    expect(heartbeat(file, 86_400_000, 913_600_000)).toStrictEqual({ stale: true, ageMs: -86_400_000, why: `the heartbeat ${file} is ahead of the clock` });
  });

  it("is stale when missing or unreadable, said with its cause", () => {
    const dir = scratch();
    expect(heartbeat(join(dir, "none"), 1000, 0)).toStrictEqual({ stale: true, ageMs: null, why: `the heartbeat ${join(dir, "none")} is missing` });
    writeFileSync(join(dir, "file"), "");
    expect(heartbeat(join(dir, "file", "below"), 1000, 0)).toStrictEqual({ stale: true, ageMs: null, why: `the heartbeat ${join(dir, "file", "below")} is missing` });
    expect(heartbeat(join(dir, "a\u001bb"), 1000, 0)).toStrictEqual({ stale: true, ageMs: null, why: `the heartbeat ${join(dir, "a\\u001bb")} is missing` });
    const shutDir = join(dir, "shut");
    mkdirSync(shutDir);
    writeFileSync(join(shutDir, "heartbeat"), "");
    chmodSync(shutDir, 0o000);
    try {
      expect(heartbeat(join(shutDir, "heartbeat"), 1000, 0)).toStrictEqual({ stale: true, ageMs: null, why: `the heartbeat ${join(shutDir, "heartbeat")} cannot be read (EACCES)` });
    } finally {
      chmodSync(shutDir, 0o700);
    }
  });
});
