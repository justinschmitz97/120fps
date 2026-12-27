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

| command                              | measures                      |
| ------------------------------------ | ----------------------------- |
| `npx 120fps src/Table.tsx`           | one component                 |
| `npx 120fps src/Table.tsx#Row`       | another export                |
| `npx 120fps src/components`          | a folder or quoted glob       |
| `npx 120fps src/Table.tsx --vs HEAD` | did my change help?           |
| `npx 120fps`                         | changes since the last commit |
| `npx 120fps --vs origin/main`        | what this branch changed      |

A component takes about 4 s on a developer machine, 9 of 10 under 15 s; with
`--vs` longer, since both versions are measured.

- `--vs <ref>`: compare with a git ref. Slower or faster: by at least 2.5 ms
  (1.5 ms on tiny numbers) and 10 %, and again on a second look
- `--json`: full report
- `--init`: writes `Table.120fps.tsx` with editable props
- `--budget <list>`: ms limits for every component, default
  `mount=50,update=8,interaction=100`; with `--vs` the defaults only count for
  new components and controls
- `-v`, `--version`, `-h`, `--help`

## with a coding agent

Add to `CLAUDE.md`/`AGENTS.md`:

```
After changing a component, run `npx 120fps <file> --vs HEAD`.
Fix findings at the file:line they name, until it exits 0.
```

Without a terminal and outside CI the text is short: what fails and why, and
what limits the result. `--json` has all of it.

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

Any other CI works the same with git, Node ≥ 22.12 and the full history
(GitLab: `GIT_DEPTH: 0`): install, then `npx 120fps --vs origin/<target>`.

pnpm: run `pnpm add -D 120fps` once (`-Dw` in the root of a workspace) and
change:

```yaml
- uses: pnpm/action-setup@v6 # before setup-node; needs packageManager
- run: pnpm install --frozen-lockfile # instead of npm ci
- run: pnpm exec 120fps --vs origin/${{ github.base_ref }}
```

- Measures changed components, and the 5 nearest that only use changed code.
  Starts none of the first after 4 minutes, none of the others after 1 minute,
  and lists what it skipped.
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
export const setup = () => {
  globalThis.fetch = async () => Response.json([]);
};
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

Skipped changes are listed and leave the exit code.

## limits

- Skipped: Svelte, Solid, Angular, Node.js code, components that show nothing
  with made-up props (`--init` helps), async server components (measure the
  components they render).
- Generated code has to exist: run `prisma generate`, route codegen etc. first.
- Monorepo: run it anywhere in the repository. `.env` files are read, only
  public variables get in.
- `CHROME_PATH`: browser to use, for example offline.
- No Yarn Plug'n'Play: set `nodeLinker: node-modules`.
- No network or login: stub them in the setup file.
- Umi's runtime config is not applied. Whole Docusaurus pages fail.
- Not measured: page load, graphics card, CSS animations, later animation
  frames, timers over 0.5 s.
- An unchanged component that already failed the same way is skipped.
- A page over 1.5 GB is an error.
- Times: median of up to 12 rounds on a warm page, scaled to a mid-range phone; a
  first visit takes about twice as long. JavaScript with effects, style, layout
  and paint, no idle callbacks. Two runs usually differ by 5 to 15 %, 1 in 10 by
  over 20 %.

More: [what it finds](https://github.com/justinschmitz97/120fps/blob/main/specs/findings.md#ids),
[numbers](https://github.com/justinschmitz97/120fps/blob/main/specs/measuring.md#cost),
[all limits](https://github.com/justinschmitz97/120fps/blob/main/specs/README.md#limits),
[command line](https://github.com/justinschmitz97/120fps/blob/main/specs/cli.md),
[changelog](https://github.com/justinschmitz97/120fps/blob/main/CHANGELOG.md).
