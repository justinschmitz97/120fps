# Changelog

## 0.9.0

Rewritten from scratch. Breaking: options, report format, budgets, exit codes
and some file names of 0.8 changed.

### upgrade from 0.8

- needs Node ≥ 22.12, before 22.0
- CI: replace `--save-baseline`, `--check` and `--budget` with
  `npx 120fps --vs origin/<target branch>` on a checkout with full history;
  delete `120fps-baseline.json`
- `--budget` now takes limits: `--budget mount=50,update=16,interaction=100`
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
- all other options are gone; left: `--vs`, `--json`, `--init`, `--budget`,
  `-v`/`--version`, `-h`/`--help`

### new and changed

- `npx 120fps` without arguments measures the components changed since the last
  commit
- `--vs <ref>` measures old and new version in turns and fails on what got
  slower; default budgets do not count there
- findings name file and line in your code, with a fix
- the app's own providers, global styles and Tailwind are picked up
- errors and endless loops are located in your source
- times are main-thread milliseconds on a mid-range phone, from a production
  build; budgets are the same for every component

## 0.8.0

Field-test run 7 remediation: fifty repositories measured against 0.7.0 (`f54be55`),
plus a further twenty-one new-repo diagnosis, closing eight clusters.
A fatal page error or a same-origin module server error that lands before readiness now ends the
run the moment it happens instead of waiting out the full bound, and the diagnosis that names the
cause is appended to the readiness report rather than replacing it: taxonomy's `env.mjs: Invalid
environment variables` throw ends the run in 4 s instead of 93, directus's `.yaml` module 500s end
it in 10 s instead of 94, twenty's unresolved `applyDiff.ts` import ends it in 25 s instead of 97,
and n8n's `~icons/` virtual-namespace 500 ends it in 25 s instead of 100. Every navigation now
carries the same bound the readiness wait advertises, instead of Playwright's own 30 s default.
uptime-kuma's sass 1.42.1 — installed, but too old for the `compileStringAsync` API Vite 7 calls —
is named instead of the run waiting out the bound with no diagnosis at all, and a `next/font/google`
import, a Next.js build-time module 120fps has decided never to shim, is now refused in the dry run
with the same words and exit code the real run already used (M129).
An unbuilt workspace sibling that a monorepo app imports by package name is now walked, typed and
aliased as its own package instead of stopping at the `node_modules` boundary three subsystems
disagreed about: directus's `.yaml` edge, previously invisible to the preflight walk, is a hard
refusal before the browser in the dry run and the real run identically; dub's `icon` prop, previously
invisible because the sibling's own types never resolved, is now extracted and required; twenty's
dry run drops from 149 false stale-alias lines to zero once an alias is judged against the tsconfig
that governs the file that wrote it rather than the measured package's own table; and a query-suffixed
alias import (`?url`, `?raw`, `?worker`) whose target exists is never wrongly flagged as broken, while
one whose target is genuinely missing inside the measured graph is now a hard preflight refusal
(M130). The dry run itself now resolves each module once per run instead of once per candidate, and
reads each tsconfig once per absolute path instead of re-parsing it every time, so posthog's
three-candidate `--explain-props` falls from 316 s to 116 s with byte-identical output (M135).
The entry chain that finds the stylesheet a typical app loads now follows the shapes the corpus
actually uses — React Router 7 and Remix's `app/root.tsx`, a `nuxt.config`'s literal `css:` array
including a package entry, a bound import carrying `?url`, and one hop below the entry in source
order — and a bare package stylesheet specifier resolves through a wildcard `exports` pattern as well
as an exact key; an import carrying `?inline` or `?raw` is never injected, because it hands the page
a string, not a sheet. The ranked walk no longer stops at the first candidate it cannot preprocess,
every sheet that matched nothing collapses into one disclosure line instead of drowning the few that
matter, and a `Stylesheets: none found` line now names the reason it found nothing instead of
asserting a search that never happened. M122's Sass disclosure now also covers a stylesheet reached
through this walk, not only one reached through the module graph (M131).
A passing run now pays for less of its own overhead and labels what it paid for truthfully: the
`calibration` phase holds only calibration, with the wrapper overhead, session close, schema
extraction and combination planning it used to absorb split into a new `setup` phase; the React
analysis pass measures each distinct prop set once instead of re-measuring the same auto-scale combo
up to four times; and the memo pass no longer mounts and rerenders a tree that carries no memo fiber.
`--explore-budget` now bounds the whole explore phase — the first combo, a single-combo run, and
every one of curve mode's scale points included — instead of a hardcoded per-combo default the flag
never reached: rallly's curve mode falls from 205 s to 47 s and novu's explore phase from 33 s to
18 s under the same `--explore-budget 30`. `observerTiming`, the cheaper sampling path the code
already named as the answer to explore's dominant cost, is now reachable by a caller as an opt-in;
it is not a new default (M134).
Explore no longer measures the browser's own attempt to leave the page: an anchor whose resolved
origin differs from the harness page, that carries `target="_blank"` or `rel="external"`, or whose
`href` is a `mailto:`/`tel:`/handler-less `javascript:` scheme is not exercised, and the discovery
line names how many targets were skipped and why. If a click nonetheless opens a popup or navigates
away, the run closes the popup, returns to the harness page, stops exercising that target, and
reports it as skipped rather than measuring the result. Withholding a FAIL on a noisy machine was
evaluated and not adopted: the signal was circular, the reconstruction was unsound, and it would have
contradicted the standing contract that budget verdicts are absolute, so a per-step breach still
fails however the noise sentinel classifies the machine (M137).
`--ci`, `--report-md` and `--report-junit` now carry the run's real verdicts instead of the empty
array nothing ever filled: every measured component's row matches the verdict the terminal printed,
and a sweep that exits 1 without any component reporting a failure gains one synthetic JUnit
testcase, named `120fps run`, whose failure says so. A `--check` run that reuses a stored verdict now
says exactly that and nothing else — no baseline-comparison line, no environment-match line, no mode
line, no measurement-basis line, and no interaction-count hint for a component it did not measure —
and it carries the reused entry's own warnings, replayed with control characters stripped and bounded
to ten entries of 300 characters each rather than lost to the cache; a stored entry recorded under a
different mode is named and re-measured rather than silently ignored. `--baseline-file <path>` names
where `--save-baseline` writes and `--check` reads, so a run need not dirty the measured repository;
it is refused before anything is measured when it names one file for a sweep spanning multiple
project roots, and a baseline that cannot be read names the path in its error (M138).

Every warning a passing run prints is now a statement the run can support, printed once, and names
what to change: a component that declares no props — soybean-admin's `soybean-avatar.vue`,
lobe-chat's `memo`-wrapped `Divider` — says so and states that extraction did not fail, and keeps the
old hedge only when the run has an actual reason to suspect a failed extraction, named in the same
line. A Vite config note names only the alias entries the run actually dropped, not `resolve.alias`
wholesale, and names a computed `plugins:` expression by its callee (`setupVitePlugins`,
`getPluginsList`) instead of calling it anonymous; the project-level note itself is now produced once
per measured component instead of once per candidate, so vue-pure-admin's three-candidate dry run
prints it once instead of three times, identically in the dry run and the real run. Node's own
`MODULE_TYPELESS_PACKAGE_JSON` warning about a project's own config file — midday's and plane's
`tailwind.config.ts` — no longer reaches the user's terminal, while 120fps's own warnings are
unaffected. Output a third party writes through `console.error` during a run — rallly's 7
`enhanced-resolve` stack lines from the Tailwind PostCSS plugin — is captured and printed, attributed
to the package that wrote it, only when no 120fps warning already reports the same fact; `DEBUG`
still shows everything. `--no-css` is honoured by the dry run exactly as it decides the real run, so
`--explain-props --no-css` reports no stylesheet instead of the file the real run was told to skip. A
provider hint names the hook the file actually imported — `react-router (useNavigate)` only when the
file imports `useNavigate`, otherwise "imports react-router" alone — instead of a hook the table
merely associates with the package. And anything-llm's warning now carries one `⚠ Warning:` prefix
instead of two (M132).

A render failure now names the provider it suspects and why: the scope table covers `@mantine/`,
`@chakra-ui/` and `@trpc/` beside `@radix-ui/`, and names the representative hook of `react-intl`,
`jotai`/`jotai-scope` and `@trpc/tanstack-react-query`/`@trpc/react-query`; when more than one
candidate exists they are ranked by whether the captured page error's own words name them, and the
remedy quotes that error — docmost's `@mantine/core` import now ranks first with `MantineProvider was
not found in component tree` as its evidence, and ai-chatbot's `@radix-ui/` import ranks the same way,
where the baseline found no suspect at all. A growth hint is never fitted over a tree that did not
render, in combo mode and curve mode alike, so trigger.dev's six non-rendering combos no longer
produce a `superlinearGrowth` hint over a curve that measured nothing. A prop named for a dimension —
`width`, `height`, `size`, `x`, `y`, `r`, `cx`, `cy`, `rx`, `ry`, `strokeWidth` — and typed `string`
synthesizes `"16"` instead of the placeholder `"test"` that rendered `<svg width="test">` on every one
of linkwarden's samples; a prop shaped `React.ElementType` synthesizes `"div"` instead of reaching
React as `undefined`, which is what threw on every scale row of dub's required `icon` prop. A
synthesized placeholder value that still reaches the DOM of a combo that rendered is disclosed as
`[harness fault]`, naming the prop, the value and the page error that names it, without changing the
combo's verdict. `--help` now describes exit 1 as the union of what it actually means — over budget, a
regression under `--check`/`--budget`, or a render error — and the README's render-error section gains
a worked example linking to the `120fps.setup.tsx` recipe (M133).

A Vue app's own generated auto-import maps — `components.d.ts`, `.nuxt/components.d.ts`,
`auto-imports.d.ts` — are now read and resolved in staged steps instead of leaving an auto-imported
identifier a free variable, without ever executing the project's Vite config: when a project does not
declare `@vitejs/plugin-vue` itself but a framework it does declare depends on it — Nuxt, then Vite —
the harness resolves the plugin through that framework's own dependency closure instead of only
through hoisting. A `components.d.ts` or `.nuxt/components.d.ts` map is parsed into a name-to-module
table and registered before mount for every entry whose module resolves inside the project's own
source tree; a dependency's own entry is named, not registered — the milestone's own stop condition
(C12) fired: registering `@nuxt/ui`'s `<UCarousel>` in full let it resolve and then fail to load with
a Nuxt-context error the browser reported as a 500, which `defineAsyncComponent` turned into a
silent, empty-tree pass, so only project-source entries are registered instead. An `auto-imports.d.ts`
map prepends an import for a free identifier the measured component's own module graph references,
scoped to that graph and never touching a module that already imports or declares the name. Every map
the run reads is named in its disclosures and joins the run's source fingerprint, and a registered
component the browser cannot fetch is named rather than silently rendering nothing. ADR
`0006-generated-declaration-files-are-a-resolution-input.md` records the decision. wg-easy, which
could not compile a single `.vue` file, drops from a 93 s setup-error to a 17 s pass; vitesse,
vue3-element-admin and it-tools move from a diagnosed `ReferenceError` to a pass; scaffold-nuxt's
"found via a hoisted transitive install" warning is gone; nuxt.com still aborts on the same
Nuxt-context error, but now names `UCarousel` and `ProseImg` and the map file that resolved them,
where the baseline's log never named the missing component at all (M136).

**Upgrading:** `phaseTimings` gains an eleventh key, `setup`, between `calibration` and `mount`; all
eleven keys still sum to `total`, and a baseline recorded before this key existed reads it as absent
without otherwise changing. A baseline recorded against a project whose discovered stylesheet list
has since changed re-records once, because the environment fingerprint's `css` list is now more often
accurate than before (M131); a baseline recorded against a project whose generated auto-import maps
have since regenerated re-records once for the same reason, because `generatedMaps` also joins the
fingerprint (M136). `--explore-budget` now bounds the whole explore phase rather than a hardcoded
per-combo default, so a slow machine explores fewer steps within the same bound instead of running
past it, and the run discloses when the budget stopped it, with one deliberate overrun: a combo that
starts with less than ten seconds of budget left is given ten seconds anyway rather than a walk too
short to reach a second state, so the phase can end up to ten seconds past the flag, disclosed on the
combo that carried it. `EXPLORE_BUDGET_WARNING` gained a third parameter (a unit name, `"prop combos"`
or `"scale points"`) and now names `--explore-budget <seconds>` as the way to raise it. A synthetic
curve's scale probes now carry the first measured combo's props beside `__120fps_scaleN`, so a
component with a required prop renders on its scale rows instead of throwing `Element type is invalid
... got: undefined` on every one of them. `--baseline-file <path>` is a new flag for `--save-baseline`
and `--check`; without it, the destination is unchanged. `--report-junit` may now contain a `120fps
run` testcase for a sweep that exits 1 without any component reporting the failure. `BaselineEntry`
gains an optional `warnings` field; a baseline file recorded before this release has none and loads
unchanged.

Known limits, by decision: a budget verdict is never downgraded for machine noise, even on a per-step
interaction breach — the evidence for a noise-based gate was circular, and the standing contract that
budget verdicts are absolute stands (M137); a framework-bound listener on a non-`http(s)` anchor —
Vue's `@click`, React's `onClick` — leaves no attribute for the discovery walk to read, so a
`javascript:` anchor bound only that way is still declined as a non-http link (M137). A Nuxt
composable or `#imports` binding, and a component a dependency provides through its own auto-import
map, are not supplied; the run names what it did not register rather than attempting a Nuxt
application context a bare `createApp` cannot provide, and a registered component the browser cannot
fetch is disclosed by name rather than failing the run — the milestone's own falsifier found that
requirement, and a future milestone owns it (M136). Two workspace siblings declaring the same alias
pattern to different targets cannot both be served by one Vite alias list; the conflict is disclosed
by name and the measured package's own target wins, per-importer resolution is disclosed, not served
(M130). Third-party output is captured only at `console.error`; a tool that writes straight to
`process.stdout`/`process.stderr` (linkwarden's daisyUI banner) still streams raw, because wrapping
the stream itself would buffer 120fps's own diagnostics (M132).

## 0.7.0

Field-test run 6 remediation: ten milestones closing run-6 smoke clusters 1 through 9 (cluster 9,
twenty's unbuilt-workspace-sibling subpath, by M126) plus the callback-identity performance finding,
closed.
The harness now loads a project's PostCSS config the way Next.js loads it: a string plugin name, a
`[name, options]` tuple, and a config re-exported from a shared tooling package all resolve, each
plugin resolved from the directory that actually declares it, so a shape `postcss-load-config`
rejects no longer ends the run as a harness-ready timeout (M119). A late `@import` — Tailwind 4's own
`@import 'tailwindcss'` followed later by a second import after some `@custom-variant` lines — is
hoisted ahead of the statements Vite's inliner already allows before an import, so the theme it
points at still reaches the compiler instead of being silently deleted (M120). A stylesheet candidate
whose Tailwind dialect contradicts the installed Tailwind major is skipped before it is ever injected,
and every injected stylesheet is compiled once, bounded at 20 s: one that throws is dropped and
reported with the compiler's error, one that "did not compile within 20 s" is dropped and reported as
such, both ending in the harness's existing "the component may render unstyled" disclosure instead of
an unexplained ready timeout (M121). A readiness timeout now names the global it waited for
(`window.__120fps`), the seconds it waited, the two usual causes, and `FPS120_READY_TIMEOUT_MS` as the
way to raise the bound, instead of the bare sentence "did not become ready within timeout." on its own
(M125). A workspace sibling's `exports` subpath that builds flat into a nested output layout (twenty:
15 of its 20 export keys) resolves to its own source the same way the sibling's root entry already
does, instead of stopping the run on an unaliased subpath (M126). A component whose import graph
reaches `react-native` is measured through `react-native-web` when it is installed, and the run stops
naming React Native and the importing file instead of ending in a wall of raw esbuild errors when it
is not; a `.d.ts` entry a tsconfig's `customConditions` selects is never handed to the dependency
pre-bundle either way (M127). The callback-identity pass, previously 97% of the React analysis phase,
now measures each distinct prop set once instead of up to four times and skips a `*Capture` prop whose
bubble twin it already probes, so the analysis phase runs roughly 4x faster on both profiled repos;
`renderAttribution` is measured in its own reset-mount-rerender window instead of accumulating across
every callback arm (M128).

**Upgrading:** `FPS120_READY_TIMEOUT_MS` is a new environment variable, read as a positive whole
number of milliseconds; an unset, non-positive or unparseable value keeps the default of 90000 and is
disclosed once per process. `renderAttribution`'s `renderCount` and durations are redefined as a
single reset-mount-rerender window (M128) rather than an accumulation across every callback-identity
arm: values are smaller by design and not comparable against a 0.6.0 baseline for that field alone;
every other reported field is unaffected. `sass` is now a dependency of 120fps itself (install size
grows; a project's own sass still wins whenever it resolves from the measured package or its
workspace root). A `babel-macro` import that used to print as a warning and let the run continue is
now a hard preflight refusal before the browser; `--no-preflight` bypasses it the same way it bypasses
every other preflight hit.

A `.scss`/`.sass` import in a project that declares no Sass implementation now compiles with the Sass
120fps ships instead of dying 30 s later on Vite's raw install hint, and the run says so once, in the
dry run and the real run with the same words, naming the version; a `.less` or `.styl`/`.stylus`
import whose implementation resolves from neither the project nor 120fps is a named refusal before the
browser, carrying the install command for this repository's own package manager (M122). A Nuxt project
whose generated `.nuxt/` directory is missing a file its own tsconfig names is refused before the
browser, identical in the dry run, naming the `nuxi prepare` remedy; a readiness timeout that captured
no page error at all now names the stylesheet the run injected as the first suspect, with `--no-css`
and `--css <file>` as the two commands that decide whether it is the cause — a ranked suspect, never a
verdict (M123). A component whose import graph reaches a Babel macro import 120fps cannot compile
(`*/macro`, `*.macro`, `babel-plugin-macros`) is refused before the browser, with the same message in
the dry run and the real run, naming the importer, the macro and the compiler the project declares for
it; `--no-preflight` bypasses the refusal and runs the rest of the pipeline unchanged (M124).

Module layout (M118, ADR 0005): `src/` is nine stage directories (`cli`, `pipeline`, `analysis`,
`report`, `browser`, `harness`, `props`, `project`, `shared`) with one-responsibility files of at
most 800 lines, value imports pointing one way through stage `index.ts` files, one helper per fact
in `src/shared/`, and comments that state the invariant instead of the milestone. Two unit tests
enforce the layout. No measured behaviour changes: the unit suite reports the same passing set before
and after, and `--explain-props` output is byte-identical.

**Upgrading:** the CLI binary is `dist/cli/main.js` (the `120fps` bin entry follows; `npx 120fps`
is unchanged). The package's programmatic surface is now the curated set in `src/index.ts`
(`analyze`, `buildReport`, the Report types, `formatMarkdown`, `formatJUnit`, `loadBudgetConfig`,
`validateBudgetConfig`, `hintsForReport`, `formatHints`, `HINTS`, `parseArgs`, `PropSchema`,
`PropCombination`). This is breaking for anyone who imported 120fps programmatically beyond that
set: 325 runtime values and 106 types the 0.6.0 barrel re-exported (`measureMount`, `explore`,
`extractProps`, `buildAndServe`, `runPreflight` and the rest) are no longer reachable from the
package root. The capability was real but never documented.

Field-test run 5 remediation: the thirty confirmed findings against 0.6.0, closed.

**Upgrading:** preset lookup now checks `<stem>.120fps.props.tsx` and `<stem>.120fps.props.ts` before the
existing `<stem>.props.tsx`/`.props.ts` names; both old names keep working. `phaseTimings` is a new field on
the report and on `--save-baseline` entries; a baseline recorded before this release just reads as "no phase
timings recorded". Nothing forces a re-record, and `METRICS_REVISION` (`src/report/budget.ts`) is unchanged, so
no baseline invalidates.

Resolution:

- An unbuilt workspace sibling with no `<pkg>/src` (`@directus/utils`, its source at `shared/index.ts`) or with
  no runtime entry at all (`@react-types/shared`, `types` only) is aliased to the source its own `package.json`
  points at, tried in order (`source`, `exports` conditions, `module`/`main`, `types`, `<pkg>/src`), and the
  printed warning names the field it followed instead of asserting a `dist/` that was never declared; a sibling
  reached only through another sibling's alias is rescued in the same pass (directus, gutenberg: exit 2 -> a
  verdict; react-spectrum: no more false "unbuilt dist/" claim) (M107).
- A `#`-prefixed specifier resolves through the importer's own `package.json` `imports` field before any
  bundler-failure message is chosen, so a Node subpath-imports convention is measured as a local import instead
  of collapsed to a bare package name and matched against the Nuxt `#build` diagnosis (epic-stack's `#app/*`)
  (M108).
- The tsconfig reader follows a references-only root (create-vite's own template) to the referenced config that
  covers the file, compiles `.ts`/`.tsx`/`.js`/`.jsx` with the automatic JSX runtime whatever the config's `jsx`
  value is, skips a `paths` key whose non-wildcard prefix is empty (`"/*"`) instead of building an alias that
  captures `/@vite/client`, and forwards `customConditions` to the dev server: ark's accordion no longer throws
  `React is not defined`, coordinator's references-only root resolves its aliases, react-spectrum's `/*` entry
  no longer 404s the harness's own client and its `source`-conditioned subpaths resolve (M109).
- Two runs of one component that differ only in the shell directory produce the same stylesheet decision, the
  same warnings and the same verdict: a member's Tailwind 3 config resolves nearest-member-first instead of from
  `process.cwd()` (midday: exit 2 from the repository root -> a report), and every run names the member root and
  workspace root it resolved (M111).

Diagnoses and remedies:

- A diagnosis names the layer that actually failed instead of a generic Nuxt remedy: the `#build`/`#imports`/`#app`
  diagnosis fires only when the specifier starts with one of those and `nuxt` is declared in the measured
  package or at the workspace root, so a missing Node
  subpath (epic-stack) or a React 18 project's React Compiler mismatch (primer-react, now targeting the
  installed React major instead of defaulting to 19) get their own message; a Babel-macro import is a preflight
  hit instead of surfacing as "Unable to determine current node version" (documenso), and a virtual-namespace
  import (`~icons/`, `virtual:`) names the plugin package that declares it (hoppscotch) (M108).
- A remedy never names a file that already exists as real source: radix-themes' own `button.props.tsx` is
  disclosed by path ("exists, not a preset: no default-exported object literal") and every remedy points at
  `button.120fps.props.tsx` instead of asking for a file that is already there; a preset candidate
  with the wrong shape is disclosed by path ("exists, not a preset") instead of silently ignored (epic-stack); a
  preset already applied stops repeating the "add a preset" clause in the same run's output (logto); and
  `--init-fixture` on the path whose own warning recommends it now writes the fixture instead of doing nothing
  (radix-themes) (M112).
- An explicit `--matrix` the dispatcher overrides in favor of an auto-composed scene now prints one warning
  naming what took precedence, in both the dry run and the real run, instead of silently measuring one combo
  (cal.com) (M110).

Dry run parity:

- `--explain-props` decides auto-composition from the same filesystem inputs the real run's dispatcher uses, so
  it no longer predicts matrix mode for a component the real run auto-composes (supabase, cal.com); it prints
  the same project-transform warnings, the same unresolved `optimizeDeps.include` entries and the same
  multi-line `import { ... } from` specifiers the real run reads from disk, so logto's ConfirmModal and
  supabase's Popover no longer look clean and then fail a minute later, and epic-stack's `#app` import no
  longer produces a dep-optimization failure in the real run that the dry run said nothing about: it resolves
  through the project's own `imports` map, so neither mode reports it; a `.yaml`/`.yml`/`.toml`/`.md` import is a preflight hit naming its loader plugin
  when the project declares one (directus) (M110).

Disclosures:

- A Griffel-styled component reports `styling is generated at runtime by @griffel/react` instead of "no
  stylesheet found" (fluentui), and an unrecognized `makeStyles`/`styled` import gets its own "unrecognised
  engine" line instead of reading like a plain miss; a package stylesheet declared in `package.json` whose
  target does not exist is reported as declared-but-unbuilt, naming the field, the missing path and the
  package's own build command, instead of falling through to "none found" and a size-ranked fallback file
  (radix-themes) (M112, M114).
- A matrix never crosses a controlled prop with its `default`-prefixed twin (fluentui's Dialog `open` and
  `defaultOpen` no longer set together), a barrel re-export reports the declaring module's props instead of
  zero (gutenberg), a call-wrapped default export (`forwardRef(Button)`) reports the wrapped name instead of a
  sibling export (logto), the Vue plugin hint fires only for a `$`-prefixed proxy frame, and a read of undefined
  in an ordinary SFC render frame gets the provide/inject hint only when the same run recorded an `inject(`
  call in the measured component (ark, which recorded none, now prints no hint at all), and a captured console message
  substitutes `%s`/`%d`/`%o` from its arguments before it is recorded, so React's dev warnings read as text
  instead of a raw template (supabase) (M114).

Runs terminate and clean up:

- `SIGINT`/`SIGTERM`/`SIGHUP` leave no `.120fps-harness-*` directory behind on Windows, even with Chromium and
  the dev server still holding handles at the moment of the signal: the pre-close removal retries a busy handle
  for up to 1 s instead of failing once and swallowing the error (base-ui, intermittent on 1 of 2 attempts
  before this milestone); a directory that survives every retry is named on stderr instead of disappearing
  silently, and the next run's stale-directory sweep reports what it removed instead of nothing (M113).

Where the minutes go:

- A run reported one number, its own wall clock. Every completed run's report now carries `phaseTimings` (`preflight`, `build`, `calibration`, `mount`, `rerender`,
  `explore`, `scale`, `deltas`, `attribution`, `analysis`, `total`, summing exactly to `total`) in the terminal
  `Total:` breakdown, the JSON report and `--report-md`; `--explain-props` prints an estimated real-run
  duration built from the last `--save-baseline` entry's phase timings for that component when its environment
  fingerprint still matches, or says it is using documented defaults when none does (M115).

Faster:

- Explore replays a state-invariant stress pattern's path from the root once per edge instead of once per
  sample (today only `scroll-sweep`); `runPreflight`'s import-graph parse and `scanExternalDeps`'s walk are
  cached per (absolute path, mtime, size) within one process instead of re-run up to four times per component
  across a directory sweep. What changed is what is paid for once: the paired A/B runs that gated this change
  showed identical verdicts, warnings, interaction rows and preflight hits on both arms, and only the measured
  `phaseTimings.explore`/`.preflight` numbers moved. No other reported number changed.

Output:

- A static-prebuild warning a harness rebuild re-emits (a dropped stylesheet, a rolled-back composition) prints
  once with a `(×N)` suffix instead of appearing twice in the same run's warning list; the vite-config note
  names the plugins the harness actually dropped (`tanstackRouter, react, tailwindcss`) instead of the bare key
  `plugins`, and omits a plugin whose transform the run already applied; the noise line names only the signals
  that crossed their threshold and the one flag that helps, instead of four sentences naming no flag; the
  `.gitignore` tip fires only for a path actually inside the repository the run started from (was: any report
  path, by basename alone); `--report-md` now carries each component's deduped warnings in a fold, as the
  README already promised (M117).

Known limits, by decision: the harness never runs a workspace sibling's own build, or any project Vite plugin
(M107, M108); solution-style tsconfig `references` with build-output redirection are not followed (M109); a
package's own CSS is discovered only through its entry's side-effect imports; a stylesheet reached transitively
through the modules that entry imports is still unfound (vuetify's `main.sass`, three hops away) (M114); the harness
directory still lives inside the project root, and two concurrent runs still share no removal lock (M113);
levers B/C's win is paid once per process; a cross-process cache stays deferred, and Lever D (one driven session shared across
delta and scale-curve passes) stays deferred pending a separate cold-context risk decision (M116); noise-tagged
FAILs are not downgraded to WARN before a verdict prints, and there is no per-invocation flag to suppress the
vite-config plugin note (M117).

## 0.6.0 and older

See the [changelog of 0.8.0](https://github.com/justinschmitz97/120fps/blob/7358925/CHANGELOG.md).
