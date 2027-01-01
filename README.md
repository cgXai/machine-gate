# machine-gate

> **Pre-alpha (0.1.0-alpha.1): not for production.** macOS only; Linux is planned for 0.2.0.
> Until 1.0, any release may break: see [Versioning](#versioning).
> What is not done yet is listed under [Known limits](#known-limits).

Starts a command only when the machine can take it.

No support promise: it is shared as it is, to be adapted freely; issues and pull requests are welcome.

`machine-gate` wraps a command. It waits until the machine has room for it, then runs it unchanged and gives back its
exit code. It never kills or pauses anything: it only decides when a command may start.

## The problem

One workstation now often runs several AI coding agents at once, and each one starts its own builds, test suites and
browsers. Started together, they fill memory, swap, and slow every one of them down; sometimes the disk fills up too.
Timing runs suffer most: a benchmark taken while another agent compiles measures the other agent.
`machine-gate` puts every such run in one queue, sorted into classes, and lets a run start only while memory, load and
disk are within the bounds you set.

## 60 seconds

In one terminal, a heavy run takes the machine:

```console
$ machine-gate --heavy make test
```

In a second, another heavy run waits for it, says why once, then starts when the first ends:

```console
$ machine-gate --heavy cargo build
machine-gate: waiting, heavy (the places it may take are held, free memory 41% of at least 30%, free disk 88.40 GiB of at least 12 GiB, load 6.12 of at most 15, lock held by: make test)
```

The line's wording is the code's; its numbers above are illustrative. It is said again when the reason it gives
changes (a disturber running, a light run, the light slots' count, the queue ahead, the bound of the machine that
holds it: free memory, load or free disk, then none), never per poll; its
readings are those of the poll that said it. A reading the lock cannot make shows as `?`, followed by why
(`free memory ?% of at least 30% (it cannot be read: memory_pressure could not start (ENOENT))`), and the run waits
until it can read it. A light run does not wait for the heavy one (two
light runs may go beside it), and a timing run waits until no light or heavy run is going, while no new one starts:

```console
$ machine-gate --light eslint src
$ machine-gate --measure ./bench.sh
```

Every start, wait and end is one JSON line in `log.jsonl` of the state directory: the settings' `state_dir`
(`~/.local/state/machine-gate` by default), or, beside a lock `<prefix>LOCK` names, `<prefix>STATE_DIR` or the lock's
path with `.state` added. A refusal (exit 2) is said on stderr only and writes no event of its own. Each line is
appended outside the store's mutex so that a busy store drops none; a wait's record gives each reading it could not make
as `null`, with why under `unread` (`"unread": {"memory": "memory_pressure could not start (ENOENT)"}`); a log that
cannot be written is said once on stderr, and the run goes on. The log grows without bound (no rotation in 0.1.0): remove
or rotate it yourself.

## Install

macOS and Node 22.18 or later, and 23.6 or later on the 23 line, the first there that strips types by default
(https://nodejs.org/en/blog/release/v23.6.0). The checks run under Node 22.18.0 and 26.15.1 (the current LTS); a
Node between or after, 23.0 to 23.5 apart, is promised by `engines`, not tested. The launcher is a POSIX `sh` script; it refuses a missing or older Node, or one
whose version it cannot read (anything but one line of `v<major>.<minor>.<patch>`, at most 40 characters), with one
line and exit 2, the command not run.

From npm:

```sh
npm install --global machine-gate
machine-gate --light echo hello
```

In one project instead, `npm install --save-dev machine-gate` puts the command at `node_modules/.bin/machine-gate`, the
one `npx machine-gate` and a package script's `machine-gate` run.

From a clone (Node runs the TypeScript sources directly, and the tool has no dependencies):

```sh
git clone https://github.com/cgXai/machine-gate.git
cd machine-gate
./machine-gate --light echo hello
```

`pnpm install --frozen-lockfile`, with pnpm as `packageManager` names it, is needed only to run the checks.

## Known limits

What this pre-alpha does not do yet, each planned for 0.1.0 unless it says otherwise:

- **macOS only.** Linux readers are planned for 0.2.0: memory, load and disk, and the largest pid a process can have
  (macOS's 99999, `PID_MOST`; Linux's, below `pid_max`, at most 4194303).
- **Waiting runs keep polling during a measure.** While a measure holds the machine, every waiting run still reads the
  machine and the start time of each other waiting run at each poll (5 seconds by default), so their cost grows about
  as the square of the queue: 3.3% of one core for 5 waiting runs, 10% for 10 and 43% for 20, measured on 2027-01-01 on
  one Mac at rest with the built package's entry (the repository's `measurements/waiting-cost.txt`: the user and system
  time of the waiting runs over a two-minute measure, less the time the same runs take with nothing to wait for; one
  run per count, no confidence interval, and an earlier campaign the same day differed by -27% to +12%). They are to go
  quiet while a measure waits or runs.
- **The lock's own cost grows with the queue.** At each poll, every waiting run reads the machine, then the start
  time of every other waiting run, one `/bin/ps` each, to tell a live waiter from a gone one (a light or heavy run also
  reads so each entry of the waiting room): n waiting runs start about n × n of these readings between them at each
  poll. One reading of the processes per poll, whatever the queue, is planned; its release is not set yet.
- **No status command.** The waiting line of each run, and the event log, are the only views of the queue.
- **How short a burst of a disturber admitted idle goes unseen** is not measured yet.
- **No `recipes/` yet** (a pre-push hook, CI, several coding agents on one workstation).
- Other limits, some of them also planned for 0.1.0, are under [What it does not do](#what-it-does-not-do).

## Run classes and the queue

You give each run a class. With no class flag, a run is heavy, or of the class `MACHINE_GATE_CLASS` names.
`machine-gate --help` prints every form of the command line, where the settings are read, the exit codes and a
pointer to this README, and still prints it when the settings or a variable are
refused (exit 2 then, the refusal on stderr); `-h` is `--help`. `machine-gate --version` prints the package's version,
whatever the settings hold. Any other word opening with a dash before the command is refused (exit 2), and so is
`--help`, `-h` or `--version` among other words; a command that itself opens with a dash comes after a literal `--`.
A usage error ends with where the usage is, `(see: machine-gate --help)`; a refusal the machine or its files
cause (a store, a lock's directory or a place it cannot use) names the cause and gives no such hint, which cannot help.

| Class | Runs beside | Meant for |
|---|---|---|
| `--light` | up to `light_slots` light runs (2 by default, 1 to 8), beside one heavy run | lint, one package's tests, a type check |
| `--heavy` | the light runs; one heavy run at a time | full test suites, large builds, mutation testing |
| `--measure` | nothing: it takes the place heavy runs take, so it waits until no heavy and no light run is going | benchmarks and timings that need a quiet machine |

- **The queue.** Waiting light and heavy runs take their turn in arrival order within their class, unless
  priorities rank them (`priorities_file`, below): each run is charged by its own settings and writes its charge on its
  ticket, and every run orders the queue from the tickets alone. A light or heavy run waiting more than 3 hours goes first
  within its class: a waiting measure and a live reservation still hold it back for as long as they last, a reservation
  made again at its end included, and the GPU slot goes by the order of each class alone, so a heavy GPU run may wait
  while light GPU runs take the GPU in turn. Measures are not ranked: two waiting measures race at their next poll, so
  the later one may start first. A run whose waiting process has died is removed from the queue by the next run that reads it. A
  waiting run whose process is stopped (Ctrl-Z, or a `SIGSTOP`) is passed over while `ps` reads it as stopped, its
  place in the queue kept for when it runs again; so is a waiting measure, never one that holds its place, which
  keeps the light runs out whatever its state. Its state is read, not judged by how long it has gone without
  polling, since a live run's time between two polls grows with the queue: a reading that fails, or a state `ps`
  does not name, counts the run as waiting, so that a stop can only change the order, never let two runs hold one
  place. A run outside its own bounds (its own load ceiling, its own window) is passed over too while it is.
- **A waiting measure holds back new runs.** While a measure waits, no new light or heavy run starts, so the machine
  drains for it.
- **`--gpu`.** Beside a class, it makes the run one GPU run at a time machine-wide.
- **`--reserve <pid> --for <duration>`.** A campaign of several measures reserves the machine for the process `<pid>`:
  while it lives and until the end (at most 4 h; `90m`, `4h`), no new light or heavy run starts; measures still run.
- **A crashed wrapper.** If the `machine-gate` process dies while its command still runs, the place stays held until the
  command ends (the command is told apart from a reused pid by its start time). A place whose holder and command are both
  gone is freed by the next run. There is no unlock command to run by hand.
- **Signals.** A signal (`INT`, `TERM`, `HUP`) ends a waiting run at once, with 128 + the signal's number and one line
  saying the command was not run. Once the command has started, the place stays held until the command ends, and
  `machine-gate` passes `TERM` and `HUP` on to the command's own process, then waits for it and gives back its exit code
  (143 for a command `TERM` ended). `INT` is not passed on: Ctrl-C in a terminal already reaches the command, since the
  terminal signals its whole foreground job, and a second copy reads to many tools as a forced stop. A command that
  leaves children of its own passes the signal on to them itself, or not; to reach them all, signal the job's process
  group (`kill -TERM -<pgid>`, the group `ps -o pgid= -p <pid>` gives for `machine-gate`'s pid). Only a `KILL` ends
  `machine-gate` before its command; the command then outlives it and keeps its place until it ends.
- **Nested calls.** A command started by `machine-gate` that calls `machine-gate` again with the same prefix and lock
  is refused (exit 2): it would wait on its own parent. A nested call with another lock or another prefix is not
  refused: it waits for that lock as any run does, even when two prefixes name one lock.

## Start rules

Before it waits, a run reads its own start time with `/bin/ps -o lstart= -p <pid>`, by that absolute path: its place
names its pid and that start time, so that a pid the system reuses after a crash never passes for it. Where `/bin/ps`
cannot run (a sandbox that forbids it, a process limit) or lists no process of that pid, the run is refused, exit 2,
the command not run, in one line, the first form or the second:

```text
error: machine-gate: /bin/ps cannot read this run's start time (pid <pid>): <why>; a run needs /bin/ps, to tell its own place from one a reused pid holds; the command was not run
error: machine-gate: /bin/ps lists no process of this run's pid (<pid>), so its start time cannot be read; a run needs /bin/ps, to tell its own place from one a reused pid holds; the command was not run
```

A run starts only when free memory, load and free disk are within their bounds, read again at every poll (every 5
seconds by default), on macOS by `/usr/bin/memory_pressure` (its free percentage), `/usr/sbin/sysctl -n vm.loadavg`
(the 1-minute load) and `/bin/df -k /`, each by that absolute path under the C locale, never a program of your `PATH`
nor numbers your locale writes with a decimal comma. A reading it cannot make holds every run until it can, shown as
`?` in the waiting line: free memory or free disk unless that floor is 0, the load unless the load bound is off
(`load_ceiling = off` in the settings, `<prefix>LOAD_CEILING=off`, or `off` in the ceiling's file), which starts every run
whatever the load.

A measure also waits while a *disturber* runs: a process whose name (the last part of its command's path, as `ps`
shows it) the disturbers file names exactly. That file (`disturbers_file`) holds one name per line; blank lines and
lines starting with `#` are left out, and a line holding any of these refuses the file (the first that holds is said):

<!-- disturbers-refusals:begin -->
- a control character;
- blanks around the name;
- a slash, where a name is a basename;
- a character ps does not print as is, outside printable ASCII;
- a process the guard itself starts at each reading;
- a process the lock itself runs while a measure waits (its Node and launcher, the waiting runs' readings, a reservation's keeper);
- a blank then #, which starts no comment after a name;
- an idle mark, which this file does not read: a mode of the settings tolerates an app (tolerate = &lt;name&gt;);
- given twice;
<!-- disturbers-refusals:end -->

The calm process (`calm_process`) is one more disturber, held to the same rules: naming it in the file too refuses the
file as given twice. Before it writes anything, a measure with disturbers reads the processes once and refuses, exit 2,
a disturber named as the lock's own process in that reading, whatever its Node is called: every run carries that
process, so the measure would wait on itself for ever. A disturbers file the settings name must exist: while it is missing, every measure is refused (light
and heavy runs go on); the one `MACHINE_GATE_DISTURBERS_FILE` names may be missing, and then names none. If a disturber starts while the measure runs (checked every `shared_poll`, 2 seconds by default, and once after the
end), the measure is invalidated: it runs to its end, then exits 75. The limits of that guard are listed below.

Measures wait in `<lock>.measure/`, one entry per waiting measure; the directory itself stays once they are gone.

## Settings

`machine-gate` reads one settings file: the one `MACHINE_GATE_SETTINGS` names, else
`$XDG_CONFIG_HOME/machine-gate/settings`, else `~/.config/machine-gate/settings`. `MACHINE_GATE_SETTINGS` is read before
any settings, so its name is fixed: `prefix` never renames it. It holds `key = value` lines and `#`
comments (a `#` starts a comment only as the first character of a line other than a blank: after a value it is part of
the value, so that `disturbers_file = d # x` names the file `d # x`), every key below known and given at most once, its
value in its range; anything else is refused with one `error:` line naming the file and the line, exit 2, the command
not run; that line starts with the default name, `machine-gate`, since the refused file's own `name` is not read. An empty file, or a missing per-user file, means the
defaults; a file `MACHINE_GATE_SETTINGS` names that does not exist is refused, exit 2, so that a mistyped name never
runs on the defaults, out of the lock the others share. A path is absolute, under `~/`, or relative to the settings file's directory.
`~/`, and every default path under it, is the home directory the system's user database gives, not `$HOME`, so that
a run cannot leave the lock the others share by changing `HOME`. To try it in a sandbox, name a settings file with
`MACHINE_GATE_SETTINGS` and give `lock`, `state_dir` and every other path in it as absolute paths in the sandbox,
and let the sandbox run `/bin/ps`, which every run needs (see Start rules).

The run classes are mechanism, fixed. What is yours is in the file: the bounds, the slots, the disturbers, the modes and
the rules that choose them, and the names: `prefix` sets the prefix of every variable below, and `name` the word every
message starts with (after `error: ` for an error). Two outputs are not messages and carry no name: `--help` prints the
usage under the command as you ran it, and `--mode show` prints one line for a script to read, `<mode> (<how>)`: the
active mode, or `base` when no mode applies (so no mode may be named `base`), then what chose it; `--mode set` and
`--mode clear` print nothing on success. Three lines come before any settings are read, so they say `machine-gate` whatever `name` is: the launcher's
refusal of a missing or too old Node, a module that cannot load, and an error in the settings file itself; a failure
whose settings cannot be read after it says `machine-gate` too.

A disturber may be tolerated by the active mode (`tolerate`): a measure then starts beside it while it is idle.
`tolerate` acts only on names the disturbers file holds (a name that is no disturber holds nothing back anyway), and it
may stand in the base as well as in a mode. Idle is judged on its app bundle only: the CPU share, as `ps` reads it, of
the processes whose command's path holds `/<name>.app/` anywhere (`/Applications/<name>.app/Contents/MacOS/<name>` and
its helpers), summed, under `idle_share`. A tolerated process that runs outside any `<name>.app/` bundle is never judged
idle, so it still holds measures back. That detector, macOS's, is the only one. The calm process (`calm_process`) is
never tolerated. A measure held back by a tolerated disturber says why: busy, with its share and the bound, or outside
its bundle. For example, with `Media Player` in the disturbers file:

```ini
[mode away]
tolerate = Media Player
idle_share = 1.5
```

`machine-gate --mode set away` then lets a measure start beside an idle `Media Player.app`.

**Modes.** A `[mode <name>]` line begins a section that sets, over the base keys above it, the keys marked "In a mode"
below; a section may be empty. Each section is checked as the base is, a key given once per section, a mode once per
file. `machine-gate --mode set <name>` makes a mode active over every rule, `--mode clear` returns to the rules, and
`--mode show` prints the active mode or `base` with what chose it in parentheses; an unknown mode is a usage error
naming the modes. The mode set by hand is kept in the file `mode` of `state_dir`, so every settings file that shares a
state directory shares it. The run chooses the active mode at each poll; a measure keeps the mode it was admitted under.

**Rules.** A `[rules]` line, given once, begins the rules, one per line, `<kind> = <argument> -> <mode>` or
`default = <mode>`, read in order, the first that holds choosing the mode. Each names a mode the file defines; a rule
after the default is refused, and so is an unknown kind. With no rule holding, or none given, the base applies. A rule
whose processes cannot be read stops the list and the base applies, said once while it stays so.

<!-- settings-rules:begin -->
| Rule | Holds | Example |
| --- | --- | --- |
| `running = <names> -> <mode>` | while a process of one of the names, separated by commas, runs (its basename as `ps` lists it, compared exactly) | `running = Media Player, Chat -> shared` |
| `window = HH:MM-HH:MM -> <mode>` | from its first minute, local time, up to but not including its last, crossing midnight when the end comes first | `window = 22:00-07:00 -> night` |
| `default = <mode>` | always: the last rule | `default = away` |
<!-- settings-rules:end -->

A window reads the local time of each run's own process, as its `TZ` sets it: two runs started in different time zones
may choose different modes at the same instant. On a day the clock changes, a local minute the change skips never
comes (a window starting at 02:30 in Paris on its spring day starts at 03:00 at the earliest), and one it repeats comes
twice.

<!-- settings-keys:begin -->
| Key | Type | Default | Range | Example | In a mode | Basis |
| --- | --- | --- | --- | --- | --- | --- |
| `prefix` | prefix | `MACHINE_GATE_` | a prefix is a capital letter, then capitals, digits and underscores, ending in _, 64 characters at most | `ACME_GATE_` | no | the tool's name, as its variables are written |
| `name` | name | `machine-gate` | a name of lowercase letters, digits and hyphens, starting with a letter, 40 characters at most | `acme-gate` | no | the tool's name |
| `lock` | path | `~/.local/state/machine-gate/lock` | a path as for `path`, whose last part is a name: not `~`, `.`, `..`, nor ending in `/` | `~/.local/state/acme-gate/lock` | no | our choice: per user, under the state directory of the XDG Base Directory specification |
| `state_dir` | path | `~/.local/state/machine-gate` | a path: absolute, under `~/`, or relative to the settings file's directory | `~/.cache/acme-gate` | no | our choice: the state directory of the XDG Base Directory specification |
| `poll` | seconds | `5` | a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits | `1` | yes | our choice: a turn is taken within seconds, at one reading of the machine, and of each other waiting run's start time, per poll |
| `shared_poll` | seconds | `2` | a number of seconds from 0.1 to 86400 (one day): digits, then at most one point and three digits | `0.5` | no | our choice: a disturber that starts during a measure is seen within seconds |
| `read_timeout` | seconds | `10` | a number of seconds from 1 to 20: digits, then at most one point and three digits | `15` | no | estimate, to check: ps answered in well under a second on the machines it was measured on; the other readings are not measured |
| `idle_share` | number | `2` | a share of one core in percent, above 0 and at most 100: digits, then at most one point and one digit | `5` | yes | estimate, to check: an app at rest uses a few percent of one core at most |
| `memory_floor` | whole number | `30` | a whole percent from 0 to 100 | `25` | yes | estimate, to check: enough free memory that one more run does not push the machine into swap |
| `memory_floor_file` | path | none | a path: absolute, under `~/`, or relative to the settings file's directory | `~/.local/state/acme-gate/memory-floor` | no | none: no file |
| `load_ceiling` | number or off | `15` | a load: digits, then at most one point and two digits; or off, for no load bound, every run then started whatever the load, read or not | `8` | yes | estimate, to check: a count, not a share of the cores, set for a machine of about ten cores |
| `load_ceiling_file` | path | none | a path: absolute, under `~/`, or relative to the settings file's directory | `~/.local/state/acme-gate/load-ceiling` | no | none: no file |
| `disk_floor` | number | `12` | a number of GiB: digits, then at most one point and two digits | `20` | yes | estimate, to check: room for one more large build directory |
| `disk_floor_file` | path | none | a path: absolute, under `~/`, or relative to the settings file's directory | `~/.local/state/acme-gate/disk-floor` | no | none: no file |
| `light_slots` | whole number | `2` | a count of light slots from 1 to 8 | `3` | yes | our choice: two short checks beside one heavy run |
| `light_slots_file` | path | none | a path: absolute, under `~/`, or relative to the settings file's directory | `~/.local/state/acme-gate/light-slots` | no | none: no file |
| `disturbers_file` | path | none | a path: absolute, under `~/`, or relative to the settings file's directory | `~/.config/machine-gate/disturbers` | no | none: no disturbers |
| `calm_process` | text | none | a process name as ps prints it, never a control character; nor blanks around the name; nor a slash, where a name is a basename; nor a character ps does not print as is, outside printable ASCII; nor a process the guard itself starts at each reading; nor a process the lock itself runs while a measure waits (its Node and launcher, the waiting runs' readings, a reservation's keeper); nor a blank then #, which starts no comment after a name; nor an idle mark, which this file does not read: a mode of the settings tolerates an app (tolerate = &lt;name&gt;) | `Backup Agent` | no | none: no calm process |
| `tolerate` | names | none | a list of process names, separated by commas, each given once, each as a process is (calm_process) | `Media Player, Chat` | yes | none: no app tolerated |
| `priorities_file` | path | none | a path: absolute, under `~/`, or relative to the settings file's directory | `~/.config/acme-gate/priorities.json` | no | none: every run of the same priority |
| `urgent_floor` | whole number | none | a whole number from 0 to 100: digits only, no sign, point, exponent or leading zero | `70` | no | none: light runs by arrival alone |
| `heartbeat_file` | path | none | a path: absolute, under `~/`, or relative to the settings file's directory | `~/.local/state/acme-gate/heartbeat` | no | none: the floors' files read whatever their writer's state |
| `heartbeat_max_age` | seconds | none | a whole number of seconds from 1 to 86400 (one day): digits only, no sign, point, exponent or leading zero | `180` | no | none: given with heartbeat_file, and only with it |
| `stale_floor` | closed or ignore | `closed` | closed or ignore | `ignore` | no | our choice: a writer that stopped can no longer raise a floor, so its stale floors hold every start |
| `hold_heavy_file` | path | none | a path: absolute, under `~/`, or relative to the settings file's directory | `~/.config/acme-gate/heavy-prefixes` | no | none: every heavy run may start |
<!-- settings-keys:end -->

**The floors' files.** `memory_floor_file`, `load_ceiling_file`, `disk_floor_file` and `light_slots_file` are read
again at every poll, each holding one value as its key takes it, trimmed at its ends as a key's value is:
`echo 30 > file` reads as 30, while a file of two lines (`8` then `12`) or a value with a blank inside is no value,
never one number made of both. A file that holds no value gives its key's value (the variable's, else the
settings'), said on stderr once, and again each time such a text comes back after a value. A file that cannot be
read gives the key's value too, which is then the value in force, said once while its cause stays the same. An empty
file keeps the value in force, so that a poll that falls between a writer's truncate and its write changes nothing.
A file removed gives the key's value, said once when the file gave the value in force. Write each file by rename
(write a file beside it, then `mv` it over), so that a poll never sees it half written; remove it to go back to the
key's value.

**Policy files.** Four keys name files the run reads again at every poll, so that a change takes effect without a
restart. Each is refused at load in any form but its own, with one line naming the settings file and the line; a file
that turns bad while runs wait is said once, on stderr, with its own file and line.

- `priorities_file`: one JSON object, each key a path prefix or a `<prefix>SESSION` label, each value a whole
  number from 0 to 100 (no sign, point, exponent or leading zero), as `{ "/work/alpha": 80, "/work/beta-": 20 }`. A
  run is charged to the longest key its session (its checkout, or its `<prefix>SESSION`) starts with, at its end, at a `-`
  or a `/`, or anywhere when the key itself ends in one of them, so that `/work/alpha2` is never charged to `/work/alpha`. Heavy runs then go by priority, then
  arrival; light runs by arrival alone, unless urgent (`urgent_floor`). A run is charged by its own table, which a
  run given another table reads from its ticket: two runs given different tables, or one edited while they wait, still
  agree on one order. Runs of different versions on one lock are not supported before 1.0: an older version charges
  every ticket by its own table. A missing, unreadable or malformed table is said once and ranks every
  run alike: a bad table only drops the order, it never stops a run. A table with a negative or fractional priority is
  malformed, so one carried over from another tool is checked against this range first.
- `urgent_floor`: a light run charged at this priority or above ranks by its priority ahead of the light runs taken
  by arrival. A run waiting more than 3 hours, and a granted turn, still go first. Each of these keys does nothing
  until it is set: without `urgent_floor` no light run is urgent, and without `priorities_file` the priorities come
  from an embedder's hook or are all equal, so a policy that relies on them sets every key it needs, and a test of
  its settings file holds them set.
- `heartbeat_file` with `heartbeat_max_age` (both or neither): a file the floors' writer touches at every tick. Its
  last change alone says whether the writer lives: the floors' files (`memory_floor_file` and its siblings) keep their
  own meaning and may be rewritten only when their value changes, so their age says nothing. A heartbeat older than
  `heartbeat_max_age` seconds, missing, or changed more than 5 seconds ahead of the clock (a clock stepped back, a
  file touched in the future, which would otherwise keep a dead writer fresh) is stale. Under `stale_floor = closed`, the default, a stale heartbeat
  reads the memory floor as 100% and holds every start, logged once as a `stale` event with its age; it fails closed
  because a writer that stopped can no longer raise a floor when the machine fills. `stale_floor = ignore` reads the
  floors' files as usual. A writer paused on purpose for longer than `heartbeat_max_age` turns its heartbeat stale
  too, by design: every start is held, and a `stale` event logged, until it beats again. Nothing in machine-gate
  raises an alarm on a `stale` event; whoever runs the writer watches the log for it, since a stopped writer cannot
  raise its own.
- `hold_heavy_file`: one absolute path per line (blank and `#` lines left out). A heavy run whose working directory
  is under none of them waits, out of the queue so that it holds no other heavy run back, as a `held` wait said once;
  light runs and measures go on. Each turn out of the queue is logged once as a `held` event with its reason, and each
  turn back as `rejoined`, so that the log shows a run waiting alone. It keeps its arrival, and so ages while held: the
  list decides whether a run may go, not its turn, and one held for more than 3 hours goes first once admitted. A
  missing or malformed list holds every heavy run, said once, so that a broken list never admits all.

A `~/` path that cannot be read for want of a home is refused for `heartbeat_file` and `hold_heavy_file`, as for the
lock, since leaving either unset would loosen what it guards.

**Where the lock lives.** The lock's directory must be yours and writable by no one else: a lock in `/tmp`, or in any
directory another account may write in, is refused before anything is read or written, since another account could
make the lock's name there first; so is a link at one of the lock's places, its target left as it is. The places and the files the lock writes are for you alone
(`0700` and `0600`), since they hold each run's command line. The default is under your own state directory, so that
no other account takes part: our choice, because a per-user path needs no trust between accounts. Several accounts
cannot share one lock (not supported in 0.1.0).

Each variable is the settings' prefix followed by its name; it overrides what the settings give. `SESSION` is a label
only.

<!-- settings-variables:begin -->
| Variable | What it sets |
| --- | --- |
| `<prefix>LOCK` | The lock, in place of the settings': an absolute path; its store is then beside it, its path with `.state` added |
| `<prefix>STATE_DIR` | The store's directory, beside a lock `<prefix>LOCK` names in place of the settings' only |
| `<prefix>POLL` | The waiting poll in seconds, in place of the settings' |
| `<prefix>CLASS` | The class of a run given no class flag: light, heavy or measure |
| `<prefix>HELD` | Set by the lock for its command: the lock and the supervisor's pid, by which a nested run under the same lock is refused |
| `<prefix>GPU` | Set by the lock for a run that holds the GPU slot (`--gpu`): the slot and the supervisor's pid |
| `<prefix>SESSION` | The run's label in the log and the queue, its checkout when unset |
| `<prefix>LOAD_CEILING` | The load ceiling, in place of the settings' (the ceiling's file still wins) |
| `<prefix>LOAD_CEILING_FILE` | The load ceiling's file, in place of the settings' |
| `<prefix>MEMORY_FLOOR_FILE` | The memory floor's file, in place of the settings' |
| `<prefix>DISK_FLOOR_FILE` | The disk floor's file, in place of the settings' |
| `<prefix>LIGHT_SLOTS_FILE` | The light slots' file, in place of the settings' |
| `<prefix>DISTURBERS_FILE` | The disturbers file, in place of the settings' (it may then be missing) |
| `<prefix>CALM_PROCESS` | One more process a measure waits on, in place of the settings' |
<!-- settings-variables:end -->

An example, for a machine shared with a music player and a browser, quieter at night:

```ini
light_slots = 2
disk_floor = 20
disturbers_file = ~/.config/machine-gate/disturbers

[mode shared]
light_slots = 1

[mode night]
load_ceiling = 24

[rules]
window = 22:00-07:00 -> night
running = Media Player, Web Browser -> shared
```

## What the measure guard does not do

The guard watches only the disturbers it is given: a measure with none (no `disturbers_file`, and no calm process) runs
unguarded, said by one line on stderr when it starts (`this measure runs unguarded`) and by `guarded: false` in its
`started` record. The guard observes the processes `ps` lists at each reading, and nothing between readings:

- the detector is the truth only for the processes alive at a reading: a disturber that starts and exits between two readings, `shared_poll` apart (2 seconds by default), is invisible by design;
- a disturber is known by its pid and its name: the same disturber started again under the very pid the start saw for it passes for the one admitted;
- the measured command's own descendants are left out: a process whose parents, followed within one reading, lead to the command the lock started. A process it leaves running when its parent ends is taken by launchd (pid 1) and counts from then on like any other, which fails safe; a walk up the parents that meets a cycle or a parent the reading does not list ends there, the process counted;
- macOS `ps` prints a name in parentheses, `(name)`, for a process it cannot read further, which a zombie or an exiting process is: such a line never matches the name, so a disturber in that state is not seen. A live process was not seen so (a listing of 2026-12-23, on one Mac, held 38 live names with " (" inside them, none of that form);
- only a disturber's own executable is matched: a helper process, whose name is not on the list, is never one (the share of a disturber admitted idle counts every process of its bundle, helpers included);
- a line of `ps` the guard cannot read holds every measure, and invalidates a running one, while the process that prints it lives, said with the line (`ps line <k> unreadable: '<text>'`). In the C locale `ps` escapes control and non-ASCII bytes (a newline in a name prints as `\012`, on one line: probed on macOS on 2026-12-20 with `exec -a` and on 2026-12-21 with a process started through a link whose name holds a newline), so a well-formed listing has none; skipping the line could skip a disturber;
- a listing is taken as whole when it holds launchd (pid 1) and the lock's own process: a listing narrowed so that both stay visible would pass. None is known on macOS, where `/bin/ps` is setuid root, and a sandbox that hides other processes hides the lock too;
- any nonzero exit of `ps` voids a measure; under process churn it was not seen (2026-12-21, on one Mac under load: 300 runs of the guard's listing while 2,000 short `sleep` processes came and went, every one exiting 0);
- the share of a disturber admitted idle is `ps`'s `%cpu`, a decaying average, read once per reading: a burst between two readings may read under `idle_share` or have decayed by the next one, unseen. How short a burst goes unseen is unmeasured (listed under [Known limits](#known-limits));
- one threshold, `idle_share` (2% by default), both admits a measure beside an idle disturber and voids it: a disturber idling near it may admit a measure, then void it at the next reading, run after run;
- the shares are a second `ps` reading, milliseconds after the listing: they carry no control of their own (launchd and the lock), and a process that starts or ends between the two readings is in one only;
- a process the measured command starts inside the bundle of a disturber admitted idle counts in that disturber's share, which fails safe: it voids the measure as `turned busy`;
- the disturbers file is read once per run: a change while a measure waits takes effect at its next run;
- exit 75 alone does not tell an invalidated run from a command that itself exited 75, which the lock passes through like any other code: the `invalidated` field of the `ended` record, or the `measure invalidated` line on stderr, decides;
- its cost: one `ps` of every process every `shared_poll` (2 seconds by default), and one more for the shares while a disturber admitted idle runs beside the measure. Measured 2026-12-20 on one Mac under load (549 processes, five runs of `/usr/bin/time -p env LC_ALL=C ps -A -o pid=,ppid=,comm=`): 0.03 to 0.05 s of wall time, 0.00 s of user time and 0.02 to 0.03 s of system time per `ps`, about 1 to 1.5% of one core at one reading every 2 seconds; not yet measured on an idle machine;
- each reading is given `read_timeout` (10 seconds by default), the `ps` of each start time included, about 200 times what one took; a reading that hangs delays its poll, and the signals the run answers, by up to that bound, unless its command cannot be killed: one in an uninterruptible kernel wait holds the run until the kernel releases it (review only: no test can make such a wait);
- the lock's own processes are told apart by their names alone: `node`, the launcher's programs (`sh`, `readlink`,
  `dirname`, `awk`) and the waiting runs' readings (`memory_pressure`, `sysctl`, `df`) are never disturbers, so work
  outside the lock under one of those names is never seen, Node's test runners, type checkers and bundlers included;
  to hold such work back from a measure, run it through the lock;
- nothing else of the machine's use is watched, and no process is signalled, paused or asked anything, but the readings the guard starts, each killed past its `read_timeout`.

## Exit codes

<!-- exit-codes:begin -->
| Code | Meaning |
|---|---|
| 0 | `--help` or `-h`, `--version`, `--mode show`, `--mode set` or `--mode clear`, `--reserve`, done |
| the command's own | the command ran; its code is passed through unchanged, a 1 or a 2 among them |
| 1 | the `machine-gate` program itself failed while the command ran (a command's own 1 reads the same); or a sub-command that runs no command could not do its work: `--mode set` or `--mode clear` whose write the file system refused, `--reserve` whose write was refused or whose pid names no process or cannot be read, `--version` whose manifest cannot be read |
| 2 | the command was not run: a usage error (an unknown option among them), or a refusal before the start (a settings file it cannot use, no Node, one too old, or one whose version it cannot read, a system other than macOS, a program that cannot load, a nested call, a `/bin/ps` that cannot read the run's start time, a lock, store or place it did not make or others may write in, a store it cannot write for another reason than want of space); or the command's own 2 |
| 75 | a measure was invalidated by a disturber; rerun it. The command's own code is kept in the log and on the stderr line |
| 126, 127 | the command could not be executed, or was not found; the line quotes the system's own reason (`spawn <command> ENOENT`, `EACCES`). Found only at the start, after the wait (see What it does not do) |
| 128 + n | a signal `n` ended the run while it waited, or ended the command (the command's own code) |

A store that cannot be written for want of space (a full disk, a quota reached) is no failure: the run waits, said as
any wait, and goes once it can write. A store removed while a run waits is made again once; removed again, the run ends
with 2.

These codes depart on purpose from a common convention that gives every failure but a usage error 1: a refusal of
`machine-gate`'s own is 2, so that a caller tells it apart from the command's own 1, which it passes on. A command's
own 2 is passed on too and reads as a refusal does; the refusal's one `error:` line, and the log, which records a
command's start, tell them apart.
<!-- exit-codes:end -->

Every error is one line on stderr, starting `error:`.

## What it does not do

- **It kills nothing and pauses nothing.** It only refuses to start a run. A run already going is never touched.
- **No hard memory limits.** It reads free memory before a start; it cannot stop a run from growing after it.
- **No memory attribution per agent.** It does not know which agent uses what.
- **macOS only.** On any other system it refuses with one line and exit 2.
- **No reservation of cores or memory per run.** Classes, not budgets.
- **No check of the command before the wait.** A command that cannot be started (a typo, a tool not installed, a
  relative path from the wrong directory) is found only when its turn comes: it waits its full turn, then exits 126
  or 127. A check before the wait is planned for 0.1.0.
- **No sharing of a state directory across versions.** The files of its store and its places carry no format yet
  (planned for 0.1.0): stop every run of the old version before you switch, so that no two versions read one store.
  Each ticket file holds a `declared` field, what its run needs (one core, no memory, no time), kept for another reader
  of the same queue and not read by the admission; like the rest of the store, it is outside the package's versioning.

## Mechanism versus policy

`machine-gate` ships the mechanism: classes, the queue, the start rules, the measure room, reservations, modes and
rules, the log. The policy is yours: which commands are light or heavy, the bounds, which processes disturb a measure,
which mode holds when. The defaults are starting points, not advice for your machine: the Basis column of the keys' table says where each comes from, and which are estimates still to check.

The package is a command, not a library: it ships no types and no module entry. Its run module
(`machine-gate/dist/lock/run.js`) takes hooks a program could give it (a sweep at each poll, a command of its own, a
turn ahead of the queue, the priorities waiting runs are ranked by, which a `priorities_file` overrides); the
`machine-gate` command runs with none.

## Versioning

<!-- versioning:begin -->
**What is versioned:** the command line (its options, its class words and its usage), the exit codes, the settings
file's keys, modes and rules, the `<prefix>` variables, and the log's events and fields. **What is not:** the files of
the store and of the places, which carry no format yet (planned for 0.1.0), and the modules of `dist/`, the run module
and its hooks included. **Until 1.0, any release, pre-releases included, may break what is versioned.** Each break is
an entry of the changelog that opens with **Breaking**, naming the option, key, variable, exit code or log field it
changes; that rule is held by review, not by a check.
<!-- versioning:end -->

## Contributing

See [CONTRIBUTING.md](https://github.com/cgXai/machine-gate/blob/v0.1.0-alpha.1/CONTRIBUTING.md), in the repository.

## License

Licensed under either of the [Apache License, Version 2.0](LICENSE-APACHE) or the [MIT license](LICENSE-MIT), at
your option.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in this project by you,
as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
