# 120fps

120fps finds out why a frontend component is slow, and which line of your code
to change.

```bash
npx 120fps src/InvoiceTable.tsx
```

```
FAIL src/InvoiceTable.tsx

  mount                         105 ms  over budget (50 ms)
  update (same props)            72 ms  over budget (8 ms)

  1. formatDay is slow
     src/utils/format.ts:6  ~42 ms of mount (also slows update)
     → Create the Intl.DateTimeFormat at the top level of the module, one per
       locale and options, and reuse it.
```

Change the line, then ask whether it helped:

```bash
npx 120fps src/InvoiceTable.tsx --vs HEAD
```

```
PASS src/InvoiceTable.tsx

  mount                          24 ms  3.9× faster than before (95 ms)
  update (same props)           2.4 ms  25× faster than before (61 ms)
```

Free and open source. It runs on your machine, without an account. Feel the
difference on real samples: [120fps.justinschmitz.de](https://120fps.justinschmitz.de)

## What you get

- **Nothing to set up.** Props come from your stories or are made up from your
  types. The providers and global styles of your app are picked up.
- **A line to change.** Each finding has the file and line, what it costs in
  milliseconds, and what to do about it.
- **Phone times on a laptop.** It runs a production build in a real browser and
  converts the times to those of a mid-range phone.
- **Proof that the fix worked.** With `--vs` it measures the old and the new
  version in turns and only reports a difference that is larger than the noise.

## Commands

| | |
|---|---|
| Measure one component | `npx 120fps src/Table.tsx` |
| Measure a folder | `npx 120fps src/components` |
| Check whether a change helped | `npx 120fps src/Table.tsx --vs HEAD` |
| Compare all changes with the last commit | `npx 120fps` |
| Compare the branch with main | `npx 120fps --vs origin/main` |

## Let your agent run it

Two lines in `CLAUDE.md` or `AGENTS.md`. The agent fixes the line, measures
again, and stops when it is fast.

```
After changing a component, run `npx 120fps <file> --vs HEAD`.
Fix findings at the file:line they name, until it exits 0.
```

There is an [MCP server](docs/reference.md#mcp-server), too.

## Let the pull request run it

Add these steps to a job that runs on pull requests. A slower component fails
it, and the report names the line.

```yaml
- uses: actions/checkout@v7
  with:
    fetch-depth: 0
- uses: actions/setup-node@v7
  with:
    node-version: 24
- run: npm ci
- run: npx 120fps --vs origin/${{ github.base_ref }}
```

The whole file, also for pnpm, GitLab and containers: [CI setup](docs/setup.md#ci)

## Works with

React, Preact, Vue 3, Svelte 5, Solid, Lit and Angular 17 or newer, in projects
with Vite, Next.js, Nuxt, SvelteKit, Astro, webpack or the Angular CLI.

You need Node 22.12 or newer. It uses the Chrome, Edge or Chromium you have, or
downloads Chromium once.

## More

- [Options, exit codes and limits](docs/reference.md)
- [Providers, stubbed requests and CI](docs/setup.md)
- [What each finding means](specs/findings.md#ids)
- [Changelog](CHANGELOG.md)
