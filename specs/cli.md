# cli

## targets

- file, `file#Export`, folder or glob; several allowed
- no target: compares components changed since `--vs` ref, default `HEAD`
- skipped unless named as only target: tests, stories, sidecars, setup files
- skipped unless named as file: mocks, `node_modules`, `.next`, `.nuxt`,
  `build`, `dist`, `coverage` outside `src`, `app`, `components`
  - judged from the git top, same answer from every current folder
  - such a folder beside `package.json`: always output
- `.js` counts as component only when it contains JSX
- missing file: error names closest existing component
- folder or glob without component: error names a component that exists
- targets run one after another in one browser

## options

- `--vs <ref>`: see comparing
- `--json`: array of reports on stdout; nothing changed → `[]`
  - every entry has same fields; `error`, `scaling`, `before`, `change`, `at`
    left out when there is none
  - `version`: of 120fps; `browserVersion`: of browser that measured
  - run aborts (wrong usage, no browser, …): one entry, verdict `error`,
    empty `file`; message on stderr too
  - numbers: one decimal
- `--init`: writes sidecar `<name>.120fps.<ext>` with made up props
  - never overwrites
  - a file that fails is named, the rest is written, exit 2
  - together with another option: refused
  - `.vue` component: `<name>.120fps.ts`
  - props too vaguely typed, or whose value takes > 1,500 chars: named in comment
- `--budget mount=50,update=16,interaction=100`: ms, any subset
  - counts with `--vs` too
  - repeatable; same name twice: last one wins
- misspelled option: rejected, closest one named
- `--help`, `--version`, wrong options: answered before browser driver loads

## verdict

- `pass`
- `fail`:
  - no old version: metric over budget, exception, interaction hang or leak
  - with old version: metric slower, over explicit `--budget`, or new finding
- `skip`: no component, set of parts, async server component, server-only code,
  or renders nothing standalone; or uses changed code, but beyond 5 measured
- `error`: component fails to build or mount, or 120fps itself fails
- one broken component never stops others

## exit code

- 1: any `fail`, also for exception on update, interaction or unmount
- 2: no `fail`, but
  - `error`, also for exception while rendering first, or wrong usage
  - `skip` of file user named
  - only `skip` in named folder or glob
- 0: else, also when no component changed or all changed ones are `skip`
- 130: Ctrl+C; browser process killed

## output

- text per component: verdict, metrics, findings with `file:line` and fix, notes
  - ≤ 6 findings; all in `--json`
  - 5 slowest interactions (3 on `pass`) + every failing one
  - findings: exceptions and hangs, causes of failing metrics and leaks, rest;
    each group by ms
  - interaction names cut to 26 characters; `→ click "B"`: control revealed
    by another one
  - over budget, but not slower than old version: passes, says so
- ms: one decimal below 10, else whole
- progress on stderr: current file, `2 of 5` when several
  - terminal: one line that also names step; else one line per file
- several components, or changed ones: ends with
  - counts and ref compared with
  - one line each: `FAIL` by times over budget or slower, `ERROR`, `SKIP`;
    ≤ 40 lines
- terminal: wrapped to its width, at least 60 columns
- colors: terminal only; `NO_COLOR` and `FORCE_COLOR` win
- text of component (labels, exceptions): control characters removed,
  cut after 400 characters
- output of project's own config, plugins and Sass: dropped
- `GITHUB_STEP_SUMMARY` set: counts and table appended to that file
