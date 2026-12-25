/**
 * A reservation's keeper entry: wires the real process to `keep` (`../lock/keeper.ts`, which the tests measure), run
 * detached by the run that made the reservation as `node keeper.ts <entry> <line> <pid> <started> <until> <pollMs> <readTimeoutMs>`
 * (`keeperArgs`). A command entry point, so one of the clock readers the lint allows. It prints nothing (its output is
 * closed); exit 2 for arguments it does not read, 1 when it fails, and the reservation then stays until a later run
 * finds its process gone.
 */

import { rmSync } from "node:fs";

try {
  const [{ keep, keptOf }, { lives }, { fileText }] = await Promise.all([import("../lock/keeper.ts"), import("../lock/child.ts"), import("../lock/places.ts")]);
  const kept = keptOf(process.argv.slice(2));
  if (kept === undefined) {
    process.exitCode = 2;
  } else {
    await keep(kept, {
      read: (entry) => fileText(entry),
      remove: (entry) => {
        rmSync(entry, { force: true });
      },
      now: () => Date.now(),
      lives: (child, timeoutMs) => lives(child, timeoutMs),
      sleep: (ms) =>
        new Promise((done) => {
          setTimeout(done, ms);
        }),
    });
  }
} catch {
  process.exitCode = 1;
}
