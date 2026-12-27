# svelte

`frameworks/svelte.ts`, `svelte-props.ts`, `svelte-kit.ts`, `svelte-shell.ts`,
`runtime/svelte.ts`, `runtime/svelte-context.ts`

- version: Svelte ≥ 5; older: `error` with installed version
- `.tsx`, `.jsx` where the project only has Svelte: `skip`
- compiler: project's `@sveltejs/vite-plugin-svelte`; none installed:
  `svelte/compiler` of the project, without preprocessors
- runes and older syntax (`export let`, `$:`, slots) alike

## props

- `$props()`: its type, also `@type` | `@typedef` of JSDoc; none: names in the
  pattern, defaults, use in markup
  - `{@render name()}` → snippet; `{#each name}` → list; `{#if name}…{:else}` →
    given
  - without a type: `children` → snippet; `onclick` given to an element →
    function
- `export let`: type, else default; `<slot>`, `<slot name>` filled with text;
  slot with content of its own: left as is
- snippet: `<span>` with text
- in `bind:this={…}` of the markup: left out, whatever its type
- `export let` with `HTML…Element` in its type and default `null`: left out
- page and layout of SvelteKit: `data` by type `PageData` | `LayoutData` of
  `./$types`; `form` left out

## measuring

- `mount()` once; each prop a getter behind a signal; `unmount()` for teardown
- update: every prop with data changes in 1 step, label `update (changed data)`
  - lists: new array, copy of first item; plain objects: copy
  - text, numbers: same value, announced as another one
  - not data: functions, snippets, booleans, class instances
  - no prop with data: no update metric
- `flushSync()` after each step, so effects count
- error that a `<svelte:boundary>` catches: `error`, as without the boundary
- `value` + `onValueChange`: written back into signal
- controls: handlers of delegated events; listener of Svelte at root counts for
  no control
- `h` in sidecar and scenes: makes a snippet

## providers

- setup file: default export around component, `context` as Map, `setup()`
- shell: `src/App.svelte`, root `+layout.svelte`, layouts around page that uses
  the component (first one found by its imports)
  - taken: components whose name ends in `Provider`, calls that set a context,
    global styles, what those need
  - `data` in it: by `LayoutData`, else by names
  - line that fails with made-up data: left out, note names it
- known: `@tanstack/svelte-query`, `svelte-i18n`
- context set by a function of the project, like `setTabs()` beside `useTabs()`:
  component that calls it and shows its children, when the measured one itself
  reads it
- context nothing sets: when all else failed, value made up by the text of its
  key, only while component then renders; note names key; else first error stands
  - fails with one of them made up: tried again without that one
- list made up: `{#each}` goes through its items; `$state()` around made-up data
  leaves it as it is

## SvelteKit

- stand-ins: `$app/environment`, `$app/env`, `$app/forms`, `$app/navigation`,
  `$app/paths`, `$app/state`, `$app/stores`
  - `page`: `url`, `params`, `route` by place of file; `+error.svelte`: 404
  - `page.data`: made up by names, note
- `$env/*/public`: `.env` files, else made up, note
- `$lib`, `#lib`, `kit.alias`: from `tsconfig.json` | `jsconfig.json`, else `src/lib`
- `static/`: served
- import of `$env/*/private`, `$app/server`, `*.server`, `$lib/server`: `skip`
- types not generated, or removed by `npm install` (3): note with
  `npx svelte-kit sync`

## findings

- names: function, else `The script of`, `The markup of`,
  `A handler in the markup of`, `A reactive statement in` + file; which one: by
  the call around it in the built code
- kinds: `$derived`, `$derived.by` → $derived; `$effect`, `$effect.pre`,
  `$effect.root`, `onMount`, `beforeUpdate`, `afterUpdate` → effect
- read of a `$state` field: time counts for the function that reads;
  most of it: `$state.raw()`
- long list: line of element in the only `{#each}` that draws it; several:
  no line

## limits

- none about effects and derived values that ran for nothing: production build
  of Svelte doesn't tell
- none about components by their share: Svelte leaves no component in the page
- no data of `load`, no form results; `*.remote.ts` counts as server-only
- `Card.stories.svelte`: not read, `Card.stories.ts` is
- layouts below the root one: only in a git repository
- part of a library without its parent: made-up context, not the parent
