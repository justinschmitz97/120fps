# setup file

`120fps.setup.tsx` (or `.ts`) beside `package.json`: what a component needs
around it and 120fps cannot take from your app. Your app's own providers and
global styles are picked up without it.

## React, Preact

In place of the `div`, any providers; `setup` runs before the component loads.

```tsx
export default ({ children }) => <div className="dark">{children}</div>;
export const setup = () => {
  globalThis.fetch = async () => Response.json([]);
};
```

## Vue

Plugins, here Pinia, in `120fps.setup.ts`:

```ts
import { createPinia } from "pinia";

export const install = (app) => app.use(createPinia());
```

## Lit

Contexts, and what goes around the element, in `120fps.setup.ts`; `themeContext`
is your own:

```ts
import { html } from "lit";
import { themeContext } from "./src/theme";

export const contexts = new Map([[themeContext, { color: "red" }]]);
export default (content) => html`<div class="dark">${content}</div>`;
```

## Svelte

What a component gets from `getContext()`, in `120fps.setup.ts`:

```ts
export const context = new Map([["cart", { items: [] }]]);
```

## Angular

Providers, in `120fps.setup.ts`; `API_URL` is your own token:

```ts
import { API_URL } from "./src/api";

export const providers = [{ provide: API_URL, useValue: "/api" }];
```

## CI

A whole workflow for GitHub, `.github/workflows/speed.yml`:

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

Every CI needs the full history (GitHub: `fetch-depth: 0`, GitLab:
`GIT_DEPTH: 0`), an install and `npx 120fps --vs origin/<target>`.

pnpm: `pnpm add -D 120fps` once (`-Dw` in a workspace root), add
`pnpm/action-setup` before `setup-node` (needs `packageManager`), then
`pnpm install --frozen-lockfile` and `pnpm exec 120fps --vs origin/<target>`.

Linux container (`node`, slim), as root:
`npx playwright-core install-deps chromium`; Alpine: `apk add chromium`.

Only some components: `npx 120fps src/checkout --vs origin/main`. What a run had
no time for is listed.
