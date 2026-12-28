import { parseArgs } from "node:util";
import { COMMAND } from "./command.js";
import { DEFAULT_BUDGETS } from "./limits.js";
import { UserError, type Budgets } from "./types.js";
import { closest } from "./typos.js";

export const HELP = `120fps finds out why a UI component is slow: it mounts and uses it in a real
browser and points at the code.

  npx 120fps                        components changed since the last commit
  npx 120fps src/Table.tsx          one file; Table.tsx#Row: that export
  npx 120fps src "app/**/*.tsx"     folders and globs
  npx 120fps Table.tsx --vs HEAD    did my change help?
  npx 120fps --vs main --json       CI: fails on what got slower than on main
  npx 120fps Table.tsx --init       writes Table.120fps.tsx to edit its props
  npx 120fps mcp                    the same for coding agents, as MCP server
  npx 120fps src --budget mount=99  limits in ms, default mount=${DEFAULT_BUDGETS.mount},
                                    update=${DEFAULT_BUDGETS.update},interaction=${DEFAULT_BUDGETS.interaction}; with --vs
                                    the defaults only count for what is new
Options: --vs <ref>, --json, --init, --budget <list>, -v, --version, -h, --help

Props: Table.120fps.tsx, else Table.stories.tsx, else the component's types.
Providers: a file beside package.json,
  120fps.setup.tsx: export default ({ children }) => <App>{children}</App>
  120fps.setup.ts for Vue: export const install = (app) => app.use(plugin)
  120fps.setup.ts for Lit: export const contexts = new Map([[key, value]])
  120fps.setup.ts for Svelte: export const context = new Map([[key, value]])
  120fps.setup.ts for Angular: export const providers = [...]
Times are main-thread milliseconds on a mid-range phone: JavaScript with
effects, style, layout and paint, median of up to 12 warm rounds.
Exit code: 0 fine, 1 too slow/slower/hangs/leaks/throws, 2 could not measure
(throws or never ends while rendering, or a file you name has no component).
Changed files that are skipped are listed and leave the exit code.`;

const OPTIONS = {
  vs: { type: "string" },
  json: { type: "boolean" },
  init: { type: "boolean" },
  budget: { type: "string", multiple: true },
  version: { type: "boolean", short: "v" },
  help: { type: "boolean", short: "h" },
} as const;

const REFS_HINT = "For example: --vs HEAD or --vs main";

/** Whatever is wrong with the command itself is said here. */
export function parseCommand() {
  const { values, positionals } = parseOptions();
  if (values.help || values.version) return { ...values, positionals, budgets: {} };
  if (values.vs === "") throw new UserError("--vs needs a git ref, but got an empty one.", { fix: REFS_HINT });
  if (values.init && Object.keys(values).length > 1)
    throw new UserError("--init only writes a file with props. Leave out the other options.");
  return { ...values, positionals, budgets: parseBudgets(values.budget?.join(",")) };
}

function parseOptions() {
  try {
    return parseArgs({ allowPositionals: true, options: OPTIONS });
  } catch (error) {
    const { message, code } = error as Error & { code: string };
    if (!code?.startsWith("ERR_PARSE_ARGS")) throw error;
    const flag = code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ? /'(-[^']*)'/.exec(message)?.[1] : undefined;
    const flags = Object.keys(OPTIONS).map((name) => `--${name}`);
    const similar = flag && closest(flag, flags);
    const hint = message.includes("--vs") ? REFS_HINT : `All options: ${COMMAND} --help`;
    throw new UserError(`${message.split(/\.\s/)[0]}.`, { fix: similar ? `Did you mean ${similar}?` : hint });
  }
}

function parseBudgets(list?: string): Partial<Budgets> {
  const budgets: Partial<Budgets> = {};
  for (const entry of list?.split(",") ?? []) {
    const [name, value, extra] = entry.split("=") as [keyof Budgets, string, string?];
    if (extra !== undefined || !Object.hasOwn(DEFAULT_BUDGETS, name) || !(Number(value) > 0))
      throw new UserError(`--budget takes ${Object.keys(DEFAULT_BUDGETS).join("=<ms>,")}=<ms>, not "${entry}".`);
    budgets[name] = Number(value);
  }
  return budgets;
}
