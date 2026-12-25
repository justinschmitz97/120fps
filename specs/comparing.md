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
- up to 5 using changed helper, hook or stylesheet, nearest first; others: `skip`
  - found by import name, also through package name of workspace package
  - Nuxt auto-imports: by exported name, in `.vue` files
  - components rendering a changed component: not measured
- changed `.tsx`, `.jsx`, `.vue` left out as build output, not ignored: `skip`
- changed file no component uses, stylesheet only entry | layout loads,
  lockfile, `.env*`: `skip`

## slower or faster

- both sides measured in turns
- change counts when > 2 ms, > 10 % and outside noise (rank test)
- slowest run × 1.5 < other side's fastest run: counts as outside noise
  - with ≥ 5 rounds: slowest and fastest of each side left out
- likely slower: measured again on two new pages, second result counts
- controls matched by name; control without counterpart: budget counts

## findings

- only new ones, or > 1.5 times + 2 ms as expensive as on old side
  - failing metric without new cause: all causes listed
- `large-dom` new only when nodes grew by > 10 %
- `leak`, `heavy-import`: counted per file, one more than before: new
- exception on both sides: not reported
- hang on both sides, or on old side only: note
