# build

## project

- root: nearest folder with `package.json`, `vite.config.*` or `next.config.*`
- workspace root: topmost `package.json`, no higher than repo's `.git`
- framework, first match:
  - extension `.vue`, `.svelte`, `.astro`
  - `@jsxImportSource` in the file
  - import from `react`, `preact`, `vue`, `solid-js`, `lit`, `@angular/core`; not
    in strings and comments
    - only for types: as if not imported, but before the other dependencies
  - several imported, or none imported and several in dependencies:
    `jsxImportSource` of nearest tsconfig | jsconfig, or of one it references;
    else first of the list below, whatever the order of the imports
  - dependencies: `react`, then `vue` | `nuxt`, then `preact`, `solid-js`, others
  - none: React
- Astro: `skip`, names it
- Vue 2: refused before build, names version
- Yarn PnP: packages found through `pnpapi`; `.pnp.cjs`, but not started by
  Yarn: refused before build, names command
- project's own React, Preact or Vue, never one bundled with 120fps
- no `vite.config`: `@vitejs/plugin-vue` bundled with 120fps, project's
  `vue/compiler-sfc`
  - `vue` not installed: refused, names command of lockfile's package manager
- React 16 + 17: old `ReactDOM.render`; no `react/jsx-runtime`: `createElement`
- Preact: `preact/compat` for `react` + `react-dom`; no findings about renders

## frameworks

- one object per framework in `src/frameworks/<id>.ts`, listed in `index.ts`
- browser's half: `src/runtime/<id>.ts`; Preact uses React's
- nothing else in `src` asks which framework it is
- its Vite options: below the project's own
- its compiler: the project's plugin first, else one of 120fps

## bundler

- Vite in production mode; project's own if ≥ 8 and `vite.config` exists
  - older one: bundled Vite, note names both versions; default import of a
    CommonJS package as before Vite 8: its `default`
    - plugins import project's own `vite`, with exports only the bundled one
      has added, but not `rolldownVersion`; from Node 22.15; below it, plugin
      fails with "is not a function": advice names that version
  - output stays in memory, never written into project
- JSX in `.js`: compiled whatever `jsx` of tsconfig says, not in Vue
- `postcss.config` plugin: package, file inside one, like
  `tailwindcss/nesting`, or path
- own `vite.config`: loaded, without:
  - `build`, `server`, `base`, `test`
  - deploy, check, report and whole-build framework plugins
    - from Node 22.15 the slow ones on a fixed list are not even loaded, if the
      config only calls them in `plugins`
- config fails to load: built without it, with note
  - React Compiler its text turns on: still applied
- own plugin fails in `buildStart`, like a PHP generator: built without it,
  with note
  - build then misses a file: plugin's error shown
- no `vite.config` (Astro, Next.js, Nuxt, webpack, none):
  - tsconfig `paths` + `baseUrl`
  - config: `webpack.config`, `rspack.config`, `rsbuild.config`, `craco.config`,
    object | function; else what a script of `package.json` names by `--config`,
    `build` first
  - `resolve.alias` (`name$`: exact), `source.alias`, `webpack.alias` of Craco
  - `resolve.modules`: folders in their order, for what neither tsconfig nor an
    installed package resolves
  - `DefinePlugin`, `EnvironmentPlugin`, also of Craco's `webpack.plugins`,
    `source.define`: applied; other values than literals, names and objects:
    named in note
  - `alias` of `package.json` (Parcel)
  - import with nothing but types: dropped, also under `verbatimModuleSyntax`
  - `react-native-web` in dependencies: used for `react-native`
    - `.web.*` files first
    - not in dependencies, file imports `react-native`: `skip`
      and says in which package to install `react-native-web`
  - a build error without a place: says whose own build to run, names project's
    plugin that failed + file
  - React Compiler when Babel, bundler or Expo config turns it on
  - loaders of webpack config, package or file, unless Vite does the same,
    `tools` of `rsbuild.config`: named in note
  - `plugins` of Babel config, read from its text: named in note; not those of
    `test` | `development`, React Compiler, `transform-runtime`, syntax only
- `next.config`: run once per root, 30 s (`NEXT_CONFIG_MS`) limit, output
  dropped
  - function gets phase `phase-production-build` + `{ defaultConfig: {} }`
  - its imports may use tsconfig `paths`
  - sees `.env` files, `NODE_ENV=production`, `SKIP_ENV_VALIDATION=1`
  - applied: `env`, `basePath`, `NEXT_PUBLIC_*` it sets in `process.env`,
    `sassOptions` (`additionalData`, include + load paths),
    `resolveAlias` of Turbopack, `resolve.alias` + `resolve.modules` +
    `DefinePlugin` of `webpack()`, `compiler.define`
  - `reactCompiler`: off unless set, options passed on
  - named in note: `compiler.styledComponents` | `emotion`, `swcPlugins`, `webpack()` plugins + loaders, Turbopack loaders
  - webpack builds that `webpack()` starts by itself: not run
  - cannot load: built without it, with note
- JSON turned into code by a project plugin: read as code
- own plugins' `closeBundle`: not called
  - `generateBundle` that throws, like for an entry it misses: note
- between components of a run: hooks of plugins and `process.env` as before
- `.yaml` `.toml` `.graphql` `.md(x)` `.csv` `.xml` that no plugin turns into
  code: error, names file
- `.jsx` + `.tsx` in Vue projects, never React's runtime
  - project's `@vitejs/plugin-vue-jsx`; missing: error with install command
- `process.exit()` in `next.config` or `vite.config`: counts as failed to load
- built `.js` of the repository with source map, inline too: findings name the
  source
  - map is no valid JSON: ignored
- Tailwind 4: compiled by 120fps, also in place of `@tailwindcss/vite`
- PostCSS config, Tailwind 3 + 4, Sass, Less, CSS modules
  - Sass + Less file: compiled once per run, again when it or a file it uses
    changed; not for CSS modules, Tailwind directives, links to files, edits
    while it is compiled
- file that imports `*.macro` | `*/macro`: `babel-plugin-macros` of the project
  runs first, without its other Babel plugins, if `@babel/core` is there
  - syntax that only these know, such as decorators: left to the build
- `@svgr/webpack` | `react-scripts`: `.svg` imports as component
- code that is not generated yet: Prisma's client, and missing scripts under a
  path of a `.gitignore`, without its patterns: stand-in
  - only if nothing is there under that path; else it is a typo: error
  - each export answers as text, list, function, component or object of them;
    names in capitals: themselves, as values of an enum
  - note names files + command; fix of an error only if that names one of them

## variables

- from `.env` files: `NEXT_PUBLIC_*`, `REACT_APP_*`, `PUBLIC_*`, `GATSBY_*`,
  `EXPO_PUBLIC_*`, `BUN_PUBLIC_*` in `process.env`
  - `import.meta.env`: Vite's prefix; no `vite.config`: `PUBLIC_*` +
    `BUN_PUBLIC_*` too
  - `PUBLIC_URL`: empty unless set
- example value of `*_URL` that is no address: `https://example.invalid`
- Parcel: every name of the `.env` files the code reads
- public names only `.env.development` sets: its values, note names them
  - other value there than in production, read by the component's files: note
- names no `.env` file sets: values of `.env.example` | `.sample` | `.template`
  (app and workspace root), in both; note
- mount fails: once more with made-up values for variables the sources read;
  note names them
  - `*URL`, `*URI`, `*ENDPOINT`: `https://example.invalid`
  - `*_KEY`, `*_SECRET`, `*_TOKEN`, `*_ID`: text
  - `SKIP_ENV_VALIDATION`: `1`
- else no value without public prefix in a real `.env` enters the bundle
- `react-dom`: the copy whose version is that of the package's own `react`
- unbuilt workspace package: sources used, `dist/x.css` | `.mjs` → `src/x`,
  `.css` also from `.scss`
  - folder without `index` is no source
- `@/` + `~/` without config: `src/`, `app/`, root
- `folder/file` that nothing resolves: looked up there too
- missing package that `node_modules` code requires: throws when required
- bundle: no line holds code of two source lines of the project
- config + plugins write below workspace root:
  - existing files stay unchanged, new ones deleted at exit
  - file of somebody else in folder that build created: stays, with folder
  - also in Node programs and worker threads they start; not in other programs
    - build started a program or thread: command names files changed by anybody
      during a build at the end on `stderr`, with that program + config or
      package that did
    - never put back, since the user may have saved it
    - also single ignored files, not whole ignored folders; without Git, or if
      Git takes > 1 s: every file outside `node_modules`, for ≤ 1 s
    - not in the MCP server
  - `node_modules` exempt
- import that does not resolve: message names importer, line and next step,
  also for `import()` that fails only on the page
  - `install` | `add` with the lockfile's package manager
  - unbuilt workspace package: its `build`, `generate`, `ready`, `prepare`,
    `build:*`, `compile*` or `bundle*` script
  - never `add` for a package or folder of the repository: names it, says to
    list, restore or map it
  - tsconfig `paths` to a missing file: names the target
  - missing file in a folder of the project: names folder and closest file

## stand-ins

- common `next/*` modules
- Gatsby: static queries get made-up data, with note; `siteMetadata` is an object
  - images of `gatsby-plugin-image`: empty boxes of their size
- Next.js + Nuxt routes
  - parameters: `[name]` below `app` | `pages` = `"1"`, `[...name]` = `["1"]`
    - `[lang]`, `[locale]` = `"en"`
  - `usePathname`: route of file's own folder, else `/`; other names: undefined
- Vue Router: each `:name` of `path: "…"` in files or folders named `*rout*`,
  and of `pages/[name].vue`, is `"1"`; also names read from `route.params`
- TanStack Start server functions: JSON of `GET /server-function`, which stays
  open unless stubbed
- `astro:actions`, `astro:transitions/client`: do nothing, with note
- Docusaurus: `@site/*`, `@theme/*` (`src/theme`, then theme-classic),
  `@docusaurus/*`, own config, `static/`
  - navbar without links to docs, with note
- `<html>` + `<body>` in JSX: a `<div>`; what they carry goes on the page's own
- inline `<script>` that React writes: runs once, as if server had sent it
- `module.hot`: undefined
- WXT: `storage`, `useAppConfig`, names of React | Vue, exports of
  `components`, `composables`, `hooks`, `utils` need no import
- Plasmo: `data-base64:` (data URL), `data-text:`, also with `~` for the root
- `window.docusaurus`, `chrome` + `browser` (extension packages, also by
  workspace root or `manifest.json`), names of `exposeInMainWorld` (Electron),
  Tauri's internals: one object that answers nothing, with note
  - `chrome.storage.*.get`: empty, or the given defaults
  - what a setup file sets there stays
  - browser has its own `chrome`: only what that lacks
- app's module of translations that does not resolve: left out, with note
- `dotenv/config`: empty
- Clerk (React): own hooks and components, made-up user and organization, note
- `next-auth/react`: made-up user unless app passes a session, note once read
- not built with Vite: `regeneratorRuntime` global, if installed
- Inertia `usePage` + `Head`: made-up user and page, with note
  - the rest of the package stays
- Nuxt's `#app` + auto-imports, also in `.vue` files of its modules
  - `.nuxt` in project root | one folder below
  - `#build/…`: file in `.nuxt`; not on disk → `#app` stand-in
  - `useAppConfig`: app's own config
  - `useAsyncData`: runs its handler; `useFetch`: asks `globalThis.$fetch`
    - no data: note names the way to give some
  - `@nuxt/fonts`: note, fallback fonts
  - color mode: light
  - `useNuxtApp().$i18n`: locale `en`, texts as their keys
  - `@nuxtjs/i18n`: `useI18n` of vue-i18n with one locale, paths as they are
  - Nuxt UI: colors of app config; UnoCSS module: its Vite plugin
  - component without a stand-in, like `NuxtLayout`: only its content
  - `NuxtImg`, `NuxtPicture` of `@nuxt/image`: plain `<img>`
- images, links and routers render, but navigate nowhere
- Next static image import: `src`, `width`, `height`, `blurDataURL`
- Astro image import: the same object, without a size
  - size cannot be read, like pointer of Git LFS: without it, note names file
- Monaco's editor worker: bundled with what it imports
- `next/font`, also from packages like `geist`: `className`, `variable`, `style`
  - local: project's files loaded
  - Google: family `__Name` then `fallback` | generic family; note names fonts
- `"use server"` files: every export does nothing, note names those in use
- Pinia: one store set active as soon as `pinia` loads
- build reaches `import "server-only"` → `skip`
- page fails to load, and a project file pulls in Node's modules: `skip`,
  names file; the same for a call into them while rendering

## global styles

- stylesheets + i18n imports of entry file, its imports, Storybook preview
  - entry is a Next.js `layout`: all layouts around the file, outer first
- stylesheets linked in `index.html` | listed in `nuxt.config`
  - none found: conventional one, like `src/index.css` or `app/globals.css`
- `@nuxtjs/tailwindcss` with Tailwind 3, as the module does:
  - `assets/css/tailwind.css` of the project, else Tailwind's own, loaded first
  - no `postcss.config`: Tailwind with `tailwind.config`, scans the app folders
- Vue compiler: the project's, also when pnpm hides it from the root
- `nuxt.config` with `preprocessorOptions`: run, `vite.css` ones applied
  - cannot load: built without them, with note
- Tailwind 4: compiled before Vite's `@import` step
  - aliases like `#build/ui.css`: resolved by the bundler
- Tailwind project, no global stylesheet loads Tailwind: note
- package of a workspace without global stylesheet, component with classes and
  without a stylesheet of its own: note
- stylesheet that is not there, behind an alias too: left out, with note
  - of a workspace package: folder and command that builds it
  - one a plugin makes up under another name, like `uno.css`: kept
- stylesheet that does not compile: error, exit 2, `file:line` + cause
  - PostCSS config that fails, `.postcssrc*` too: named, not the stylesheet
  - undefined Sass variable: named, with `additionalData`
  - package it needs is missing: install command
  - missing font file, remote `@import`: no error
- `@import` of CSS that does not resolve: names it and stylesheet that has it
- `<html>` + `<body>`: `class`, `lang`, `dir`, `data-*`
  - code for one fails in the page: left out, note names file + attribute
- Vue plugins of the entry: set up one by one, inside their `if`
  - one fails: note names it
  - from `index.html` | `public/index.html`, without placeholders; not in Next.js
  - from root layout | `_document` | entry file: values and spreads
    - needs parameter, `await` or a hook: left out
    - `cn(…)`, `[…].filter(…).join(" ")` or template with such a part: the other
      parts of the class
    - code it needs does not build or throws: left out, with note
  - several root layouts: nearest above component, else first, with note
- stylesheet links to other hosts in these files: note names them

## providers

- `120fps.setup.tsx`, nearest to component, up to workspace root
  - loaded before the component's module, so it can set what that reads while
    it loads
  - messages name `120fps.setup.ts` in Vue projects
- providers around root in app's entry file, with values
  - `NextIntlClientProvider` without `locale`: left out, made-up one if needed
  - measured component is one of these files: without those it brings itself
  - outside those of setup file, which win
  - styles rendered as element, like `<CssBaseline />`, `<GlobalStyle />`
    - in `a ? b : c`: those of `c`, if it has providers
  - providers in both halves of `a ? b : c`: those of `c`
  - Vue: plugins + `app.config.globalProperties` of entry file
  - Vue: `…Provider`, `v-app`, `UApp` in template of
    `App.vue`, with fixed values and imports as props
  - mount fails with them: tried with Vue's plugins only, then without
  - theme provider left out: note names it, unless setup file exists
- added only when mount fails:
  - library named in error:
    - React Router (made-up loader data), TanStack Query, next-auth (made-up
      user), React Hook Form, react-admin (no records), LiveKit (not
      connected), nuqs, Expo Router (names of files in `app/`)
    - TanStack Router hook without a match: route the component names, loader
      data made up
    - next-intl, react-intl, vue-i18n (also `$t` missing): texts of
      `{locales,messages,lang,translations}/en…json` | `.yml`, else keys
    - Vue: Unhead
  - React: parent component named by error, props made up from its types
    - hook that is `null`: `useCart` → `CartProvider`
    - hook whose context is empty: `…Provider` exported beside it
    - module of part or hook first: `MenuItem` within `Menu` →
      project's `DropdownMenu` beside `DropdownMenuItem`
    - else exported anywhere in project, also as `Aside.Provider = …`
    - not a `…Provider`: `open`, and inside parents added before
  - Vue: component named by "must be used within X", open: project's
    `XProvider.vue` | `X.vue`, else `X` of Reka UI | Radix Vue
- React, always, without note:
  - TanStack Router; Docusaurus' router, route, theme and layout providers
  - next-i18next with the English texts, if `i18next` + `react-i18next`
    resolve from root
- Vue, always, without note:
  - Vue Router installed and app's own not applied: empty router
  - `push` + `replace` stay on page, unknown route name resolves to `/`
  - Nuxt: `$route`, `$router`, `$config`, `$colorMode`
  - setup that awaits, all components in Nuxt, and app whose entry or a file it
    imports has one: `<Suspense>` around it
    - Nuxt, still pending 0.3 s after a mount: from then on without it
  - child that awaits and does not show: named in note
  - Quasar CLI: Quasar with all its components, `quasar.css`
- lazily loaded pages of route tables: left out
  - component shows `RouterView`: kept
- TanStack Router: providers of the app that need its router get it without pages,
  only with `__root`
  - component, or what it imports, names a route: with all pages
- left out: providers with values from function parameters or `await`
- mounted once and kept; provider cost not measured
- note names additions and what they lack

## made-up data

- when: component made a GET, uses TanStack Query or `react-redux`, or reads a
  React context, and one of these is on the page
  - nothing or a loading state, also beside the rest
  - part that awaits
  - list without rows, see measuring
  - not with sidecar or story, nor for `Skeleton.tsx` and the like
  - not with a setup file that has data: `setup`, `fetch`, store, `value=`, …
  - kept only if data was read and nothing is missing then; else first try
    stays, with its notes and its reason
- each with a note
  - TanStack Query: every query has data from the start
  - GET by `fetch` | `XMLHttpRequest`, path without file extension: JSON, same
    object per address
    - others stay unanswered, also beyond 500 per second
  - React contexts the component reads, ≤ 3 hooks deep: fields of the type that
    nothing sets; also contexts their module keeps to itself
    - nothing shows at all: `open`, `is…Open` and their kind are on
  - Redux: what `useSelector` reads and state does not hold; same object until
    state sets it
  - Nuxt, component that awaits or fetches, nothing shows or it throws:
    `$fetch`, `useFetch`, `useAsyncData`
- never set: `next*`, `*cursor`, `hasNext*`, `hasMore*`, `*error(s)`,
  `*failure`, `*failed`; flags: false
- step that throws on a line with a made-up name: note, number not usable, no
  finding
- `--vs`: old version gets the same; contexts it does not have are left out
- data of a route's `loader` | `clientLoader`: by its return type, in
  `useLoaderData` and prop `loaderData`
  - file without a loader: by `useLoaderData<T>()` | `as T`
- file of a TanStack route: `Route.useLoaderData()` by the return type of its
  `loader`; `useRouteContext`, `useParams`, `useSearch`, `useLoaderDeps` by theirs
  - note names them

## errors

- `file:line` in project and next step, where known
- broken JSON, also `package.json`: line of the mistake
- `undefined` that is an import the module does not export: names both,
  also in the script of a `.vue` file
- missing provider: names context | key | library provider, prints setup file
  with `FILL_IN` where value is unknown
  - also for `static contextType`, and for a project hook with a provider
    beside it whose value the failing line reads
  - renders nothing: names the context the file reads, the guarded one first
  - `useLoaderData`: setup with a router whose loader returns real data
- error thrown by the setup file: says so
- error in a file that imports `*.macro` | `*/macro`, project's Babel plugins
  not run: names the macro
- nothing shows
  - `<NuxtPage>`, `<RouterView>`, `<Outlet>`: `skip`, names a page to measure
  - `<Navigate>`, `redirect()`, `navigate()`, `router.push()`: `skip`, names
    line + condition, says to set that state in the setup file
    - only if called while mounting, not by a handler
    - no condition, path with a page file below `app/` | `pages/`: names it
- component Nuxt does not know: `npx nuxi prepare`
- `X is not defined`: set `globalThis.X` in the setup file
- `cookies()`, `headers()`, `__dirname`: `skip`, runs on the server
- no prop near the failing line: names the project's data used there, else
  advises the setup file, not props
- missing package, missing React or Vue 3, missing `extends` of tsconfig:
  named as such
