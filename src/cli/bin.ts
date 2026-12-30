/**
 * machine-gate's entry: wires the real process to `main` (`./main.ts`), the one file that reads the real clock, with no
 * hook of a private policy, its settings from the file the environment or the user's configuration names. The modules
 * are loaded inside the `try`, so that one that cannot load (a file missing from an install) fails closed: one line and
 * exit 2, the command not run, never a stack trace; only that line's writer (`./fatal.ts`, which imports nothing but the
 * escaper) loads before it. The launcher runs it as `node bin.ts <entry> <word>...`, so
 * `argv.slice(2)` opens with the entry's name, which every hint names.
 */

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { constants, hostname, userInfo } from "node:os";
import { cannotLoad } from "./fatal.ts";

try {
  const [{ main, manifestVersion }, { identify }, { query }, { INERT_HOOKS }] = await Promise.all([import("./main.ts"), import("../lock/child.ts"), import("../lock/query.ts"), import("../lock/run.ts")]);
  process.exitCode = await main(
    {
      argv: process.argv.slice(2),
      env: process.env,
      pid: process.pid,
      // No id where the system gives none: every place is then refused, never taken as another user's.
      uid: process.getuid?.() ?? -1,
      userInfo: () => userInfo(),
      platform: process.platform,
      // The manifest beside src/ in a clone, beside dist/ in an installed package: two levels above this file.
      version: () => manifestVersion(readFileSync(new URL("../../package.json", import.meta.url), "utf8")),
      execPath: process.execPath,
      host: hostname(),
      cwd: process.cwd(),
      now: () => Date.now(),
      after: (ms, done) => {
        const timer = setTimeout(done, ms);
        return () => {
          clearTimeout(timer);
        };
      },
      probe: (pid) => {
        process.kill(pid, 0);
      },
      spawn: (command, args, options) => spawn(command, [...args], options),
      identify: (pid, timeoutMs) => identify(pid, timeoutMs),
      query,
      on: (signal, handler) => {
        process.on(signal, handler);
      },
      signalNumber: (signal) => constants.signals[signal],
      token: () => randomUUID(),
      stdout: process.stdout,
      stderr: process.stderr,
    },
    // No race pause: only a test races two runs.
    { hooks: INERT_HOOKS, settingsFile: undefined, wire: (env) => ({ env, racePauseMs: 0 }) },
  );
} catch (error) {
  // Only a module that cannot load comes here: `main` turns every other failure into its own line.
  process.stderr.write(cannotLoad("machine-gate", error));
  process.exitCode = 2;
}
