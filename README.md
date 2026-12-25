# 120fps

Finds out why a UI component is slow, and where in your code.

```bash
npx 120fps src/InvoiceTable.tsx
```

```
FAIL src/InvoiceTable.tsx
  props none · 983 DOM nodes

  mount                         114 ms  over budget (50 ms)
  update                         78 ms  over budget (16 ms)
  click "open"                   64 ms
  click "paid"                   43 ms
  click "all"                   7.7 ms

  1. formatDay is slow
     src/utils/format.ts:6  ~52 ms of mount, update, click "open", click "paid"
     → Create the Intl.DateTimeFormat at the top level of the module, one per locale and options, and reuse it.
  2. formatMoney is slow
     src/utils/format.ts:2  ~28 ms of mount, update, click "open"
     → Create the Intl.NumberFormat at the top level of the module, one per locale and options, and reuse it.
```

No config, no stories, no test IDs. Works with React, Preact and Vue, in Vite,
Next.js, Nuxt, Astro, TanStack Start, React Router and webpack projects.

## use

| command | does |
|---|---|
| `npx 120fps` | measures the components you changed, before and after |
| `npx 120fps src/Table.tsx` | measures one component |
| `npx 120fps src/Table.tsx#Row` | measures another export of the file |
| `npx 120fps src/components` | measures a folder; quoted globs work too |
| `npx 120fps src/Table.tsx --vs HEAD` | did my change help? compares with last commit |
| `npx 120fps --vs origin/main` | measures what this branch changed, fails on what got slower |

Options:

- `--json`: full report on stdout, for scripts and agents
- `--init`: writes `Table.120fps.tsx` to give component real props
- `--budget mount=50,update=16,interaction=100`: limits in ms,
  defaults shown; with `--vs` only the limits you set count
- `--version`, `--help`

Exit code:

- `0`: fine, or none of the changed files is a component
- `1`: too slow, slower than before, leak, or an exception or endless loop on
  update, click or removal
- `2`: could not measure: throws or never ends while rendering, lacks a provider,
  or a file you name has no component

## with a coding agent

Add to `CLAUDE.md`, `AGENTS.md` or rules file:

```
After changing a component, run `npx 120fps <file> --vs HEAD`.
Fix findings at the file:line they name, run it again, stop when it exits 0.
To speed up a component, run it without --vs until it exits 0.
```

## as CI gate

```yaml
on: pull_request
jobs:
  speed:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: npx 120fps --vs origin/${{ github.base_ref }}
```

- GitLab or any other CI needs git with full history (`GIT_DEPTH: 0`) and
  Node ≥ 22.12:

  ```sh
  npm ci
  git fetch origin "$CI_MERGE_REQUEST_TARGET_BRANCH_NAME"
  npx 120fps --vs "origin/$CI_MERGE_REQUEST_TARGET_BRANCH_NAME"
  ```
- Linux images without a desktop browser also need its system libraries, once,
  as root: `npx playwright-core install-deps chromium`
- after 4 minutes no further changed component is started; the rest is listed
- measures only components changed by pull request, and up to 5 that use
  changed code; old and new version in turns on same machine
- no baseline files, no calibration per runner
- slow component that did not get slower: passes, marked "still over budget"
- on GitHub, writes table into job summary

## what it finds

- function that eats time, with fix for common causes:
  `Intl` in loops, nested searches, deep clones, sorting per render
- re-renders with nothing new to show, and prop or context value causing them
- components defined while rendering, keys that change, state set from effects
- layout read and written in turns, styles injected per render
- lists too long for DOM, cost that grows faster than data
- timers and listeners left behind, work while idle, endless loops,
  heavy imports

## props and providers

- props, first match wins:
  1. `Table.120fps.tsx`, default export: props object (missing props are made up)
     or component that renders the scene
  2. `Table.stories.tsx`
  3. made up from TypeScript types, in plain JavaScript from what the code does with
     them; lists get 20 entries, empty Vue slots a text
- `--json`: `props` says which one it was, `given` shows an excerpt of the values
- providers:
  - your app's, taken from its entry file or layout
  - `120fps.setup.tsx` beside `package.json`, inside those of your app

    ```tsx
    import { ThemeProvider } from "./src/theme";

    export default ({ children }) => <ThemeProvider>{children}</ThemeProvider>;
    export const setup = () => { globalThis.fetch = async () => Response.json([]); };
    ```
  - one is missing: error names it and prints the setup file to start from
- Vue plugins, in `120fps.setup.ts`:

  ```ts
  import { createPinia } from "pinia";

  export const install = (app) => app.use(createPinia());
  ```
- global styles: taken from entry file or layout

## numbers

- main-thread CPU ms on mid-range phone; machine speed measured and divided out,
  so numbers hold on a busy laptop or CI runner
- counted: JavaScript, style, layout, painting, effects, and timers up to 0.5 s
  that a click or key starts, like a debounced search
- not counted: longer timers, idle callbacks, network, GPU, CSS animations
- production build, real Chromium, median of up to 12 rounds (controls: 5)
- browser: `CHROME_PATH`, else installed Chromium, Chrome or Edge, else
  downloaded once (`HTTPS_PROXY` counts)
- `--vs`: change counts only when > 2 ms, > 10 % and outside noise

## limits

- needs Node ≥ 22.12 and installed dependencies; Yarn: `nodeLinker: node-modules`
- React ≥ 16, Preact and Vue 3; Svelte, Solid and Angular are skipped
- runs in browser only: async server components and code that needs Node.js
  are skipped; measure client components they render
- no network and no login: stub `fetch` or session in `120fps.setup.tsx`,
  else you measure loading state or sign-in form
- variables: from `.env` files, else from `.env.example`
- monorepo: run it anywhere in the repository; packages need no build
- never changes your files; what plugins of your build write goes away again
- main-thread work of one component, no page load and no network time
- modeled on a mid-range phone, not measured on one
