# 120fps

Finds out why a UI component is slow, and where in your code. It mounts and uses
the component in a real browser.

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
- needs Node ≥ 22.12 and installed dependencies
- browser: your Chromium, Chrome or Edge, else downloads Chromium once

## use

```bash
npx 120fps src/Table.tsx#Row              # another export
npx 120fps src/components                 # folder or quoted glob
npx 120fps src/Table.tsx --vs HEAD        # did my change help?
npx 120fps                                # changes since last commit
npx 120fps --vs origin/main               # what this branch changed
```

- times mount, update and interactions: clicks, types into fields, presses
  keys, drags, scrolls, hovers
- monorepo: run from the root or a package folder
- `.env` files are read as for a production build; only public names (`VITE_`,
  `NEXT_PUBLIC_`, …) reach the component; secrets show as `***`
- a component takes about 4 s, 9 of 10 under 15 s

Options:

- `--vs <ref>`: slower from 2.5 ms (tiny numbers: 1.5 ms) and 10 %, seen twice
- `--json`: full report
- `--init`: writes `Table.120fps.tsx` with editable props
- `--budget <list>`: ms limits, default `mount=50,update=8,interaction=100`;
  with `--vs` defaults only count for what is new
- `-v`/`--version`, `-h`/`--help`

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

- other CI: full history (GitLab: `GIT_DEPTH: 0`), install, same command
- pnpm: `pnpm add -D 120fps` once (`-Dw` in a workspace root), add
  `pnpm/action-setup` before `setup-node` (needs `packageManager`), then
  `pnpm install --frozen-lockfile` and `pnpm exec 120fps --vs origin/<target>`
- measures changed components and up to 5 that use changed code; lists what it
  had no time for
- only some: `npx 120fps src/checkout --vs origin/main`
- Linux container (`node`, slim), as root:
  `npx playwright-core install-deps chromium`; Alpine: `apk add chromium`

## coding agents

Add to `CLAUDE.md`/`AGENTS.md`:

```
After changing a component, run `npx 120fps <file> --vs HEAD`.
Fix findings at the file:line they name, until it exits 0.
```

Without a terminal and outside CI the text is short.

Or as MCP server, which keeps browser and project loaded between checks. Install
120fps in the project first, then for Claude Code:

```
claude mcp add 120fps -- node node_modules/120fps/dist/bin.js mcp
```

## props and providers

- props, first match: `Table.120fps.tsx` (default export: props or a component),
  `Table.stories.tsx`, else made up
- your app's providers and global styles are picked up; add others in a
  [setup file](https://github.com/justinschmitz97/120fps/blob/v0.9.0/docs/setup.md)

## exit codes

- `0`: fine
- `1`: too slow, slower, hangs, leaks or throws
- `2`: could not measure: throws or never ends while rendering, or a file you
  name has no component
- `130`: Ctrl+C

Skipped changes are listed and leave the exit code.

## limits

- times are scaled to a mid-range phone, not taken on one; runs differ by 5 to
  15 %
- not counted: graphics card, CSS animations, timers over 500 ms
- one component: no page load, no network; stub `fetch` or a login in the setup
  file
- skipped: Node.js code, async server components, components that show nothing
  with made-up props (`--init` helps)
- run code generators like `prisma generate` first
- Yarn Plug'n'Play: install it, then `yarn 120fps`
- `CHROME_PATH`: browser to use offline
- Svelte, Solid: `update` changes data; unused effects are not found
- Angular: no page inside `<router-outlet>`, no own webpack config

More: [what it finds](https://github.com/justinschmitz97/120fps/blob/v0.9.0/specs/findings.md#ids),
[numbers](https://github.com/justinschmitz97/120fps/blob/v0.9.0/specs/measuring.md#cost),
[all limits](https://github.com/justinschmitz97/120fps/blob/v0.9.0/specs/README.md#limits),
[command line](https://github.com/justinschmitz97/120fps/blob/v0.9.0/specs/cli.md),
[changelog](https://github.com/justinschmitz97/120fps/blob/v0.9.0/CHANGELOG.md).
