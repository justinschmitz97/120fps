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
