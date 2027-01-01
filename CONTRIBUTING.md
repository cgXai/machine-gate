# Contributing to machine-gate

No support promise: it is shared as it is, to be adapted freely; issues and pull requests are welcome.

## Development

<!-- development:begin -->
Install with `pnpm install --frozen-lockfile` (pnpm as `packageManager` names it, Node as `.node-version` names it),
then run the checks with `pnpm check`, which runs `pnpm typecheck`, `pnpm lint` and `pnpm test` (the tests at
100% coverage), and the mutation tests with `pnpm mutants`. CI also runs `pnpm audit`, `pnpm build` and the pack gate,
and after `pnpm mutants` the register gate `gates/survivors.ts`, whose command `.github/workflows/ci.yml` gives: a
mutant is killed by the tests, times out or is refused by the compiler; one no test can kill is disabled by a
`// Stryker disable next-line <Mutator>: <reason>` comment on the line before it, listed with its reason in
`mutants-equivalent.txt` (or, as a reviewed bypass, in `proof-bypasses.txt`), which Stryker reports as ignored; and for
0.1.0-alpha.1 and 0.1.0-alpha.2 alone, a mutant that survived or that no test reaches is listed in
`mutants-survived.txt` (below). A
mutant whose run crashed or did not end, and an ignored one with no such listed comment, fails the gate whatever the
register says. A mutant that times out (Stryker's default time limit, not derived for this package) counts as
detected: it is not listed in `mutants-survived.txt`, and which mutants time out is not compared between runs, so a
survivor slow enough under load can pass as a timeout. A test that runs longer than vitest's own limit under a mutant
fails, and the mutant counts as killed. `pnpm mutants` runs two workers (`concurrency` in `stryker.config.json`): the TypeScript checker adds about 550 MB per worker, so six can exhaust a machine's memory
(measured at two workers on 2026-12-25: 37 min and a peak of 2.5 GB for the whole run; the slowdown against a run
without the checker at equal workers is not measured). The settings of both tools (`stryker.config.json`,
`vitest.config.ts`) and the package's scripts are held whole by `test/configs.test.ts`, and the sources the coverage
measures are the ones Stryker mutates (`test/disables.test.ts`), so a change of a setting edits its law in the same
change. Each development dependency, and why it is there:

- `typescript`: the types, checked by `pnpm typecheck` and built by `pnpm build`;
- `@types/node`: Node's types, at the floor `engines` names;
- `eslint`, `@eslint/js`, `typescript-eslint`: the lint policy of `eslint.config.js`;
- `eslint-plugin-jsdoc`: every item documented, every throw named;
- `vitest`: the tests;
- `@vitest/coverage-v8`: their coverage, held at 100%;
- `@stryker-mutator/core`, `@stryker-mutator/vitest-runner`, `@stryker-mutator/typescript-checker`: the mutation
  tests, and the type check that refuses a mutant the compiler would refuse.
<!-- development:end -->

## Releasing

<!-- release:begin -->
A release is a tag `v<version>` pushed on `main`, equal to package.json's `version`; the workflow
`.github/workflows/release.yml` checks it, builds and packs the package without any identity token, then publishes
the packed tarball from its `release` environment by npm's trusted publishing, with no npm token. Three settings it
relies on live on GitHub and on npm, not in this tree, so no test reads them: each is checked by hand before a
release (review only).

- The `release` environment exists and requires a reviewer's approval, so that no tag publishes by itself.
- Tags matching `v*` are protected: only the repository's owner may create them.
- The npm package's trusted publisher names this repository, the workflow `release.yml` and the environment
  `release`, and nothing else.
<!-- release:end -->

## The mutation tests' bar for 0.1.0-alpha.1 and 0.1.0-alpha.2

For these two pre-releases alone, `thresholds.break` in `stryker.config.json` is 0: the mutation job of CI and of the
release reports the mutants left alive without failing. The last full run (2026-12-31, on macOS, four workers, with the
type checker) left 9 mutants alive and 0 no test reaches, each listed in `mutants-survived.txt`, as many times as the
run has it; after each mutation run, `gates/survivors.ts` fails the job when that list differs from the mutants the run
left alive, one it does not list or one it lists that the run detected; a mutant whose run crashed or did not end, or
one ignored with no listed disable comment on the line before it, fails it too. Each is to be killed by a test or listed
as equivalent with its reason before 0.1.0. A test ties the bar to the version, so that 0.1.0 runs at 100.
