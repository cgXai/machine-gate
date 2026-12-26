/**
 * The run's hooks: the lock's policy apart from its mechanism. `run` and what it imports read none of the policy's
 * modules, read by the TypeScript compiler's own parse of each module's imports; and a run given no hooks
 * (`INERT_HOOKS`) sweeps nothing, refuses `--keep` and `--first` as unknown options, claims and drops no grant, and
 * ranks every run alike.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { closure as closureUnder, hookImports, specifiers } from "../gates/imports.ts";
import type { Grant } from "../src/lock/grant-records.ts";
import { INERT_HOOKS, type GrantHooks, type Hooks, type KeepHook, type Priorities } from "../src/lock/run.ts";
import { cloned, events, foreign, logged, machine, queued, realDir, runs, START, waits } from "./machine.ts";

/** The lock's sources. */
const LOCK = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "lock");

/** The policy's modules, which the run reaches only through its hooks. */
const POLICY = ["sweep.ts", "keep.ts", "grants.ts", "priorities.ts", "debug-map.ts"];

/** The repository's modules `entry` imports, itself included, however indirectly, by their paths relative to the lock's sources. */
function closure(entry: string): string[] {
  return closureUnder(LOCK, entry);
}

describe("the run's imports", () => {
  it("hold none of the policy's modules, however indirectly, type-only imports included", () => {
    const run = closure("run.ts");
    expect(run.filter((file) => POLICY.includes(file))).toStrictEqual([]);
    // The control: the walk follows imports, through the store to the grants' records.
    expect(["run.ts", "state.ts", "grant-records.ts", "../escaped.ts"].filter((file) => !run.includes(file))).toStrictEqual([]);
  });

  it("are every module the entries reach, and the entries, the lock's and the keeper's, reach every module of the tree, so that the walk sees any module a policy would add", () => {
    const sources = readdirSync(join(LOCK, ".."), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts")).map((file) => relative(LOCK, join(LOCK, "..", file))).sort();
    const reached = [...new Set([...closure("../cli/bin.ts"), ...closure("../cli/keeper.ts")])].sort();
    expect([reached, reached.filter((file) => POLICY.includes(file))]).toStrictEqual([sources, []]);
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

  it("never sweeps, however low the disk, records no target and reads no binary's debug map", async () => {
    const fake = machine();
    const documents = realDir("lock-hooks-documents-");
    mkdirSync(join(documents, "a", ".git"), { recursive: true });
    cloned(join(documents, "a", ".git"));
    const cache = join(documents, "a", "target", "debug", "incremental", "x-1");
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(documents, "a", "target", "CACHEDIR.TAG"), "Signature: 8a477f597d28d172789f06886806bc55\n");
    writeFileSync(join(documents, "a", "target", "debug", "a.out"), "binary");
    fake.env["KILN_SWEEP_DOCUMENTS"] = documents;
    fake.env["KILN_SWEEP_TEMP"] = documents;
    // Above the runs' floor of 12 GiB, under the sweep's 20.
    fake.readings.kib = 15 * 1_048_576;
    expect(await runs(fake, ["x"])).toBe(0);
    expect([existsSync(cache), existsSync(join(fake.state, "seen")), existsSync(join(fake.state, "swept-at")), existsSync(`${fake.lock}.sweep`), fake.asked, events(fake)]).toStrictEqual([true, false, false, false, [], ["started", "ended"]]);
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
  /** The modules whose types the sweep hook's must never name: the private sweep's and its debug map's. */
  const BANNED = ["./sweep.ts", "./debug-map.ts"];

  it("names no type of the private sweep's modules, however deeply through the run's own types", () => {
    expect(sweepImports(readFileSync(join(LOCK, "run.ts"), "utf8"), "run.ts", BANNED)).toStrictEqual([]);
  });

  it("is read through the run's own types, so that a type of the sweep's module nested in one is seen: the control", () => {
    const planted = [
      'import type { Roots } from "./sweep.ts";',
      'import type { Map as DebugMap } from "./debug-map.ts";',
      'import type { Child } from "./child.ts";',
      "interface Inner { readonly roots: Roots; readonly child: Child }",
      "type Context = { readonly inner: Inner; readonly map: DebugMap };",
      "export interface Hooks { readonly sweep?: (context: Context) => void; readonly keep?: Roots }",
    ].join("\n");
    expect([sweepImports(planted, "planted.ts", BANNED), sweepImports("export interface Hooks { readonly keep?: string }", "none.ts", BANNED)]).toStrictEqual([["DebugMap from ./debug-map.ts", "Roots from ./sweep.ts"], ["no sweep member in Hooks"]]);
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
