# comparing

## versions

- old side: merge base of ref and `HEAD`; `origin/<ref>` when `<ref>` unknown
- new side: working tree, uncommitted and untracked files included
- changed files read from git while building; no checkout, no baseline file
- both sides use today's installed packages and build config
- both sides get same stories, sidecar and made up props
- old side throws or renders < half the nodes with them:
  props from its own types, if those render more
- renamed or moved file: compared with old name, old imports from old folder
- new component, or old side does not mount: budgets count, with note

## which components

- changed or new component files
- up to 5 that load changed code, nearest first; others: `skip`
  - components that render a changed one count, through any number of files
  - found by import name: static, dynamic, `export … from`,
    package name of workspace package
  - relative import: only the file it points at
- repo with Nuxt, `unplugin-auto-import` or `unplugin-vue-components`:
  - exports of `composables`, `hooks`, `shared`, `stores`, `utils`: by name,
    default export by file name
  - files under `components`: by tag in `.vue` files
- global stylesheet loaded by a file that can't be measured (mounts the app,
  config, `index.html`): components the app's entry renders
- changed `.tsx`, `.jsx`, `.vue` left out as build output, not ignored: `skip`
- changed file no component uses, lockfile, `.env*`: `skip`
- untracked `node_modules`: never read

## slower or faster

- both sides measured in turns
- change counts when > 2 ms, > 10 % and outside noise (rank test)
- slowest run × 1.5 < other side's fastest run: counts as outside noise
  - with ≥ 5 rounds: slowest and fastest of each side left out
- likely slower: measured again on two new pages, second result counts
- controls matched by name; control without counterpart: budget counts

## findings

- each: `new`, `remaining` or `fixed`; listed in this order
- causes explained for a metric: slower, faster or over budget
  - faster interaction: only if mount and update didn't get faster
  - old side explained only if the metric changed; unchanged: all `remaining`
- `new`: no counterpart on old side, or > 1.5 times + 2 ms as expensive
  - `large-dom` only when nodes grew by > 10 %
  - `leak`, `heavy-import`: counted per file, one more than before: `new`
- `fixed`: gone; location is in the old version
  - cause: only if metric got faster, or slower with a new cause
- run fails on: failing metric; `new` leak, idle work, heavy import,
  superlinear cost, exception or hang
- exception on both sides: not reported
- hang on both sides, or on old side only: note
