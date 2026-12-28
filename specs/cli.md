# cli

## targets

- file, `file#Export`, folder or glob; several allowed
  - a file that exists wins over `#`
  - `#Export` on a folder or glob: error, exit 2
- no target: compares components changed since `--vs` ref, default `HEAD`
- tests, stories, sidecars, setup files: left out unless only such are named
  - their number is named in the first report's notes
- `.astro` in folders, globs and changes: listed as `skip`
- Qwik, Stencil, Inferno, Mithril: `skip`, names it and what is supported
- skipped unless named as file: `__tests__`, `__mocks__`, `node_modules`,
  `.next`, `.nuxt`, `build`, `dist`, `coverage` outside `src`, `app`,
  `components`
  - judged from the git top, same answer from every current folder
  - such a folder beside `package.json`: always output
  - `.tsx`, `.jsx`, markup left out so under a named folder or glob: `skip`
- `.js` counts as component only when it contains JSX or an element of Lit, `.ts`
  only the latter
- no git, component or `package.json` here: says to run in the project folder
- missing file or folder: error names the closest existing one
  - same path in several folders: names up to 5
- folder or glob without component: error names a component that exists
- named file without component, or a `skip` without a next step: names a
  component
  - that imports it, first one that shows something by itself
    - never one without an export (app entry) or with an async one
  - else, and for server code: the nearest that shows something by itself
  - never columns, config or data: a script has to export a component
  - by itself: own markup, one component; no `children`, `await`, server module
    or hook that is not React's
- same target twice: measured once; `#Export` of folder or glob: refused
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
  - `untried`: 10, those alone for their reason first; all counted in
    `untriedCount`, per reason and kind in `untriedReasons`
  - "Changed while this ran": also a note of the first entry
  - `findings[].minor`: needs no work, `minor:` in the text
  - `requests`: see measuring
  - `error`: `kind`, `message`, `at`, `fix`; unexpected crash: `internal`
    - `skip`: nothing there to measure
    - `build`: does not compile; `render`: throws or shows nothing; `hang`;
      `setup`: browser or packages missing; `usage`: command
    - page closed while in use (memory, crash): that reason
  - strings on one line, except `fix`
  - an object of plain values is one line, to keep the whole report small
  - `setup`: also full disk, denied file, a command the build cannot run, with
    last two lines it wrote;
    `fix` says it is not the component and where to report it, with versions
  - numbers: one decimal; a `total` over its `budget` stays over it
- `--init`: writes sidecar `<name>.120fps.<ext>` with made up props
  - never overwrites
  - a file that fails is named, the rest is written, exit 2
  - together with another option: refused
  - `.vue` component: `<name>.120fps.ts`
  - prop typed too vaguely | value > 1,500 chars: named in comment
- `--budget mount=50,update=8,interaction=100`: ms, any subset
  - counts with `--vs` too; defaults do there only for new components, new
    controls or without a working old version
  - holds for every component of the run
  - repeatable; same name twice: last one wins
- misspelled option: rejected, closest one named
- `--vs` without value or unknown ref: error names a valid form
- `--help`, `--version`, wrong options: answered before browser driver loads

## verdict

- `pass`
- `fail`:
  - no old version: metric over budget, exception, hang, leak, idle work with a
    line of the project, style rules added each time, > 50,000 DOM nodes
  - with old version: metric slower, over explicit `--budget`, or `new` finding
    outside the metrics' causes, see comparing
- `skip`: no component, set of parts nobody uses, async server component, server-only code,
  or renders nothing standalone; or uses changed code, but beyond 5 measured
  or broken without the change too; further cases: see comparing
  - "uses it": an import that leads to the file, not a comment or a package
  - no other component to name for one that renders nothing: says so
  - code of a server: names a client component it renders, else another one that
    shows something by itself
- `error`: component fails to build or mount, or 120fps itself fails
- one broken component never stops others
- no file named: no changed component is started after 4 min
  (`LATEST_START.changedMs`), no user of changed code after 60 s
  (`LATEST_START.usersMs`); each is listed as `skip`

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
  - command to run next: last note; in `--json` in `next`, not in `notes`
  - ≤ 6 findings; all in `--json`
  - 5 slowest interactions (1 on `pass`) + every failing one
  - findings: below what they explain, failing metrics first; exceptions,
    hangs and leaks first in their group, then by ms
    - heading left out if there is one group and no old version
  - interactions called as in findings; `click "A" → click "B"`: B revealed by A
  - step that throws: `throws` instead of time, no causes sought for its time
  - `pass` and every metric within budget: `minor:` instead of a number, unless
    `superlinear` above `mount` budget
  - over budget, but not slower than old version: passes, says so, lists causes
  - other metrics after cost; `worse`: also places of `edited`; `fixed`: title
    only
- controls not tried: by reason, count per kind; one alone by name; names in
  JSON
- one named component that was measured: note names `--vs HEAD`
  - `pass` with made-up props: also `--init`
- ms: one decimal below 10, or if it is over budget but would look equal to
  it; else whole; from 1 s: seconds, 3 digits
  - one rounding for table, notes, summary, Markdown and JSON
- scaling line names the items the mount above had, when the props tell
- progress on stderr: current file, `2 of 5` when several
  - terminal: one line that also names step
  - else: one line per component; its step every 4.5 s (`REPEATED_STEP_MS`)
    until the next
- several components, or changed ones: ends with
  - counts of measured ones, ref compared with, number skipped
  - agents: 2 or more `fail`: names them, worst first, ≤ 10, then how many more
  - `FAIL` by times over budget or slower, `ERROR`, `SKIP`; ≤ 40 rows
  - same `skip` reason shares one row
- nothing measured: ends with command for a component that exists
- text for agents: stdout no terminal, `CI` unset or empty, no `--json`; no color
  - first line: verdict, file, what fails and what got faster, else mount;
    ≤ 5 numbers of each; `props made up`, or `props from <story or sidecar file>`
  - `fail`: ends with how to check a change, when the report has that hint
  - what got faster follows what fails, with its old number
  - ≤ 3 causes, of failing metrics and new ones; others only counted
    - those there before the change: only if there is no other
    - `minor` left out; `fixed`: title, also next to `pass`
    - place in the measured file: `line 6`
  - controls not tried, without those of which nothing is missing: same control
    in another row, nothing listens, nothing changed
  - every note, except on how it was built or chosen without effect on verdict:
    providers with nothing missing, `.env` example, Vite version, fallback
    fonts, `images`, document used, number of tests left out, uses changed code
  - `error`, `skip`: reason, place and fix in full
  - several components: `pass` within budget and `skip`, with nothing to add,
    only counted; `skip` by reason; counts as in the other text
    - control not tried or note: named at the first component, at the end with
      the number of components if several
  - last line: `--json` has all; nothing measured: command as above
- last line, not for agents: 120fps and browser version, build, device factor
- terminal: wrapped to its width, at least 40 columns
  - never split: a number and its unit, a limit with what it limits, a command
  - below 60 columns: names not padded to a column
- colors: terminal only; `NO_COLOR` and `FORCE_COLOR` win; no green
- text of component (labels, exceptions): control characters removed,
  one line, cut after 400 characters
  - exception messages: quoted, inner `"` as `'`, cut to 196 characters,
    base64 data URLs as `data:…`
- values of `.env*` files above the component and in Vite's `envDir` → `***`
  - also URL-encoded, base64, JSON-escaped, on one line, line by line
  - cut text: also a value's beginning before `…`, from 4 chars
  - kept: names with public prefix, paths in `file`
  - other names: masked from 6 chars
  - word under 12 letters, or number, of a name that does not say what it is:
    `***` only in texts of the project, from 4 chars
    - texts of the project: in `"…"`, after `Build failed:` and the like, path of
      a request, `given`; not in `fix` nor in 120fps's own words
    - kept: `true`, `info`, `postgres` and other usual settings; names that end in
      `ENV`, `MODE`, `LEVEL`, `HOST`, `REGION`, `PORT`, `TTL`, …; part of name
  - name says secret (`*_TOKEN`, `*_KEY`, `*APIKEY`, `*_PW`, `*_PIN`, …, ends
    in `AUTH`, `COOKIE`, `CREDENTIALS`, `DSN`, `LOGIN`): else masked from 4
    chars, unless part of the name
  - `*HOOK`: masked from 6 chars, host names too
  - value with digit, letter and sign: masked from 4 chars
  - `*_PASSWORD`, `*_PASS`, `*_PW`, `*_PWD`, `*_SECRET`: numbers, words too; kept
    only under 4 chars, `true`, `false`, `test`, `root`, `admin`, part of name
  - password inside an address of `.env*`: also masked alone, same rule
  - masked number: not inside another one, nor before `ms`, `s`, `kB`, `%`, `×`
- `user:password@` of any address in a text → `***@`
- query of an address in a text → `?***`
- output of project's own config, plugins and Sass: dropped
- `GITHUB_STEP_SUMMARY` set: counts and table appended to that file
  - `pass`: metrics barely | still over budget
- hints start with `pnpm`, `yarn`, `bunx` or `npx 120fps`: by lockfile or
  `packageManager`, if 120fps is installed there
- browser files go to `TEMP/120f<pid>-…`; removed at end, after a hard kill
  by the next run
- compiled code of 120fps: `TEMP/120fps-compile-cache`, emptied at 4,000 files, about 40 MB
- `TEMP/120fps-kept`: results for the next run; over the limit the oldest go
  - `old-builds`, 20 MB: see comparing
  - `react-compiler`, 10 MB: one per file content, path, options and versions of
    compiler and Babel
  - `sheets`, 20 MB: compiled Sass + Less, one per file content, path, options,
    aliases and versions of the compilers and Autoprefixer, valid until a file it
    uses or a name beside one changes; none with another PostCSS plugin
