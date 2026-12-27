# solid

`frameworks/solid.ts`, `runtime/solid.ts`

- versions: Solid 1 (`solid-js/web`) and 2 (`@solidjs/web`), told apart by the
  installed `solid-js`
- compiler: project's own plugin; none in its Vite config: `vite-plugin-solid`
  (1) | `@solidjs/vite-plugin` (2) from project, `@solidjs/start` or
  `@astrojs/solid-js`; none there: `error`, install command
- file of a project with several frameworks: first import of one, else
  `jsxImportSource` of nearest tsconfig

## measuring

- component runs once; each prop is a getter behind a signal
- update: every prop gets changed data in 1 step, label `update (changed data)`
  - lists: new array, copy of first item; plain objects: copy
  - other values: unchanged
- after each step: `flush()` of Solid 2, so its effects count
- controlled props: `value` + `onInput`, `open` + `onOpenChange` like in React,
  written back into signal
- controls: `$$click` of delegated events; what Solid 2 listens to at the root
  counts for no control
- `h` for scenes and wrappers makes a function, so context is read below its
  provider

## providers

- setup file, app's shell and stories as in React
- known: `@solidjs/router`, `@solidjs/meta`, `@tanstack/solid-query`
- context without value: component in its module whose name ends in `Provider`,
  else first one of the project that renders `<Context value>` |
  `<Context.Provider value>`, with `open: true`
- none: setup file to write, in the syntax of the version

## findings

- names: component, `A row in`, `The JSX of`, `A handler in the JSX of` + file,
  at line of row function, expression, handler
- kinds: `createMemo`, `createComputed`, `createProjection`, `createSelector` →
  memo; `createEffect`, `createRenderEffect`, `createTrackedEffect`, `onMount`,
  `onSettled` → effect
- advice: `createMemo`, `onCleanup`, `lazy`; never to avoid a render

## limits

- none about memos and effects that ran for nothing: production build of Solid
  doesn't tell
- none about components by their share: Solid leaves no component in the page
- SolidStart: no server functions, no route data; component in `routes/` gets
  route of router only
