# Changelog

## 0.9.0

Rewritten from scratch. Breaking: options, report format, budgets, exit codes
and some file names of 0.8 changed.

### upgrade from 0.8

- needs Node ≥ 22.12, before 22.0
- CI: replace `--save-baseline`, `--check` and `--budget` with
  `npx 120fps --vs origin/<target branch>` on a checkout with full history;
  delete `120fps-baseline.json`
- `--budget` now takes limits: `--budget mount=50,update=8,interaction=100`
- `120fps.config.json` and `--threshold-*` → `--budget`; the limits hold for
  every component of a run
- `--compare <ref>` → `--vs <ref>`
- `--json <path>` → `--json > <path>`; no report file is written by itself
- `--ci` → remove it; every run sets the exit code
- scripts that read the report: new format, a list with one entry per component
- `X.fixture.tsx` → `X.120fps.tsx`, `X.fixture.vue` → `X.120fps.vue`, default
  export unchanged; `scale` is no longer used. A fixture left in place is taken
  for a component
- `X.props.tsx` and `X.120fps.props.tsx` (also `.ts`) → `X.120fps.tsx` with one
  value per prop, not a list: `export default { size: "lg" };`
- `--init-fixture` → `--init`
- `--wrap <path>` → `120fps.setup.tsx` next to `package.json`;
  `120fps.setup.vue` still works; `export const viewport` is no longer read
- exit code 1: too slow, slower, hangs, leaks or throws; 2: could not measure.
  A component that throws while rendering was 1, now it is 2
- `import` from `120fps` no longer works: the JavaScript API is gone; call the
  command with `--json`
- `--report-md` → on GitHub the job summary is written by itself;
  `--report-junit` is gone
- `--curve` and `--isolate memory` → remove them; every run mounts the component
  with 50, 200 and 800 entries of a list prop and looks for leaks
- `--matrix` → gone; for another set of props write a story or `X.120fps.tsx`
- `--explain-props` → `--json` shows the props used, `--init` writes them
- `FPS120_READY_TIMEOUT_MS` → remove it; a page that stands still ends the run
  by itself
- all other options are gone; left: `--vs`, `--json`, `--init`, `--budget`,
  `-v`/`--version`, `-h`/`--help`

### new and changed

- measures Svelte 5, Solid, Lit and Angular (17 and newer) components too, and
  web components inside React and Vue pages, without configuration
- `120fps mcp`: an MCP server for coding agents, which keeps browser and project
  loaded between checks
- without a terminal and outside CI, the text is short
- `npx 120fps` without arguments measures the components changed since the last
  commit
- `--vs <ref>` measures old and new version in turns and fails on what got
  slower: by at least 2.5 ms (1.5 ms
  where one side takes 2.5 times as long) and 10 %. Default budgets count there only for new
  components and new controls
- findings name file and line in your code, with a fix
- besides clicks it types into fields, presses keys, drags and hovers
- what a component needs and you did not give is made up: props, context values
  and answers to requests; the report says so
- the app's own providers, global styles and Tailwind are picked up
- errors and endless loops are located in your source
- `--vs` names the stylesheets that changed when style and layout got slower
- secrets of `.env` files show as `***`
- files that a program of your config changed are named at the end
- times are main-thread milliseconds on a mid-range phone, from a production
  build; budgets are the same for every component

## 0.8.0

- breaking, only for scripts that import from `120fps`: the text of the warning
  about too little time to explore needs the unit as a third value
- `--explore-budget` limits the whole exploration of a run, up to 10 s more; it
  used to count per prop combination. Raise it if a run now stops too early
- after you change which stylesheets are loaded, or Nuxt writes its types again,
  the stored numbers are recorded once more
- new: `--baseline-file <path>`, to keep the baseline out of the repository
- the CI output and reports list the result of every component
- an error while the page loads ends the run at once with the cause
- unbuilt packages of a workspace are measured from their sources
- Vue: components and functions that Nuxt or unplugin import by themselves work,
  as long as they are part of the project
- links that lead to another page are no longer clicked
- a component that throws names the missing provider and quotes the error

## 0.7.0

- breaking: scripts that `import` from `120fps` get only the functions to measure,
  to build a report and to read options; use the command for the rest
- breaking: Babel macros, `.less` and `.styl` files without their compiler end
  the run before the browser starts; install the compiler, or use
  `--no-preflight` for macros
- the time per React component counts one render only, so it is lower than in
  0.6; do not compare it with older numbers
- `X.120fps.props.tsx` is read before `X.props.tsx`; the old name still works
- new: the variable `FPS120_READY_TIMEOUT_MS` sets how long to wait for a page,
  default 90 s
- new: the report says where the time of a run went
- Sass works without `sass` in the project
- PostCSS is configured the way Next.js reads it; Tailwind 4 themes load
- a stylesheet that does not compile is left out and named
- React Native components are measured if `react-native-web` is installed
- the analysis of React renders takes about a quarter of the time

## 0.6.0 and older

See the [changelog of 0.8.0](https://github.com/justinschmitz97/120fps/blob/7358925/CHANGELOG.md).
