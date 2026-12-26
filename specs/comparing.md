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
- unchanged component that fails to build or mount the same way on both sides:
  `skip`
- new component, or old side does not mount: budgets count, with note

## which components

- changed or new component files
- up to 5 that load changed code, nearest first; others: `skip`
  - components that render a changed one count, through any number of files
  - found by import name: static, dynamic, `export … from`,
    package name of workspace package
  - relative import: only the file it points at, folders by their `index`
  - Sass and CSS: without extension, `_` or `./` too
  - data, images, fonts: by name with extension
- repo with Nuxt, `unplugin-auto-import` or `unplugin-vue-components`:
  - exports of `composables`, `hooks`, `shared`, `stores`, `utils`: by name,
    default export by file name
  - files under `components`: by tag in `.vue` files, without `.client`,
    `.server`, `.global`
- never: `layout` with a `page` below it, `_app`, `_document`, `root`, `__root`,
  file that mounts the app and that no component imports
- global stylesheet loaded by one of these, `app.vue`, config or `index.html`:
  pages below it, shortest address first, then components the entry renders
- repository read once per run; not at all when a target is named
- changed `.tsx`, `.jsx`, `.vue` left out as build output, not ignored: `skip`
- changed file only the entry, a layout, `_app` or a root file uses: `skip`,
  note says it is part of the frame
- changed script or stylesheet no component uses, lockfile, `.env*`: `skip`
- untracked `node_modules`: never read

## slower or faster

- both sides measured in turns
- change counts when > 10 %, > 2 ms and outside noise (rank test)
  - below 5 ms: > 40 % and > 1 ms in place of 2 ms, if one side has ≥ 3 ms
- slowest run × 1.5 < other side's fastest run: counts as outside noise
  - with ≥ 5 rounds: slowest and fastest of each side left out
- likely slower: measured again on two new pages, second result counts
- controls matched by name, else name without digits, else action and place;
  control without counterpart: budget counts

## findings

- each: `new`, `remaining` or `fixed`; listed in this order
- causes explained for a metric: slower, faster or over budget
  - faster interaction: only if mount and update didn't get faster
  - metric unchanged: `remaining`, old side not explained
    - except causes that count renders (`wasted-renders`, `remount`, `cascade`)
- old side searched with 0.6 × the limits; before `fixed`, the new side too
  - `fixed` only if above the full limit on the old side
- same cause: same id, file and function, component, package or kind of leak
  - file git detects as moved: same file
  - `large-dom`: always the same; `idle-work`: by file only
- `new`: no counterpart on old side, or > 1.5 times + 2 ms as expensive
  - `new` in one metric, `remaining` in another: `new`
  - `large-dom` only when nodes grew by > 10 %
  - `leak`: counted, one more of its kind than before: `new`
- checks: old version asked again when one with a cost looks `new`
- `fixed`: gone; text and Markdown show title only, JSON its old location
  - cause: only if metric got faster, or slower with a new cause
- run fails on: failing metric; `new` leak, idle work, heavy import,
  superlinear cost, exception or hang
- exception on both sides, same message and file: not reported; first other
  one of the step is
- hang on both sides, or on old side only: note
