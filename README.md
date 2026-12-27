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

React, Preact, Vue, Svelte 5, Solid, Lit and Angular (17 and newer), in Vite,
Next.js, Nuxt, SvelteKit, Astro, webpack or the Angular CLI. Needs Node ≥ 22.12
and installed dependencies.

## use

| command                              | measures                      |
| ------------------------------------ | ----------------------------- |
| `npx 120fps src/Table.tsx`           | one component                 |
| `npx 120fps src/Table.tsx#Row`       | another export                |
| `npx 120fps src/components`          | a folder or quoted glob       |
| `npx 120fps src/Table.tsx --vs HEAD` | did my change help?           |
| `npx 120fps`                         | changes since the last commit |
| `npx 120fps --vs origin/main`        | what this branch changed      |

A component takes about 4 s, 9 of 10 under 15 s; `--vs` measures two versions.

- `--vs <ref>`: compare with a git ref. Slower or faster: by at least 2.5 ms
  (1.5 ms on tiny numbers) and 10 %, and again on a second look
- `--json`: full report
- `--init`: writes `Table.120fps.tsx` with editable props
- `--budget <list>`: ms limits for every component, default
  `mount=50,update=8,interaction=100`; with `--vs` the defaults only count for
  new components and controls

## with a coding agent

Add to `CLAUDE.md`/`AGENTS.md`:

```
After changing a component, run `npx 120fps <file> --vs HEAD`.
Fix findings at the file:line they name, until it exits 0.
```

Without a terminal and outside CI the text is short; `--json` has all of it.

Or as MCP server, which stays open and so needs about a third less time per
check. Install 120fps in the project first, then for Claude Code:

```
claude mcp add 120fps -- node node_modules/120fps/dist/bin.js mcp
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

Other CI: full history (GitLab: `GIT_DEPTH: 0`), install, then
`npx 120fps --vs origin/<target>`.

pnpm: `pnpm add -D 120fps` once (`-Dw` in a workspace root), add
`pnpm/action-setup` before `setup-node` (needs `packageManager`), then run
`pnpm install --frozen-lockfile` and `pnpm exec 120fps --vs origin/<target>`.

- Measures changed components and up to 5 that use changed code, starting none
  after 4 minutes (those 5: after 1), and lists what it skipped.
- To gate only some components:
  `npx 120fps src/checkout --vs origin/main`
- In a Linux container (`node`, slim images), as root:
  `npx playwright-core install-deps chromium` (Alpine: `apk add chromium`)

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

Contexts of Lit, in `120fps.setup.ts`, and what goes around the element:

```ts
import { html } from "lit";
import { themeContext } from "./src/theme";

export const contexts = new Map([[themeContext, { color: "red" }]]);
export default (content) => html`<div class="dark">${content}</div>`;
```

What a Svelte component gets from `getContext()`, in `120fps.setup.ts`:

```ts
export const context = new Map([["cart", { items: [] }]]);
```

Angular providers in `120fps.setup.ts`:

```ts
export const providers = [{ provide: API_URL, useValue: "/api" }];
```

## exit codes

- `0`: fine
- `1`: too slow, slower, hangs, leaks or throws
- `2`: could not measure: throws or never ends while rendering, or a file you
  name has no component

Skipped changes are listed and leave the exit code.

## limits

- Skipped: Node.js code, async server components,
  components that show nothing with made-up props (`--init` helps).
- Svelte: `update` changes the data of the props, since nothing renders a
  component again; effects and derived values that run for nothing are not
  found.
- Angular: a page inside `<router-outlet>` is not shown, `scripts` of
  `angular.json` and a webpack configuration of your own
  (`customWebpackConfig`) are not used, needless change detection is not reported,
  named slots of `<ng-content select>` stay empty, a story counts with its
  `args` only, a default export of the setup file is ignored.
- Run code generators like `prisma generate` first.
- Yarn Plug'n'Play: install it, then `yarn 120fps`.
- No network or login: stub them in the setup file.
- `CHROME_PATH`: browser to use offline.
- Solid: `update` changes the data of the props, since nothing renders a
  component again; memos and effects that run for nothing are not found.
- Times: scaled to a mid-range phone, runs differ by 5 to 15 %.

More: [what it finds](https://github.com/justinschmitz97/120fps/blob/main/specs/findings.md#ids),
[numbers](https://github.com/justinschmitz97/120fps/blob/main/specs/measuring.md#cost),
[all limits](https://github.com/justinschmitz97/120fps/blob/main/specs/README.md#limits),
[command line](https://github.com/justinschmitz97/120fps/blob/main/specs/cli.md),
[changelog](https://github.com/justinschmitz97/120fps/blob/main/CHANGELOG.md).
