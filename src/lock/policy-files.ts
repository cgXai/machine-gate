/**
 * The policy's data files the settings name, each read again at every poll so that a change takes effect without a
 * restart: the priorities file (`priorities_file`), the prefixes heavy runs may start under (`hold_heavy_file`), and
 * the heartbeat (`heartbeat_file`), whose age alone says whether the floors' writer still lives. Each reader parses
 * its text exactly, refuses any other form with one line naming the file and the line, and leaves what a refusal means
 * to the run: a priorities file refused ranks every run alike, a hold list refused holds every heavy run, and a
 * heartbeat that cannot be read is stale.
 */

import { statSync } from "node:fs";
import { isAbsolute, normalize } from "node:path";
import { escaped } from "../escaped.ts";
import { absent, fileText, type FileText } from "./places.ts";
import { percent } from "./quantities.ts";
import { GIVEN_SHOWN, PATH_SHOWN } from "./readings.ts";

/** What a priority is, as a refusal says it. */
export const PRIORITY_RANGE = "a whole number from 0 to 100: digits only, no sign, point, exponent or leading zero";

/** A priority as written: 0, or a digit other than 0 then at most two digits, so that no leading zero passes. */
const PRIORITY = /^(?:0|[1-9][0-9]{0,2})$/u;

/** The priority `text` stands for, a whole number from 0 to 100 (`percent`), or `undefined` for any other text. */
export function priorityOf(text: string): number | undefined {
  return PRIORITY.test(text) ? percent(text) : undefined;
}

/** The blanks JSON allows between its tokens. */
const BLANK = /[ \t\r\n]/u;

/**
 * A string as JSON writes one, but for its control characters, which `jsonString` refuses apart: double quotes around
 * characters other than a quote or a backslash, each of those two and the escapes JSON names written by its escape.
 */
const KEY = /^"(?:[^"\\]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/u;

/** The JSON string `text` opens with, as written: `KEY`'s match, holding no raw control character; `undefined` else. */
function jsonString(text: string): string | undefined {
  const found = KEY.exec(text)?.[0];
  return found === undefined || Array.from(found).some((character) => character.charCodeAt(0) < 0x20) ? undefined : found;
}

/** A token that may be a number: the run of characters a number of any form JSON or a mistake writes is made of. */
const NUMBERISH = /^[-+0-9.eExX]+/u;

/**
 * The priorities `text`, the file `file`, holds: one JSON object of prefixes, each a string, and priorities, each a
 * whole number from 0 to 100 (`priorityOf`), any layout of blanks between them; or what is said of it, the file and the
 * line of its first fault: anything else, a prefix given twice or empty, or text after the closing brace.
 */
export function parsePriorities(text: string, file: string): { readonly map: ReadonlyMap<string, number> } | { readonly said: string } {
  let at = 0;
  let line = 1;
  /** Steps over the blanks at `at`, counting the lines they end. */
  const skip = (): void => {
    // Past the end, `charAt` gives the empty string, which `BLANK` never matches: the end bounds the loop.
    while (BLANK.test(text.charAt(at))) {
      line += text.charAt(at) === "\n" ? 1 : 0;
      at += 1;
    }
  };
  /** What a refusal shows of the text at `at`: its next character, escaped, or the end of the file. */
  const found = (): string => (at < text.length ? `'${escaped(text.charAt(at), GIVEN_SHOWN)}'` : "the end of the file");
  /** The refusal `why` at the line being read. */
  const fault = (why: string): { readonly said: string } => ({ said: `${escaped(file, PATH_SHOWN)}:${String(line)}: ${why}` });
  const map = new Map<string, number>();
  /** Where each prefix was given. */
  const given = new Map<string, number>();
  skip();
  if (text.charAt(at) !== "{") {
    return fault(`expected { to open the table, found ${found()}`);
  }
  at += 1;
  skip();
  // An empty table closes at once; any other goes entry by entry, each followed by , or }.
  let closed = text.charAt(at) === "}";
  if (closed) {
    at += 1;
  }
  while (!closed) {
    skip();
    if (text.charAt(at) !== '"') {
      return fault(`expected a prefix in double quotes, found ${found()}`);
    }
    const key = jsonString(text.slice(at));
    if (key === undefined) {
      return fault("a prefix holds a raw control character or is not closed by a double quote");
    }
    // The match is a JSON string by its pattern, so the parser's decoding of it is total.
    const decoded: unknown = JSON.parse(key);
    const prefix = String(decoded);
    at += key.length;
    if (prefix === "") {
      return fault("an empty prefix, which every run would match");
    }
    const first = given.get(prefix);
    if (first !== undefined) {
      return fault(`'${escaped(prefix, GIVEN_SHOWN)}' given twice, first on line ${String(first)}`);
    }
    given.set(prefix, line);
    skip();
    if (text.charAt(at) !== ":") {
      return fault(`expected : after the prefix, found ${found()}`);
    }
    at += 1;
    skip();
    if (at >= text.length) {
      return fault("expected a priority, found the end of the file");
    }
    // The value's text as written: a number's run of characters, a string, or else its first character.
    const value = NUMBERISH.exec(text.slice(at))?.[0] ?? KEY.exec(text.slice(at))?.[0] ?? /^[a-z]+/u.exec(text.slice(at))?.[0] ?? text.charAt(at);
    const priority = priorityOf(value);
    if (priority === undefined) {
      return fault(`'${escaped(value, GIVEN_SHOWN)}' is not a priority: ${PRIORITY_RANGE}`);
    }
    at += value.length;
    map.set(prefix, priority);
    skip();
    const next = text.charAt(at);
    if (next !== "," && next !== "}") {
      return fault(`expected , or } after a priority, found ${found()}`);
    }
    at += 1;
    closed = next === "}";
  }
  skip();
  if (at < text.length) {
    return fault(`text after the table's closing }: ${found()}`);
  }
  return { map };
}

/** The characters that end a prefix a run is charged to: a worktree's suffix (`build-2`) or a path's separator. */
const BOUNDARIES: ReadonlySet<string> = new Set(["-", "/"]);

/**
 * The longest of `prefixes` that `name` (a run's session: its checkout, or the label its `SESSION` variable gives)
 * starts with at a boundary: the entry a run is charged to; `undefined` when none. A prefix matches the name itself, a
 * name that goes on after it with `-` or `/`, or any name it starts when it ends in `-` or `/` itself, so that
 * `/d/kiln20` is never charged to `/d/kiln2`.
 */
export function chargedTo(name: string, prefixes: Iterable<string>): string | undefined {
  const known = new Set(prefixes);
  for (let length = name.length; length > 0; length -= 1) {
    const prefix = name.slice(0, length);
    if (known.has(prefix) && (length === name.length || BOUNDARIES.has(name.charAt(length)) || BOUNDARIES.has(prefix.slice(-1)))) {
      return prefix;
    }
  }
  return undefined;
}

/** What a reading of a file the policy names gives when it holds no text: missing, or refused with the system's cause. */
function noText(file: string, read: Exclude<FileText, { readonly kind: "text" }>): string {
  return read.kind === "absent" ? `${escaped(file, PATH_SHOWN)} does not exist` : `${escaped(file, PATH_SHOWN)} cannot be read (${escaped(read.why, GIVEN_SHOWN)})`;
}

/** The priorities as one poll reads them: what is said of their file, and the entry a session is charged to. */
export interface FilePriorities {
  /** Why the file ranks no run, said once while it stays so; `undefined` when it is sound. */
  readonly said: string | undefined;
  /** The entry `session` is charged to and its priority; `undefined` when none, or when the file is refused. */
  readonly charge: (session: string) => { readonly prefix: string; readonly priority: number } | undefined;
}

/**
 * The reader of the priorities file `file`: at each call its text read now (`fileText`) and parsed (`parsePriorities`),
 * each session charged to its longest prefix (`chargedTo`); a file missing, unreadable or malformed is said, and then
 * charges no session, so that every run is ranked alike: a bad table never stops a run, it only drops the order.
 */
export function prioritiesReader(file: string): () => FilePriorities {
  return () => {
    const read = fileText(file);
    const parsed = read.kind === "text" ? parsePriorities(read.text, file) : { said: noText(file, read) };
    if ("said" in parsed) {
      return { said: parsed.said, charge: () => undefined };
    }
    const { map } = parsed;
    return {
      said: undefined,
      charge: (session) => {
        const prefix = chargedTo(session, map.keys());
        // A prefix is one of the map's keys, so `get` finds it: `Number` only types it.
        return prefix === undefined ? undefined : { prefix, priority: Number(map.get(prefix)) };
      },
    };
  };
}

/** What a line of the hold list is, as a refusal says it. */
const HOLD_RANGE = "is not an absolute path, written without blanks around it, . or .. parts, a doubled or a trailing /";

/**
 * The prefixes the hold list `text`, the file `file`, holds: one absolute path per line, as `normalize` writes it (no
 * `.` or `..` part, no doubled `/`, no trailing `/` but the root's), blank lines and lines opening with `#` left out, a
 * CRLF line's return dropped; or what is said of it, the file and the line of its first other line.
 */
export function holdOf(text: string, file: string): { readonly prefixes: readonly string[] } | { readonly said: string } {
  const prefixes: string[] = [];
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.trim() === "" || line.startsWith("#")) {
      continue;
    }
    if (!isAbsolute(line) || line !== line.trim() || normalize(line) !== line || (line !== "/" && line.endsWith("/"))) {
      return { said: `${escaped(file, PATH_SHOWN)}:${String(index + 1)}: '${escaped(line, GIVEN_SHOWN)}' ${HOLD_RANGE}` };
    }
    prefixes.push(line);
  }
  return { prefixes };
}

/**
 * The reader of the hold list `file`: at each call its text read now (`fileText`) and parsed (`holdOf`); a file missing,
 * unreadable or malformed is said, and the run then holds every heavy run, so that a broken list never admits all.
 */
export function holdReader(file: string): () => ReturnType<typeof holdOf> {
  return () => {
    const read = fileText(file);
    return read.kind === "text" ? holdOf(read.text, file) : { said: noText(file, read) };
  };
}

/** Whether the directory `cwd` is under `prefix`: the prefix itself or a path inside it, as written, no link followed. */
export function isUnder(cwd: string, prefix: string): boolean {
  return cwd === prefix || cwd.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
}

/**
 * How far ahead of the clock a heartbeat's last change may be and still count as fresh, in ms: 5 seconds, our choice,
 * room for a file system's rounding of times, never for a clock stepped back or a file touched in the future, which
 * would otherwise keep a dead writer's heartbeat fresh until the clock caught up.
 */
const AHEAD_MOST_MS = 5000;

/**
 * The heartbeat `file` as the clock reads it at `now`, in ms: stale when its last change (its mtime, a link followed)
 * is more than `mostMs` ago or more than `AHEAD_MOST_MS` ahead of `now`, or when it is missing or cannot be read, with
 * why and its age (below 0 ahead of the clock; `null` without one); fresh otherwise. Only this file's age is read: the
 * floors' files keep their own meaning and are written only when their value changes, so that their age says nothing
 * of their writer.
 */
export function heartbeat(file: string, mostMs: number, now: number): { readonly stale: false } | { readonly stale: true; readonly ageMs: number | null; readonly why: string } {
  const shown = escaped(file, PATH_SHOWN);
  let changed: number;
  try {
    changed = statSync(file).mtimeMs;
  } catch (error: unknown) {
    return { stale: true, ageMs: null, why: absent(error) ? `the heartbeat ${shown} is missing` : `the heartbeat ${shown} cannot be read (${escaped(String(Reflect.get(Object(error), "code")), GIVEN_SHOWN)})` };
  }
  const ageMs = now - changed;
  if (ageMs < -AHEAD_MOST_MS) {
    return { stale: true, ageMs, why: `the heartbeat ${shown} is ahead of the clock` };
  }
  return ageMs > mostMs ? { stale: true, ageMs, why: `the heartbeat ${shown} is stale` } : { stale: false };
}
