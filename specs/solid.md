# solid

`frameworks/solid.ts`, `runtime/solid.ts`

- versions: Solid 1 (`solid-js/web`) and 2 (`@solidjs/web`), told apart by the
  installed `solid-js`
- compiler: project's own plugin; none in its Vite config: `vite-plugin-solid`
  (1) | `@solidjs/vite-plugin` (2) from project, `@solidjs/start` or
  `@astrojs/solid-js`; none there: `error`, install command
- `src/app.tsx`: layout of the pages in `routes/`

## measuring

- component made once per mount, whatever its outermost part shows later; each
  prop is a getter behind a signal
- update: data changes in 1 step (`batch` in Solid 1), label
  `update (changed data)`
  - lists: new array, copy of first item; plain objects: copy
  - text, numbers beside them stay; without any list or object: same value,
    announced as another one
  - not data: functions, elements, booleans, class instances
  - no prop with data, story with `render`, sidecar component: no update metric
- after each step: `flush()` of Solid 2, so its effects count
- controlled props: as in React, also `value` + `onInput`; written back into
  signal
- uncaught error: app built anew for the next step, Solid 2 started again
- controls: `$$click` of delegated events; what Solid 2 listens to at the root
  counts for no control
- `h` for scenes and wrappers makes a function, so context is read below its
  provider

## providers

- setup file, app's shell and stories as in React; shell made inside `render`,
  with the component in a getter
  - Solid 2: also a tag whose only attribute is `value`, like `<Words value>`
- known: `@solidjs/router`, `@solidjs/meta`, `@tanstack/solid-query`
- Solid 2 names no context in its error: library whose import is used on that
  line
- `useContext` imported under another name: read as `useContext`
- `virtual:pwa-register/solid`: no service worker, nothing to refresh
- context without value: component in its module whose name ends in `Provider`,
  else first exported one in the package of the context that renders
  `<Context value>` | `<Context.Provider value>` | `createComponent(Context, …)`,
  with its required props + `open: true`
- none: setup file to write, in the syntax of the version

## findings

- names: component, `A row in`, `The JSX of`, `A handler in the JSX of` + file,
  at line of row function, expression, handler
- long list: line of the row in its only loop (`<For>`, `<Index>`, `<Repeat>`,
  `map`), also where the row is a component of its own; several loops: no line
- kinds: `createMemo`, `createComputed`, `createProjection`, `createSelector` →
  memo; `createEffect`, `createRenderEffect`, `createTrackedEffect`, `onMount`,
  `onSettled` → effect
- advice: `createMemo` for steps, and for mount and update if its result is
  needed in a loop, by the same call twice, or in a component used in a loop or
  twice, also through callers; else do less, since a memo takes as long;
  `onCleanup`, `lazy`; never to avoid a render
- time in `@solidjs/signals` below a function that reads: counts for that
  function; Solid 1: not, setting a store draws in the same file
- function that somebody wrote on the line before JSX: not part of the JSX

## limits

- none about memos and effects that ran for nothing: production build of Solid
  doesn't tell
- none about components by their share: Solid leaves no component in the page
- SolidStart: no server functions, no route data; component in `routes/` gets
  route of router only
