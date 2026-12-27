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
- no start of a component after 30 s; answer lists those left, to call again;
  > 10 left: command line that measures all

## processes

- server: starts at once, loads nothing of project
- worker: measures; starts with first call, stays for the next ones
  - what the project prints: thrown away
  - one call after another
- keeper: detached process between both, so that worker can still remove files
  when client and server are killed; ends worker that does not end by itself
  within 10 s
- worker replaced before next measurement when, beside a `package.json` at or
  above a component, a config, lockfile, `package.json`, `.env` or `.…rc` file
  changed
- worker ends: 5 min without a call, call cancelled, > 2 GB after a call, run at a
  standstill (see measuring), server gone; browser and temp files go with it
  - what the browser still holds: removed by the next run
- Sass + Less: kept between calls (see build), except where PostCSS searched the
  project's files for classes
- files that plugins created in project: removed after every call
