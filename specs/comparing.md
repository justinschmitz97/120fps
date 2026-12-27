# comparing

## versions

- old side: merge base of ref and `HEAD`; `origin/<ref>` when `<ref>` unknown
- new side: working tree, uncommitted and untracked files included
- changed files read from git while building; no checkout, no baseline file
- both versions built at the same time; nothing is timed meanwhile
  - one after the other in Vue projects, with Sass installed and with Vite
    plugins other than React's, Tailwind's and `vite-tsconfig-paths`: they may
    mix up files
- types that `defineProps<Props>()` imports: each side its own
- build of the old side kept for the next run, built anew when one differs:
  - base commit, versions of 120fps, Node and Vite, variables, `.env*`, config
  - component, scenes, props' libraries, providers
  - what the package manager noted in `node_modules`
  - a file that went into it: as the old side sees it; packages by size and time
  - a file that the run read from disk, or changed since the base without being
    part
  - name, size or time of a file that Git ignores, like `.nuxt`; not looked at:
    `node_modules`, `.next`, `.turbo`, `.output`, `coverage`
  - over 2,000 ignored files and folders: not kept
- both sides use today's installed packages and build config
- old side reads every changed file as in the old commit: modules, Sass and Less
  partials, CSS `@import`, `?raw`, images, workers, `public`, what plugins read
  through `node:fs`
  - sheet that is gone or renamed: found under its old name
  - not possible, as for Git LFS: note names the file; never `same code`
  - program, thread or stream reads it, plugin does not `addWatchFile` it:
    today's file, no note
- Tailwind: old side has the classes of the old files, not those of today's;
  Tailwind 3: today's too
- both sides get same stories, sidecar and made up props
  - optional prop the old version does not get: left out on both, note
- old side throws or renders < half the nodes with them:
  props from its own types, if those render more
- renamed or moved file: compared with old name, old imports from old folder
  - only export with a capital in its file, then and now, under another name:
    the old one; if that cannot be measured, as without the new name
- mount or first round of an interaction leaves < 70 % of the old DOM nodes,
  ≥ 10 fewer: note with both counts, first such step only
- unchanged component that fails to build or mount the same way on both sides:
  `skip`
- new component, or old side does not mount: budgets count, with note

## which components

- changed or new component files
- up to 5 that load changed code, nearest first, none started after 60 s;
  others: `skip`
  - components that render a changed one count, through any number of files
  - found by import name: static, dynamic, `export … from`,
    package name of workspace package, subpaths of its `exports`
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
  - 3 before them, others after: components with elements for a selector of a
    new or different rule, by tags and classes in strings; states and attributes
    ignored; only in packages that load the sheet
  - sheet itself, or partial of one: `skip`, says that only those stand for all
    pages
- repository read once per run; not at all when a target is named
- changed `.tsx`, `.jsx`, `.vue` left out as build output, not ignored: `skip`
- changed file only the entry, a layout, `_app` or a root file uses: `skip`,
  note says it is part of the frame
- changed script or stylesheet no component uses, lockfile, `.env*`: `skip`
- untracked `node_modules`: never read

## slower or faster

- both build to the same code, as after an edit of comments, types or file names:
  only the new one measured, all findings `remaining`, note
  - scope ids of Vue aside, which change with any text of their file
- both sides measured in turns
- no more rounds
  - after 3: all of both sides < 1.5 ms
  - after 5: medians < 5 % or < 1 ms apart
  - after 3: control without effect, < 100 ms and not likely slower
- change counts when ≥ 2.5 ms, ≥ 10 % and outside noise (rank test)
  - ≥ 1.5 ms if one side takes 2.5 times as long as the other
  - with ≥ 8 rounds also without slowest quarter of each side, test 1.17 times
    as strict
- slowest run × 1.5 < other side's fastest run: counts as outside noise
  - with ≥ 5 rounds: slowest and fastest of each side left out
- likely slower or faster: measured again on two new pages, second result counts
- controls matched by name, else name without digits, else place, role and code
  of handler, else its turn on the page; without counterpart:
  `new, no old value`, budget counts, note names what is new and what is gone
  - by turn, with note: only if all other controls are the same in the same order,
    texts share a word or handlers a call with the same arguments, and the first
    round adds equally many DOM nodes; without a text of its own: same condition
- slower control with an effect now and none in old version (`measuring.md`):
  budget counts, note names it

## findings

- each: `new`, `worse`, `remaining` or `fixed`; listed in this order
  - `worse`: like `new`, with a cost, in a file that did not change
    - `edited`: largest change in ≤ 3 changed files it builds from
- metric slower, < 20 % of that in JavaScript, no cause `new` or `worse`:
  - `large-dom`: `worse`, `edited`, advice starts with that change
  - without one: note names the change
  - scripts it is built from, then stylesheets, also partials and global ones
  - stylesheet: only if a changed or removed rule fits an element of the mounted
    page, in a media query that holds; comments and formatting are no change
  - nothing named: > 3 of them, a deleted sheet, or a sheet changed otherwise,
    such as variables, mixins, `@import`, order; CSS module that fits nothing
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
  - `superlinear`: > 2 times
  - `heavy-import` of the same package and size: never `new`, wherever it is
    imported
  - `new` in one metric, `remaining` in another: `new`
  - `large-dom` only when nodes grew by > 10 %
  - `leak`: counted, one more of its kind than before: `new`
- checks: old version asked again when one with a cost looks `new`
  - asked again: only kinds that look `new` or `fixed`
  - same packages in the same size on both sides: `heavy-import` looked for once
- `fixed`: gone; text and Markdown show title only, JSON its old location
  - cause: only if metric got faster
- run fails on: failing metric; `new` leak, idle work, heavy import,
  superlinear cost, exception or hang
- exception on both sides, same message and file: not reported; first other
  one of the step is
- hang on both sides, or on old side only: note
