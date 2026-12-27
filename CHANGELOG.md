# Changelog

Every notable change, in the form of [Keep a Changelog](https://keepachangelog.com), versions following
[Semantic Versioning](https://semver.org). Before 0.1.0 a minor release may break: each such change is an entry that
opens with **Breaking**, naming the option, key, variable, exit code or log field it changes.

## [Unreleased]

### Added

- `heavy_slots` (1 by default) and its file, `heavy_slots_file` or `<prefix>HEAVY_SLOTS_FILE`, read at each poll: 1
  or 2 heavy runs at once. While it says 2, a heavy run takes a second place, `<lock>.heavy.2`, when the lock is
  held, a run given `--gpu` excepted, and only when both runs declared their cores and peak memory and both fit:
  their cores together at most the machine's less the light slots allowed now, its peak at most the free memory above
  the floor, read at admission and again once the place is made (a `second-heavy` record logs each verdict). A need
  left undeclared, or a size or free memory that cannot be read, keeps it shut, a reading's verdict naming its cause
  as the waiting line does. A third waits, and a measure waits
  while either place is held. Any other text is said once and ignored. The file needs `heavy_slots_max_age`: its 2
  counts only while it is strictly younger than that, so one its writer stopped writing, one changed in the future
  and one whose age cannot be read all read as 1, said once. Its text and its age are all the lock reads of it; a
  second heavy run already going is never stopped or paused when the file goes stale.
- `--cores <n>` (1 to 256) and `--memory <MiB>` (peak, 0 to 1048576), each at most once, or `<prefix>CORES` and
  `<prefix>MEMORY` where no flag is given: what a run declares it needs, written into its ticket's `declared` field,
  one core and no memory when nothing is declared, and into a file `declared` of each place the run holds, which
  holds only what was declared. A claim the lock trusts: nothing measures or enforces it.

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
