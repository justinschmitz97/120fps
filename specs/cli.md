# cli

## targets

- file, `file#Export`, folder or glob; several allowed
  - a file that exists wins over `#`
- no target: compares components changed since `--vs` ref, default `HEAD`
- tests, stories, sidecars, setup files: left out unless only such are named
  - their number is named in the first report's notes
- `.svelte`, `.astro` in folders, globs and changes: listed as `skip`
- skipped unless named as file: `__tests__`, `__mocks__`, `node_modules`,
  `.next`, `.nuxt`, `build`, `dist`, `coverage` outside `src`, `app`,
  `components`
  - judged from the git top, same answer from every current folder
  - such a folder beside `package.json`: always output
- `.js` counts as component only when it contains JSX
- missing file or folder: error names the closest existing one
  - same path in several folders: names up to 5
- folder or glob without component: error names a component that exists
- named `.ts`/`.js` without component: names a component that imports it
- targets run one after another in one browser

## options

- `--vs <ref>`: see comparing
- `--json`: array of reports on stdout, worst first
  - same fields in every entry; absent → `null`, `also` → `[]`
  - `version`: of 120fps
  - `base`: compared ref, "the last commit" without `--vs`, else `null`
  - `environment`: `browserVersion`, `deviceFactor`, `build`,
    `rounds` (max per kind);
    `null` without browser
  - nothing changed: one `skip` entry, empty `file`, reason in `error`
  - run aborts (wrong usage, no browser, …): one entry, verdict `error`,
    `file` only for a missing one; message on stderr too
  - `error`: `kind`, `message`, `at`, `fix`; unexpected crash: `internal`
    - `build`: does not compile; `render`: throws or shows nothing; `hang`;
      `setup`: browser or packages missing; `usage`: command
    - page closed while in use (memory, crash): that reason
  - strings on one line, except `fix`
  - `setup`: also full disk, denied file, a command the build cannot run, with
    last two lines it wrote;
    `fix` says it is not the component and where to report it, with versions
  - numbers: one decimal
- `--init`: writes sidecar `<name>.120fps.<ext>` with made up props
  - never overwrites
  - a file that fails is named, the rest is written, exit 2
  - together with another option: refused
  - `.vue` component: `<name>.120fps.ts`
  - prop typed too vaguely | value > 1,500 chars: named in comment
- `--budget mount=50,update=16,interaction=100`: ms, any subset
  - counts with `--vs` too; holds for every component of the run
  - repeatable; same name twice: last one wins
- misspelled option: rejected, closest one named
- `--vs` without value or unknown ref: error names a valid form
- `--help`, `--version`, wrong options: answered before browser driver loads

## verdict

- `pass`
- `fail`:
  - no old version: metric over budget, exception, hang, leak, idle work with a
    line of the project, > 100,000 DOM nodes
  - with old version: metric slower, over explicit `--budget`, or `new` finding
    outside the metrics' causes, see comparing
- `skip`: no component, set of parts, async server component, server-only code,
  or renders nothing standalone; or uses changed code, but beyond 5 measured
  or broken without the change too; further cases: see comparing
  - async server component: names a component file it renders
- `error`: component fails to build or mount, or 120fps itself fails
- one broken component never stops others
- no file named: after 4 minutes no further changed component is started;
  each is listed as `skip`

## exit code

- 1: any `fail`, also exception or hang on update or interaction
- 2: no `fail`, but
  - `error`, also exception on mount or removal, endless loop on mount, or
    wrong usage
  - `skip` of file user named
  - only `skip` in named folder or glob
- 0: else, also when no component changed or all changed ones are `skip`
- 130: Ctrl+C

## output

- text per component: verdict, metrics, findings with `file:line` and fix, notes
  - ≤ 6 findings; all in `--json`
  - 5 slowest interactions (3 on `pass`) + every failing one
  - findings: exceptions and hangs, causes of failing metrics and leaks, rest;
    each group by ms
  - interaction names cut to 26 characters, whole if two would look the same;
    `then click "B"`: control revealed by another one
  - `pass` and every metric within budget: `minor:` instead of a number, unless
    `superlinear` above `mount` budget
  - over budget, but not slower than old version: passes, says so, lists causes
- finding: `new`/`remaining`/`fixed` before title, other metrics after cost
  - `fixed`: title only
- controls not tried: count and 3 names, without hovers, drags and scrolling;
  reasons in JSON
- one named component that was measured: last line names `--vs HEAD`
  - `pass` with made-up props: also `--init`
- ms: one decimal below 10, else whole; from 1 s: seconds, 3 digits
- progress on stderr: current file, `2 of 5` when several
  - terminal: one line that also names step
  - else: one line per component; its step after 4.5 s without a new one
- several components, or changed ones: ends with
  - counts of measured ones, ref compared with, number not measured
  - `FAIL` by times over budget or slower, `ERROR`, `SKIP`; ≤ 40 rows
  - same `skip` reason shares one row
- last line: 120fps and browser version, build, device factor
- terminal: wrapped to its width, at least 40 columns
- colors: terminal only; `NO_COLOR` and `FORCE_COLOR` win; no green
- text of component (labels, exceptions): control characters removed,
  one line, cut after 400 characters
  - exception messages: quoted, inner `"` as `'`, cut to 196 characters,
    base64 data URLs as `data:…`
- values of `.env*` files above the component and in Vite's `envDir` → `***`
  - also URL-encoded, base64, JSON-escaped, on one line, line by line
  - cut text: also a value's beginning before `…`, from 4 chars
  - kept: names with public prefix, paths in `file`; under 6 chars, numbers,
    words under 12 letters
  - name says secret (`*_PASSWORD`, `*_TOKEN`, `*_KEY`, `*_PIN`, …): kept only
    under 4 chars, `true`, `false`, `test`, `root`, `admin`, part of the name
- output of project's own config, plugins and Sass: dropped
- `GITHUB_STEP_SUMMARY` set: counts and table appended to that file
- hints start with `pnpm`, `yarn`, `bunx` or `npx 120fps`: by lockfile or
  `packageManager`, if 120fps is installed there
- browser files go to `TEMP/120f<pid>-…`; removed at end, after a hard kill
  by the next run
- compiled code of 120fps: `TEMP/120fps-compile-cache`, emptied past 400 files
