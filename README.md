# 120fps

Finds why a UI component is slow, and where in your code, in a real browser.

```bash
npx 120fps src/InvoiceTable.tsx
```

```
FAIL src/InvoiceTable.tsx
  props none · 1,202 DOM nodes

  mount                         140 ms  over budget (50 ms)
  update (same props)           102 ms  over budget (8 ms)

  1. formatDay is slow
     src/utils/format.ts:5  ~105 ms of mount (also slows update)
     → Create the Intl.DateTimeFormat at the top level of the module, ...
```

After the fix, `npx 120fps src/InvoiceTable.tsx --vs HEAD`:

```
PASS src/InvoiceTable.tsx
  mount                          21 ms  6× faster than before (124 ms)
```

- React, Preact, Vue 3, Svelte 5, Solid, Lit, Angular ≥ 17
- Vite, Next.js, Nuxt, SvelteKit, Astro, webpack, Angular CLI; no configuration
- needs Node ≥ 22.12, installed dependencies
- uses your Chromium, Chrome or Edge, else downloads Chromium

## use

```bash
npx 120fps src/Table.tsx#Row              # another export
npx 120fps src/components                 # folder, glob
npx 120fps src/Table.tsx --vs HEAD        # did my change help?
npx 120fps                                # changes since last commit
npx 120fps --vs origin/main               # what this branch changed
```

- times mount, update, clicks, typing, keys, drags, scrolls, hovers
- monorepo: run from root or package
- `.env` as for a production build: only public names (`VITE_`, `NEXT_PUBLIC_`,
  …) reach the component; secrets show as `***`
- a component takes about 4 s, 9 of 10 under 15 s
- folders and globs leave out tests, stories and build output (`dist`, `build`,
  `coverage`)

Options:

- `--vs <ref>`: slower from 2.5 ms (tiny: 1.5 ms) and 10 %, seen twice
- `--json`: full report
- `--init`: writes `Table.120fps.tsx` with editable props
- `--budget <list>`: ms limits, default `mount=50,update=8,interaction=100`;
  with `--vs` defaults only count for what is new
- own limit for one component: run it alone; none can be excluded by option
- `-v`, `-h`

## CI gate

```yaml
on: pull_request
jobs:
  speed:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
      - run: npx 120fps --vs origin/${{ github.base_ref }}
```

Measures changed components and up to 5 users of changed code. pnpm, GitLab,
containers: [CI setup](docs/setup.md#ci).

## coding agents

Add to `CLAUDE.md`/`AGENTS.md`:

```
After changing a component, run `npx 120fps <file> --vs HEAD`.
Fix findings at their file:line until it exits 0.
```

Or as MCP server, which keeps the browser loaded. With 120fps installed in the
project:

```
claude mcp add 120fps -- node node_modules/120fps/dist/bin.js mcp
```

## props and providers

- props: `Table.120fps.tsx` (exports props or a component), else
  `Table.stories.tsx`, else made up
- app providers and global styles are picked up; others go in a
  [setup file](docs/setup.md)

## exit codes

`0` fine; `1` too slow, slower, hangs, leaks or throws; `2` could not measure,
also a named file without a component; `130` Ctrl+C. Skipped changes are listed
and leave the exit code.

## limits

- times are scaled to a mid-range phone; runs differ by 5 to 15 %
- not counted: graphics card (canvas, WebGL), CSS animations, timers over
  500 ms; profile those in the browser
- one component: no page load, no network; stub `fetch` or a login in the setup
  file
- skipped: Node.js code and async server components (measure the client
  components they render), components that show nothing with made-up props
  (`--init` helps)
- run `prisma generate` and other generators first
- Yarn Plug'n'Play: install, then `yarn 120fps`
- offline: `CHROME_PATH` names the browser
- Svelte, Solid: `update` changes data; needless effects are not found
- Angular: no page inside `<router-outlet>`, no own webpack config

More: [findings](specs/findings.md#ids), [numbers](specs/measuring.md#cost),
[all limits](specs/README.md#limits), [command line](specs/cli.md),
[changelog](CHANGELOG.md).
