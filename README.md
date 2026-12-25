# 120fps

Finds out why a UI component is slow, and where in your code.

```bash
npx 120fps src/InvoiceTable.tsx
```

```
FAIL src/InvoiceTable.tsx
  mount                         114 ms  over budget (50 ms)

  1. formatDay is slow
     src/utils/format.ts:6  ~52 ms of mount
     → Create the Intl.DateTimeFormat at the top level of the module, ...
```

React, Preact and Vue, in Vite, Next.js, Nuxt, Astro or webpack. Needs
Node ≥ 22.12 and installed dependencies.

## use

| command | measures |
|---|---|
| `npx 120fps src/Table.tsx` | one component |
| `npx 120fps src/Table.tsx#Row` | another export |
| `npx 120fps src/components` | a folder or quoted glob |
| `npx 120fps src/Table.tsx --vs HEAD` | did my change help? |
| `npx 120fps` | changes since the last commit |
| `npx 120fps --vs origin/main` | what this branch changed |

A component takes about 4 s on a developer machine, 9 of 10 under 15 s.

- `--vs <ref>`: compare with a git ref
- `--json`: full report
- `--init`: writes `Table.120fps.tsx` with editable props
- `--budget <list>`: ms limits for every component, default
  `mount=50,update=16,interaction=100`; with `--vs` only yours count
- `-v`, `--version`, `-h`, `--help`

## with a coding agent

Add to `CLAUDE.md`/`AGENTS.md`:

```
After changing a component, run `npx 120fps <file> --vs HEAD`.
Fix findings at the file:line they name, until it exits 0.
```

## as CI gate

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

pnpm: run `pnpm add -D 120fps` once and change:

```yaml
      - uses: pnpm/action-setup@v6 # before setup-node; needs packageManager
      - run: pnpm install --frozen-lockfile # instead of npm ci
      - run: pnpm exec 120fps --vs origin/${{ github.base_ref }}
```

- Measures changed components and up to 5 users of changed code. After 4
  minutes it lists the rest unmeasured.
- To leave a component out, name what to gate, changed or not:
  `npx 120fps src/checkout --vs origin/main`
- Slim Linux images, as root: `npx playwright-core install-deps chromium`
  (Alpine: `apk add chromium`)

## props and providers

Props, first match wins: `Table.120fps.tsx` (default export: props or a
component), `Table.stories.tsx`, else made up.

Your app's providers and global styles are picked up. Add others in
`120fps.setup.tsx` beside `package.json`, in place of the `div`:

```tsx
export default ({ children }) => <div className="dark">{children}</div>;
export const setup = () => { globalThis.fetch = async () => Response.json([]); };
```

Vue plugins, here Pinia, in `120fps.setup.ts`:

```ts
import { createPinia } from "pinia";

export const install = (app) => app.use(createPinia());
```

## exit codes

- `0`: fine
- `1`: too slow, slower, hangs, leaks or throws
- `2`: could not measure: throws or never ends while rendering, or a file you
  name has no component

A changed file not measured is listed and leaves the exit code.

## limits

- Skipped: Svelte, Solid, Angular, async server components, Node.js code.
- No Yarn Plug'n'Play: set `nodeLinker: node-modules`.
- No network or login: stub them in the setup file.
- Umi's runtime config is not applied. Whole Docusaurus pages fail.
- Not measured: page load, graphics card, CSS animations, later animation
  frames, timers over 0.5 s.
- An unchanged component that already failed the same way is skipped.
- A page over 1.5 GB is an error.
- Times are scaled to a mid-range phone. Between two runs, those from 5 ms up
  usually differ by 10 to 15 %, 1 in 10 by over 30 %.

More: [what it finds](https://github.com/justinschmitz97/120fps/blob/main/specs/findings.md#ids),
[numbers](https://github.com/justinschmitz97/120fps/blob/main/specs/measuring.md#cost),
[all limits](https://github.com/justinschmitz97/120fps/blob/main/specs/README.md#limits),
[command line](https://github.com/justinschmitz97/120fps/blob/main/specs/cli.md),
[changelog](https://github.com/justinschmitz97/120fps/blob/main/CHANGELOG.md).
