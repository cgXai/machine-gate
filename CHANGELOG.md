# Changelog

Every notable change, in the form of [Keep a Changelog](https://keepachangelog.com), versions following
[Semantic Versioning](https://semver.org).

<!-- versioning:begin -->
**What is versioned:** the command line (its options, its class words and its usage), the exit codes, the settings
file's keys, modes and rules, the `<prefix>` variables, and the log's events and fields. **What is not:** the files of
the store and of the places, which carry no format yet (planned for 0.1.0), and the modules of `dist/`, the run module
and its hooks included. **Until 1.0, any release, pre-releases included, may break what is versioned.** Each break is
an entry of the changelog that opens with **Breaking**, naming the option, key, variable, exit code or log field it
changes; that rule is held by review, not by a check.
<!-- versioning:end -->

## [Unreleased]

### Added

- `machine-gate --version`, which prints the package's version whatever the settings hold (a manifest it cannot read
  said in one line, exit 1), and `-h` as `--help`; either among other words is refused, exit 2.

### Changed

- The mutation tests' bar of 0.1.0-alpha.1 is kept for 0.1.0-alpha.2: the job reports the mutants left alive without
  failing, and `gates/survivors.ts` fails it when `mutants-survived.txt` does not list exactly those the run left alive.
  The register lists 9, against 10 for 0.1.0-alpha.1; from 0.1.0 the job fails on any surviving mutant.
- A started command is passed `TERM` and `HUP` sent to `machine-gate`, and ends by them with its own code, where
  `machine-gate` passed no signal on and waited for the command to end; `INT` is still not passed on.
- `machine-gate --help` says where the settings are read, the exit codes, and that the README holds every setting,
  class and limit.
- A refusal the machine or its files cause (a store, a lock's directory, a place or the waiting room it cannot use, a
  disturber named as the lock's own process) ends with no `(see: machine-gate --help)` hint, which named a usage that
  says nothing of them; a usage error keeps it.
- The waiting line names what holds the run, a bound of the machine (`free memory under its floor`, `load over its
  ceiling`, `free disk under its floor`, or its reading unread) or the places held, and is said again when that bound
  changes; it gives the free disk to the hundredth, rounded down, and its floor in GiB (`free disk 12.29 GiB of at
  least 12.25 GiB`), where a disk over its floor could read as under it.
- The README plans Linux for 0.2.0: 0.1.0 is for macOS only.
- The README says how a project's own install is called: `node_modules/.bin/machine-gate`, through `npx` or a
  package script.
- The README and the changelog state in one text what the package versions (the command line, the exit codes, the
  settings file, the variables and the log) and what not (the store's and the places' files, the modules of `dist/`),
  and that until 1.0 any release, pre-releases included, may break it, where they said breaks stopped at 0.1.0; that
  each break opens with **Breaking** is held by review.
- **Breaking**: a settings file with a mode named `base` (`[mode base]`) is refused, exit 2: `base` is the word
  `--mode show` prints when no mode applies. The README gives the line `--mode show` prints as it is, `<mode> (<how>)`,
  where it said the mode alone.
- **Breaking**: the disturbers file and `calm_process` refuse the programs the launcher runs (`sh`, `readlink`,
  `dirname`, `awk`) and the readings each waiting run makes (`memory_pressure`, `sysctl`, `df`), which the lock itself
  runs while a measure waits, as they refuse `node`. The README says that work outside the lock under one of those
  names, Node's included, is never seen by the measure guard.

### Fixed

- The README states what the runs that wait during a measure cost as measured: about as the square of the queue, 3.3%
  of one core for 5 waiting runs, 10% for 10 and 43% for 20 (the repository's `measurements/waiting-cost.txt`), where
  it said about 1.2% of one core for ten.
- A waiting run stopped by Ctrl-Z or a `SIGSTOP` no longer holds back every later run of its class, nor, as a
  measure, every light and heavy run: it is passed over while `ps` reads it as stopped, and takes its turn again
  once it runs. A measure that holds its place keeps the light runs out whatever its state. A run outside its own
  machine bounds is passed over too, where it held its class while it was first.
- Runs given different priorities files or urgent floors on one lock agree on one order: each run writes on its
  ticket the priority its own settings charge it at, and every run orders the queue from the tickets alone, where each
  charged every ticket by its own table and two runs could each count the other ahead, both waiting up to 3 hours.
  Runs of different versions on one lock are not supported before 1.0.
- The README says that a command's own 2 is passed on and reads as a refusal does, told apart by the refusal's
  `error:` line and the log, where it said that in a run 2 always means the command was not run; its exit codes are
  written from the code's one table.
- The register gate of the mutants left alive (`gates/survivors.ts`) fails on a mutant whose run crashed or did not
  end, and on an ignored one with no disable comment on the line before it that names its mutator and that
  `mutants-equivalent.txt` or `proof-bypasses.txt` lists, each in a `not judged:` line whatever the register says,
  where it passed every mutant but those that survived or that no test reaches; its doc and usage say that a mutant
  that timed out counts as detected and is not listed.
- `CONTRIBUTING.md` names the steps `pnpm check` runs and what CI runs besides, the register gate after
  `pnpm mutants` included, and says that a mutant that times out counts as detected, is not listed and is not compared
  between runs, where it said that every check ran and that a timed-out mutant was counted apart.
- `machine-gate --help` says that a command opening with a dash, not only with `--`, comes after a literal `--`.
- The comments of the shipped modules name only the commands the lock runs (`memory_pressure`, `sysctl`, `df` and
  `ps`, never `lsof` or `vm_stat`) and what the package holds, and tell of no code outside it.
- `--reserve` leaves its keeper from an installed package: the built entry named `keeper.ts`, which the package
  does not ship, so no keeper ran and the reservation's entry stayed until a later run found its process gone.
- The README links `CONTRIBUTING.md` in the repository at the version's tag: the package does not ship it, so the
  relative link broke in the installed package.
- The README gives the log's path as `log.jsonl` of the state directory, `state_dir` or the store beside a lock
  `<prefix>LOCK` names, not as the default path alone.
- A run whose start time `/bin/ps` cannot read is refused in a line of its own, naming `/bin/ps` and why a run
  needs it, exit 2, where it said that the lock program failed; the README documents that need under Start rules, in
  the exit codes and for a sandbox.
- The README says that a refusal (exit 2) writes no event of its own, where "every start, wait and end" read as
  every call.
- The launcher refuses a Node older than 22.18, or none on `PATH`, in a line of its own naming the Node it needs,
  where it said that the lock program failed; and a Node whose version it cannot read (nothing, a second line, a
  control character, anything but `v<major>.<minor>.<patch>` within 40 characters), quoting none of it, where an empty
  version passed and that program ran.
- The launcher and `engines` (`^22.18.0 || >=23.6.0`) refuse Node 23.0 to 23.5, which strip no types by default, so
  that a clone's TypeScript entry failed under them with a stack trace instead of one line and exit 2.
- The README says that the lock's own cost grows with the queue: at each poll every waiting run reads, with one
  `/bin/ps` each, the start time of every other waiting run, where the `poll` key's basis said one reading of the
  machine per poll.
- The README says that a run waiting more than 3 hours goes first within its class only: a waiting measure and a live
  reservation still hold it back, and the GPU slot goes by each class's order alone.
- The README says that a `#` after a value in the settings file is part of the value, not a comment.
- The README says that the `declared` field of each ticket file, like the rest of the store, is outside the package's
  versioning.
- The changelog of 0.1.0-alpha.1 lists as shipped a pid bound on Linux, above 4194303: that version runs on macOS only,
  where a ticket naming a pid above 99999 is left out, and the Linux bound comes with the Linux readers planned for
  0.2.0.
- The changelog dates 0.1.0-alpha.1 2026-12-26, the day its section was written: that version was tagged and
  published on 2026-12-30.
- The README shows the `<name>` of the idle-mark refusal and of `calm_process`'s range, which a page dropped as an
  unknown tag: the blocks it takes from the code write `<`, `>` and `&` as entities outside code spans.
- A floor's or the ceiling's file (`memory_floor_file`, `load_ceiling_file`, `disk_floor_file`, `light_slots_file`)
  is trimmed at its ends only, as the settings file trims a key's value, so that both accept the same values: a file
  of two lines or a value with a blank inside is no value, said, where every blank was removed and `8` then `12` read
  as a ceiling of 812, turning the load bound off in silence; a CRLF file reads as its value.
- A floor's or the ceiling's file never loosens its bound in silence: an empty file, which a writer that truncates
  then writes leaves for a moment, keeps the value in force (the settings' once the file could not be read, never the
  file's older value); a file removed after it gave a value is said once; and a text that is no value is said again
  each time it comes back after a value, where each of these gave the settings' value without a word. The README says
  how each case reads, and to write each file by rename.
- `--reserve` refuses a wrong word (its pid, its duration, its form) with its usage hint before it reads the lock's
  directory, where a lock's directory missing, another user's or writable by others was said first, without the hint.

## [0.1.0-alpha.1] - 2026-12-26

### Added

- `machine-gate`, a local scheduler that starts a command only when the machine has room for its class: `--light`
  (up to `light_slots` at once beside the heavy run), `--heavy` (one at a time) and `--measure` (alone), with `--gpu`
  for the one GPU slot. A command that cannot be started is found at its start, after its wait (exit 126 or 127): a
  known limit of this pre-release, a check before the wait planned for 0.1.0.
- A queue in arrival order within each class, a run waiting past its ageing going first; waiting runs whose process
  died removed by the next run, and a ticket naming a pid no process of the system can have left out, named on
  stderr, never kept as alive: above 99999 on macOS, whose `ps` refuses a larger pid with an error (measured on macOS
  26.5.2), above 4194303 on Linux, the most its kernel can give.
- Start rules on free memory, load and free disk, each set in the settings file, by a mode, or by a file the settings
  name. A reading that cannot be made holds every run until it can, said with its cause (a command that could not
  start, did not answer, exited with another status and its first error line, or printed no value) on the waiting
  line and in the log.
- A measure guard: a measure waits while a named disturber runs, and is invalidated (exit 75) when one starts during
  its run.
- Reservations (`--reserve <pid> --for <duration>`) that keep new light and heavy runs out while a process lives.
- Settings that could never hold are refused before any run, exit 2, the command not run: a lock under a directory
  every user can write (`/tmp`), where another user could hold or forge it; a disturber named as the lock's own
  process, which every run carries, so that a measure would wait on itself for ever; a poll under a tenth of a second
  or a reading's timeout under a second. The home the defaults sit under is read from the user database, never from
  `HOME`, and a relative or empty one is read as none.
- A settings file with modes and rules, its every key checked at load, and an event log appended per run, readable
  by its owner alone (mode 0600) whichever write makes it first.
- A store whose mutex is written aside and renamed into place, never flushed to the disk: a flush (on macOS, the whole
  drive's cache) would cost every run seconds on a busy machine; a mutex a power loss leaves without its time is
  broken at its directory's time plus the mutex's span instead, so it never holds the store longer. A check reads the
  mutex's directory and time before the clock, in whole milliseconds, so that a mutex made again during it is never
  read as made ahead of the clock and broken while held; a concurrency test of several processes changing one store
  holds it.
- Mutation tests in CI and before each release. For 0.1.0-alpha.1 alone (2026-12-25) they report the mutants
  left alive without failing, each listed in `mutants-survived.txt` as a known limit, and fail when that list differs
  from the mutants the run left alive: one it does not list, or one it lists that the run killed. From 0.1.0 they fail
  on any.
- Policy files the settings name, each read at every poll: `priorities_file`, a JSON table of path prefixes or session
  labels and whole priorities from 0 to 100, each run charged to its longest prefix (a malformed table is said once
  and ranks every run alike); `urgent_floor`, from which a light run ranks by its priority ahead of the light runs
  taken by arrival, ageing and grants still first; `heartbeat_file` and `heartbeat_max_age`, given together, whose
  file's age alone says whether the floors' writer lives, a stale or missing heartbeat, or one changed more than 5
  seconds ahead of the clock, holding every start under `stale_floor = closed` (the default; `ignore` reads the
  floors' files as usual), logged once as `stale`; and
  `hold_heavy_file`, absolute path prefixes outside which a heavy run waits out of the queue (wait kind `held`),
  logged once per turn as `held` and `rejoined`, its arrival kept, a missing or malformed list holding every heavy run.
- Each ticket file of the queue declares what its run needs, `declared`: one core, no memory, no time, for a reader
  of the queue that requires the field; this version's admission does not read it.
