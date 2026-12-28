# mcp

- `120fps mcp`: MCP server on stdio, one JSON message per line; `./mcp` names a
  folder of that name
- for coding agents that measure the same project again and again: browser,
  Vite and TypeScript stay loaded

## protocol

- versions: 2026-07-28 (every request stands alone, `server/discover`), and
  2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05 (`initialize`)
  - which one: version named in `_meta` of request; none → older ones
  - unknown one: error -32022 with supported ones; in `initialize`: 2025-11-25
- tools only; no resources, prompts, progress, logging
- lines that are no message: ignored

## tool `check`

- `files`: like on the command line; a single path instead of a list counts too
  - none: components changed since `vs`, default `HEAD`
  - outside the folder the server was started in: refused
- `vs`: git ref; starting with `-`: refused
- `full`: long text in place of the one for agents
- budgets: defaults
- answer: text for agents (see cli), without its last line
- `isError`: wrong arguments, nothing but `error`
  - `fail`, `skip`: normal answers
- no start of a component after 30 s (`MCP_START_MS`); answer lists those
  left and `vs`, to call again; > 10 left: command line that measures all

## processes

- server: starts at once, loads nothing of project
- worker: measures; starts with first call, stays for the next ones
  - what the project prints: thrown away
  - one call after another
- keeper: detached process between both, so that worker can still remove files
  when client and server are killed
  - ends worker that does not end by itself within 10 s (`WORKER_END_MS`),
    or gives no sign for 120 s (`MAX_QUIET_SECONDS`) in a call; that call
    answers that the project's code blocks it
  - then removes temp folder and files that plugins created in project
- worker replaced before next measurement when something it goes on using has
  changed, appeared or is gone, by size and time (also after pnpm has linked the
  same package into another project):
  - what Node.js loaded for the project: configs, plugins, packages
  - what `next.config`, `vite.config` and tsconfig consist of; what a config
    reads or looks for while it loads
  - whatever else was read or looked for in the worker, since a plugin may keep
    it; except by code that reads anew for each build: 120fps, Vite, Vue's
    plugin, Sass, Tailwind (not its config), told by the file that calls
    `node:fs`
  - type declarations of packages
  - from component up to workspace: configs, lockfiles, `package.json`, `.env`,
    `.…rc` by name; names in `node_modules` and notes of package managers there
- worker replaced after a call, so that browser is there for the next one:
  - any `error`: Node.js keeps an import that failed
  - files removed that the project's code had created
  - > 2 GB (`WORKER_BYTES`)
  - run at a standstill (see measuring)
- Node.js < 22.15 tells nothing about what it loads: new worker after every call
- not seen, so may be old:
  - what native code or a process of its own reads and keeps for a plugin
  - what the package of a plugin has Sass or Vite read once, and then keeps
  - what a package keeps of a component by its name alone, which is old in the
    project's dev server, too
- worker ends: 5 min without a call, call cancelled, server gone; browser and
  temp files go with it
  - after a cancelled call the next one waits for that
  - what the browser still holds: removed by the next run
- Sass + Less: kept between calls (see build), except where PostCSS searched the
  project's files for classes
- files that plugins created in project: removed after every call
