# specs

Current behavior, one file per topic. Before changing file, read spec
covering it; delete removed behavior from spec.

| spec | covers |
|---|---|
| [cli](cli.md) | `cli.ts`, `report.ts`, `types.ts` |
| [build](build.md) | `project.ts`, `bundle.ts`, `app-shell.ts`, `providers.ts`, `shims.ts`, `nuxt.ts`, `next-config.ts`, `postcss.ts`, `env.ts`, `guard.ts`, `chunk.ts` |
| [props](props.md) | `props.ts`, `sidecar.ts`, `vue-sfc.ts`, `runtime/scenes.ts`, `runtime/values.ts` |
| [measuring](measuring.md) | `measure.ts`, `load.ts`, `browser.ts`, `interact.ts`, `runtime/` |
| [findings](findings.md) | `diagnose.ts`, `renders.ts`, `profile.ts`, `locate.ts`, `checks.ts`, `syntax.ts` |
| [comparing](comparing.md) | `compare.ts`, `measure.ts`, `load.ts` |

## limits

- needs: Node ≥ 22.12, installed dependencies, `package.json`
  - `--vs` | no target: git repository with commit
- supported: React ≥ 16, Preact, Vue 3
  - refused: Vue 2, Yarn Plug'n'Play; Yarn: `nodeLinker: node-modules`
  - skipped: Svelte, Solid, Astro, Angular, Lit components
  - Vue: no finding for effects that set state
  - Preact: no findings about renders
- browser only, skipped: async server components, server-only code, Node.js code
- no network, no login: stub `fetch` | session in setup file
- Umi: no own support; runtime config, like theme, not applied
- Docusaurus: no page context, whole pages fail
- made up: Gatsby queries, Clerk user, Inertia page
- one component: no page load, no network time
- not counted:
  - graphics card, CSS animations
  - timers > 500 ms, timers set by timers
  - animation frames after those of step
- controls: 8 + revealed ones, ≤ 12; interactions stop after 60 s
- > 100,000 DOM nodes: fail, nothing else measured
- > 1.5 GB per page: `error`
- no answer within 15 s: hang
- no named target:
  - changed components: no new start after 4 min
  - ≤ 5 nearest users of changed code, no new start after 60 s
- exclude one component: no option; name folders | files to measure
- budgets: none per component
- times: modeled on mid-range phone, not measured on one
- between 2 runs, times ≥ 5 ms: usually 5 to 15 %, 1 in 10 over 20 %

## run time

- 1 component, no `--vs`: median ~4 s, 9 of 10 < 15 s
  - developer machine, 117 open-source projects
