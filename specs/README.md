# specs

Current behavior, one file per topic. Before changing file, read spec
covering it; delete removed behavior from spec.
A limit of `src/limits.ts` is followed by its name in parentheses: a test
compares both.

| spec                      | covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [cli](cli.md)             | `cli.ts`, `run.ts`, `options.ts`, `typos.ts`, `targets.ts`, `command.ts`, `scratch.ts`, `terminal.ts`, `report.ts`, `types.ts`, `bin.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [mcp](mcp.md)             | `mcp.ts`, `keeper.ts`, `worker.ts`, `stale.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| [build](build.md)         | `frameworks/`, `project.ts`, `find-project.ts`, `entry.ts`, `env.ts`, `files.ts`, `packages.ts`, `user-config.ts`, `next-config.ts`, `postcss.ts`, `sheets.ts`, `bundle.ts`, `build-error.ts`, `harness.ts`, `unwritten.ts`, `output.ts`, `chunk.ts`, `document.ts`, `app-shell.ts`, `global-styles.ts`, `guard.ts`, `stand-ins.ts`, `shims.ts`, `asset-plugins.ts`, `nuxt.ts`, `nuxt-stand-ins.ts`, `providers.ts`, `missing-provider.ts`, `provider-advice.ts`, `made-up-data.ts`, `extensions.ts`, `runtime/made-up-data.ts`, `runtime/inline-scripts.ts`, `runtime/unwritten.ts` |
| [props](props.md)         | `props.ts`, `component.ts`, `program.ts`, `named-values.ts`, `prop-code.ts`, `value-writer.ts`, `put-together.ts`, `sidecar.ts`, `vue-sfc.ts`, `runtime/scenes.ts`, `runtime/values.ts`                                                                                                                                                                                                                                                                                                                                                                                              |
| [measuring](measuring.md) | `measure.ts`, `load.ts`, `try-scenes.ts`, `failure.ts`, `describe-scene.ts`, `browser.ts`, `busy.ts`, `launch.ts`, `network.ts`, `progress.ts`, `hang.ts`, `memory.ts`, `versions.ts`, `samples.ts`, `interact.ts`, `interactions.ts`, `runtime/`                                                                                                                                                                                                                                                                                                                                               |
| [findings](findings.md)   | `limits.ts`, `verdict.ts`, `causes.ts`, `diagnose.ts`, `advice.ts`, `heavy-parts.ts`, `own-options.ts`, `renders.ts`, `profile.ts`, `locate.ts`, `syntax.ts`, `checks.ts`, `scaling.ts`, `leaks.ts`                                                                                                                                                                                                                                                                                                                                                                                  |
| [lit](lit.md)             | `frameworks/lit.ts`, `runtime/lit.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| [comparing](comparing.md) | `compare.ts`, `old-files.ts`, `renamed.ts`, `changes.ts`, `component-files.ts`, `import-graph.ts`, `git.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [solid](solid.md)         | `frameworks/solid.ts`, `runtime/solid.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [svelte](svelte.md)       | `frameworks/svelte.ts`, `svelte-props.ts`, `svelte-kit.ts`, `svelte-shell.ts`, `runtime/svelte.ts`, `runtime/svelte-context.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [angular](angular.md)     | `frameworks/angular.ts`, `angular-app.ts`, `angular-compiler.ts`, `angular-props.ts`, `runtime/angular.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

## limits

- needs: Node ≥ 22.12, installed dependencies, `package.json`
  - `--vs` | no target: git repository with commit
- supported: React ≥ 16, Preact, Vue 3, Lit ≥ 2, Solid 1 + 2, Svelte 5,
  Angular ≥ 17
  - refused: Vue 2, Svelte ≤ 4, `lit-element` without `lit`
  - Yarn Plug'n'Play: only as dev dependency, started by Yarn; tried with
    React, Vue, Vite and Tailwind 4, not with Next.js, Nuxt
  - skipped: Astro components
  - Vue: no finding for effects that set state
  - Preact: no findings about renders
  - Lit: no finding for missing keys, effects that set state, inside closed shadow
    roots
  - Solid, Svelte: update = changed data, since no component runs again; no
    findings about memos, derived values and effects that run for nothing
- browser only, skipped: async server components, server-only code, Node.js code
- no network, no login: stub `fetch` | session in setup file
- Umi: no own support; runtime config, like theme, not applied
- Docusaurus: no page context, whole pages fail
- made up: Gatsby queries, Clerk user, Inertia page
- one component: no page load, no network time
- not counted:
  - graphics card, CSS animations
  - timers > 500 ms (`STEPPED_TIMERS_MS`), timers set by timers
  - animation frames after those of step
- controls: 8 + revealed ones, ≤ 12; interactions stop after 60 s
- > 50,000 (`MAX_NODES`) DOM nodes: fail, nothing else measured
- > 1.5 GB (`PAGE_BYTES`) per page: `error`
- no answer within 15 s (`HANG_MS`) of processor time, 60 s (`HUNG.latestMs`) on
  a busy machine: hang
- no named target:
  - changed components: no new start after 4 min (`LATEST_START.changedMs`)
  - ≤ 5 (`MAX_USERS`) nearest users of changed code, no new start after
    60 s (`LATEST_START.usersMs`)
- exclude one component: no option; name folders | files to measure
- budgets: none per component
- times: modeled on mid-range phone, not measured on one
- between 2 runs, times ≥ 5 ms: usually 5 to 15 %, 1 in 10 over 20 %

## run time

- 1 component, no `--vs`: median ~4 s, 9 of 10 < 15 s
  - developer machine, 117 open-source projects
