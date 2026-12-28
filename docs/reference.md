# reference

## what to measure

```bash
npx 120fps src/Table.tsx#Row              # another export
npx 120fps src/components                 # folder, glob
npx 120fps src/Table.tsx --vs HEAD        # did my change help?
npx 120fps                                # changes since last commit
npx 120fps --vs origin/main               # what this branch changed
```

- times mount, update, clicks, typing, keys, drags, scrolls, hovers
- monorepo: run from root or package
- a component takes about 4 s, 9 of 10 under 15 s
- folders and globs leave out tests, stories and build output (`dist`, `build`,
  `coverage`)
- changes: also up to 5 users of changed code

## options

- `--vs <ref>`: slower from 2.5 ms (tiny: 1.5 ms) and 10 %, seen twice
- `--json`: full report
- `--init`: writes `Table.120fps.tsx` with editable props
- `--budget <list>`: ms limits, default `mount=50,update=8,interaction=100`;
  with `--vs` defaults only count for what is new
- own limit for one component: run it alone; none can be excluded by option
- `-v`, `-h`

## props and providers

- props: `Table.120fps.tsx` (exports props or a component), else
  `Table.stories.tsx`, else made up
- app providers and global styles are picked up; others go in a
  [setup file](setup.md)
- `.env` as for a production build: only public names (`VITE_`, `NEXT_PUBLIC_`,
  …) reach the component; secrets show as `***`

## MCP server

Keeps the browser loaded between two checks. With 120fps installed in the
project:

```
claude mcp add 120fps -- node node_modules/120fps/dist/bin.js mcp
```

## exit codes

- `0`: fine
- `1`: too slow, slower, hangs, leaks or throws
- `2`: could not measure, also a named file without a component
- `130`: Ctrl+C
- skipped changes are listed and leave the exit code

## limits

- times are scaled to a mid-range phone; runs differ by 5 to 15 %
- not counted: graphics card (canvas, WebGL), CSS animations, timers over
  500 ms; profile those in the browser
- one component: no page load, no network; stub `fetch` or a login in the setup
  file
- skipped: Node.js code and async server components (measure the client
  components they render), components that show nothing with made-up props
  (`--init` helps)
- run `prisma generate` and other generators first
- Yarn Plug'n'Play: install, then `yarn 120fps`
- offline: `CHROME_PATH` names the browser
- Svelte, Solid: `update` changes data; needless effects are not found
- Angular: no page inside `<router-outlet>`, no own webpack config

More: [findings](https://github.com/justinschmitz97/120fps/blob/refactor/lean/specs/findings.md#ids),
[numbers](https://github.com/justinschmitz97/120fps/blob/refactor/lean/specs/measuring.md#cost), [all limits](https://github.com/justinschmitz97/120fps/blob/refactor/lean/specs/README.md#limits),
[command line](https://github.com/justinschmitz97/120fps/blob/refactor/lean/specs/cli.md).
