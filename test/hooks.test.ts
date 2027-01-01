/**
 * The run's hooks: the lock's policy apart from its mechanism. `run` and what it imports are modules of the tree, read
 * by the TypeScript compiler's own parse of each module's imports, and the entries reach every one of them; and a run
 * given no hooks (`INERT_HOOKS`) leaves in its store only what the run itself writes, refuses `--keep` and `--first`
 * as unknown options, claims and drops no grant, and ranks every run alike.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { closure as closureUnder, hookImports, specifiers } from "../gates/imports.ts";
import type { Grant } from "../src/lock/grant-records.ts";
import { INERT_HOOKS, type GrantHooks, type Hooks, type KeepHook, type Priorities } from "../src/lock/run.ts";
import { events, foreign, logged, machine, queued, realDir, runs, START, waits } from "./machine.ts";

/** The lock's sources. */
const LOCK = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "lock");

/** The tree's modules, by their paths relative to the lock's sources, sorted. */
function sources(): string[] {
  return readdirSync(join(LOCK, ".."), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts")).map((file) => relative(LOCK, join(LOCK, "..", file))).sort();
}

/**
 * What a run given no hooks leaves in its store and beside its lock, its command ended: the store's directories and
 * its log, as `state.ts` documents them, empty but the log; nothing beside the lock.
 */
const STORE: readonly string[] = ["grants", "grants-used", "log.jsonl", "queue"];

/** Every file and directory under `dir`, by its path relative to it, sorted. */
function entries(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
}

/** The repository's modules `entry` imports, itself included, however indirectly, by their paths relative to the lock's sources. */
function closure(entry: string): string[] {
  return closureUnder(LOCK, entry);
}

describe("the run's imports", () => {
  it("are modules of the tree only, however indirectly, type-only imports included", () => {
    const run = closure("run.ts");
    const tree = sources();
    expect(run.filter((file) => !tree.includes(file))).toStrictEqual([]);
    // The controls: the walk follows imports, through the store to the grants' records; and a module it reaches that
    // is not among the tree's is named.
    expect(["run.ts", "state.ts", "grant-records.ts", "../escaped.ts"].filter((file) => !run.includes(file))).toStrictEqual([]);
    const dir = realDir("lock-hooks-outside-");
    writeFileSync(join(dir, "a.ts"), 'import { b } from "./b.ts";\n');
    writeFileSync(join(dir, "b.ts"), "export const b = 1;\n");
    expect(closureUnder(dir, "a.ts").filter((file) => !["a.ts"].includes(file))).toStrictEqual(["b.ts"]);
  });

  it("are every module the entries reach, and the entries, the lock's and the keeper's, reach every module of the tree, so that the walk sees any module a policy would add", () => {
    const reached = [...new Set([...closure("../cli/bin.ts"), ...closure("../cli/keeper.ts")])].sort();
    expect(reached).toStrictEqual(sources());
  });

  it("are read from every form that names a module: an import, a type-only import, a re-export and a dynamic import", () => {
    const dir = realDir("lock-hooks-");
    const file = join(dir, "forms.ts");
    writeFileSync(file, 'import { a } from "./a.ts";\nimport type { B } from "./b.ts";\nexport { c } from "./c.ts";\nexport * from "./d.ts";\nconst e = await import("./e.ts");\nconst f = await import(name);\n// import { g } from "./g.ts";\nconst h = "./h.ts";\n');
    expect(specifiers(file, readFileSync(file, "utf8"))).toStrictEqual(["./a.ts", "./b.ts", "./c.ts", "./d.ts", "./e.ts"]);
  });
});

describe("a run given no hooks", () => {
  it("is given none by default, and no shared directory", () => {
    expect(INERT_HOOKS).toStrictEqual({ sharedParents: [] });
  });

  it("leaves in its store and beside its lock only what the run writes, however low the disk, and asks no command but its readings", async () => {
    // A sweep that records a file in the store at each poll: the cheat the law must see.
    const cheat: Hooks = { sharedParents: [], sweep: (context) => ({ record: () => { writeFileSync(join(context.stateDir, "seen"), ""); }, ifLow: () => Promise.resolve() }) };
    const [inert, cheated] = [machine(), machine(cheat)];
    const left: string[][] = [];
    for (const fake of [inert, cheated]) {
      // Above the runs' floor of 12 GiB, and low: 15 GiB free.
      fake.readings.kib = 15 * 1_048_576;
      expect(await runs(fake, ["x"])).toBe(0);
      left.push([...entries(fake.state), ...entries(dirname(fake.lock)).filter((entry) => entry !== "lock.state" && !entry.startsWith("lock.state/"))]);
    }
    expect([left, events(inert)]).toStrictEqual([[STORE, [...STORE, "seen"].sort()], ["started", "ended"]]);
  });

  it("is held by a fake machine that refuses a command the lock does not make, so that no test passes on a command answered by default", async () => {
    const asking: Hooks = { sharedParents: [], sweep: (context) => ({ record: () => undefined, ifLow: () => { context.io.query("/usr/bin/true", ["-x"]); return Promise.resolve(); } }) };
    await expect(runs(machine(asking), ["x"])).rejects.toStrictEqual(new Error("the fake machine knows no command /usr/bin/true -x"));
  });

  it("refuses --keep as an unknown option, alone or among the flags, exit 2, changing no keep file and running nothing", async () => {
    for (const args of [["--keep", "add", "/x"], ["--keep", "--help"], ["--light", "--keep", "remove", "/x"]]) {
      const fake = machine();
      const keepFile = join(dirname(fake.lock), "keep");
      fake.env["KILN_KEEP_FILE"] = keepFile;
      expect([args, await runs(fake, args)]).toStrictEqual([args, 2]);
      expect([fake.err, fake.out, fake.commands, existsSync(keepFile)]).toStrictEqual([["error: kiln-gate: unknown option --keep (see: kiln-gate.sh --help)"], [], [], false]);
    }
  });

  it("refuses --first as an unknown option, exit 2, claiming no grant and running nothing", async () => {
    const fake = machine();
    const grant: Grant = { id: "grant-m1", checkout: dirname(fake.lock), madeAt: START - 60_000, expiresAt: START + 3_600_000, by: "a user" };
    mkdirSync(join(fake.state, "grants"), { recursive: true });
    writeFileSync(join(fake.state, "grants", "grant-m1.json"), JSON.stringify(grant));
    expect(await runs(fake, ["--heavy", "--first", grant.id, "x"])).toBe(2);
    expect([fake.err, fake.commands, readdirSync(join(fake.state, "grants")), existsSync(join(fake.state, "grants-used", "grant-m1.json"))]).toStrictEqual([
      ["error: kiln-gate: unknown option --first (see: kiln-gate.sh --help)"],
      [],
      ["grant-m1.json"],
      false,
    ]);
  });

  it("drops nothing of the store's grants, an expired grant and a used one past a day left as they were", async () => {
    const fake = machine();
    const expired: Grant = { id: "grant-old", checkout: "/c", madeAt: 0, expiresAt: 1, by: "a user" };
    mkdirSync(join(fake.state, "grants"), { recursive: true });
    mkdirSync(join(fake.state, "grants-used"), { recursive: true });
    writeFileSync(join(fake.state, "grants", "grant-old.json"), JSON.stringify(expired));
    const used = JSON.stringify({ grant: { ...expired, id: "grant-spent" }, usedAt: 0, ticket: "t" });
    writeFileSync(join(fake.state, "grants-used", "grant-spent.json"), used);
    expect(await runs(fake, ["x"])).toBe(0);
    expect([readFileSync(join(fake.state, "grants", "grant-old.json"), "utf8"), readFileSync(join(fake.state, "grants-used", "grant-spent.json"), "utf8"), events(fake)]).toStrictEqual([JSON.stringify(expired), used, ["started", "ended"]]);
  });

  it("ranks every run alike, by arrival: a priorities file that would put it first is not read, and no run is logged as having none", async () => {
    const fake = machine();
    fake.started.set(55, "start 55");
    fake.env["KILN_SESSION"] = "mine";
    queued(fake, foreign("earlier", 55, "heavy"));
    writeFileSync(join(fake.state, "priorities.json"), '{"mine": 5}');
    fake.steps.push(() => {
      rmSync(join(fake.state, "queue", "earlier.json"));
    });
    expect(await runs(fake, ["x"])).toBe(0);
    expect([waits(fake), events(fake)]).toStrictEqual([[["queue", "1 queued ahead"]], ["waiting", "started", "ended"]]);
  });
});

/**
 * The names the `sweep` member of `Hooks` reads in the module text `text` (named `file`), however deeply through the
 * module's own interfaces and types, that the module imports from one of `banned`, each as `<name> from <module>`.
 */
function sweepImports(text: string, file: string, banned: readonly string[]): string[] {
  return hookImports(text, file, "Hooks", "sweep", banned);
}

describe("the sweep hook's type", () => {
  /** Modules whose types the sweep hook's must never name: invented ones, which a policy beside the run could hold. */
  const BANNED = ["./cleaner.ts", "./symbols.ts"];

  it("names no type of a policy's modules, however deeply through the run's own types", () => {
    expect(sweepImports(readFileSync(join(LOCK, "run.ts"), "utf8"), "run.ts", BANNED)).toStrictEqual([]);
  });

  it("is read through the run's own types, so that a type of the sweep's module nested in one is seen: the control", () => {
    const planted = [
      'import type { Roots } from "./cleaner.ts";',
      'import type { Map as DebugMap } from "./symbols.ts";',
      'import type { Child } from "./child.ts";',
      "interface Inner { readonly roots: Roots; readonly child: Child }",
      "type Context = { readonly inner: Inner; readonly map: DebugMap };",
      "export interface Hooks { readonly sweep?: (context: Context) => void; readonly keep?: Roots }",
    ].join("\n");
    expect([sweepImports(planted, "planted.ts", BANNED), sweepImports("export interface Hooks { readonly keep?: string }", "none.ts", BANNED)]).toStrictEqual([["DebugMap from ./symbols.ts", "Roots from ./cleaner.ts"], ["no sweep member in Hooks"]]);
  });

  it("takes a sweep written from the type alone, of generic inputs only (declared roots, a reader of the file system, the log and the clock), and calls it", async () => {
    const roots = [realDir("lock-roots-")];
    writeFileSync(join(roots[0] ?? "", "entry"), "");
    const reports: string[] = [];
    const stub: Hooks = {
      sharedParents: [],
      sweep: (context) => ({
        record: () => undefined,
        ifLow: (kib) => {
          // Its budget: it reports only under a free disk of 1 GiB.
          if (kib === undefined || kib >= 1_048_576) {
            return Promise.resolve();
          }
          for (const root of roots) {
            reports.push(`${root}: ${readdirSync(root).join(",")} at ${String(context.io.now())}`);
          }
          context.log({ event: "sweep report", kib, roots: roots.length });
          return Promise.resolve();
        },
      }),
    };
    const fake = machine(stub);
    // Under the disk floor at the first poll, so that the run waits, and over it at the next.
    fake.readings.kib = 1;
    fake.steps.push(() => {
      fake.readings.kib = 50 * 1_048_576;
    });
    expect(await runs(fake, ["x"])).toBe(0);
    expect([reports, logged(fake).filter((one) => one["event"] === "sweep report").map((one) => [one["kib"], one["roots"]])]).toStrictEqual([[`${String(roots[0])}: entry at ${String(START)}`], [[1, 1]]]);
  });
});

describe("a run given each hook, a fake", () => {
  it("hands its own command the whole line after the script and exits with its code, says its form among the flags, and prints its usage line", async () => {
    const calls: (readonly string[])[] = [];
    const keep: KeepHook = { form: (script) => ({ why: "--keep comes alone", help: [script, "--keep", "--help"] }), run: (args) => { calls.push(args); return Promise.resolve(3); } };
    const fake = machine({ sharedParents: [], keep });
    expect([await runs(fake, ["--keep", "add", "/x"]), calls, fake.commands]).toStrictEqual([3, [["--keep", "add", "/x"]], []]);
    const among = machine({ sharedParents: [], keep });
    expect([await runs(among, ["--light", "--keep", "add"]), among.err]).toStrictEqual([2, ["error: kiln-gate: --keep comes alone (see: kiln-gate.sh --keep --help)"]]);
    const help = machine({ sharedParents: [], keep });
    expect(await runs(help, ["--help"])).toBe(0);
    expect(help.out.join("").split("\n").filter((line) => line.includes("--keep"))).toStrictEqual(["       kiln-gate.sh --keep ...   (see: kiln-gate.sh --keep --help)"]);
  });

  it("claims a turn through its hook before the run waits, runs on a claim granted, refuses with its reason and hint, and drops at each poll", async () => {
    const claims: string[] = [];
    let drops = 0;
    const grants = (answer: string | undefined): GrantHooks => ({
      help: ["kiln-turns", "help"],
      claim: (id, _snapshot, _edit, claimant) => { claims.push(`${id} ${claimant.ticket === "" ? "" : "ticket"}`); return answer; },
      drop: () => { drops += 1; },
    });
    const granted = machine({ sharedParents: [], grants: grants(undefined) });
    expect([await runs(granted, ["--heavy", "--first", "t-1", "x"]), granted.commands.map((one) => one.command), claims, drops > 0]).toStrictEqual([0, [["x"]], ["t-1 ticket"], true]);
    const refused = machine({ sharedParents: [], grants: grants("no such turn") });
    expect([await runs(refused, ["--heavy", "--first", "t-2", "x"]), refused.err, refused.commands]).toStrictEqual([2, ["error: kiln-gate: no such turn; the command was not run (see: kiln-turns help)"], []]);
    const help = machine({ sharedParents: [], grants: grants(undefined) });
    expect(await runs(help, ["--help"])).toBe(0);
    expect(help.out.join("").split("\n").filter((line) => line.includes("--first"))).toStrictEqual(["       kiln-gate.sh --heavy --first <grant> [--gpu] [--] <command> [<argument>...]   (see: kiln-turns help)"]);
  });

  it("ranks a run by the priority its hook charges it, ahead of a run queued earlier, and logs a run it charges nothing", async () => {
    const priorities = (charged: boolean): Priorities => ({ said: undefined, charge: (session) => (charged && session === "mine" ? { prefix: "/mine", priority: 5 } : undefined) });
    const fake = machine({ sharedParents: [], priorities: () => priorities(true) });
    fake.started.set(55, "start 55");
    fake.env["KILN_SESSION"] = "mine";
    queued(fake, foreign("earlier", 55, "heavy"));
    expect(await runs(fake, ["x"])).toBe(0);
    expect([waits(fake), events(fake)]).toStrictEqual([[], ["started", "ended"]]);
    const none = machine({ sharedParents: [], priorities: () => priorities(false) });
    expect(await runs(none, ["x"])).toBe(0);
    expect(events(none)).toStrictEqual(["no priority for this checkout: the lowest", "started", "ended"]);
  });
});
