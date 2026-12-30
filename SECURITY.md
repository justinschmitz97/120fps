# Security

Please do not open a public issue for a security problem.
[Report it privately](https://github.com/justinschmitz97/120fps/security/advisories/new) on GitHub, with the version, the command and the smallest project that shows it.

Fixes go into the newest version on npm. Older versions get none.

## What counts

120fps builds your project and runs its code on your machine, as your dev server does: configuration, plugins and components.
So measure only projects you trust. Code of a project that does harm when 120fps runs it is not a problem of 120fps itself.

These are problems of 120fps, for example:

- a report shows a value from an `.env` file that [should be masked](specs/cli.md#output)
- a component reaches the network while it is measured
- the [MCP server](specs/mcp.md) measures a file outside the folder it was started in
- a file name, a git ref or a request to the MCP server runs a command
