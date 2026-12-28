import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import { unescape } from "node:querystring";
import { parseEnv } from "node:util";
import type { UserConfig } from "vite";
import { markupEndings } from "./component-files.js";
import { captured, sourceFiles } from "./files.js";
import type { Project } from "./types.js";

const PUBLIC = ["NEXT_PUBLIC_", "REACT_APP_", "PUBLIC_", "GATSBY_", "EXPO_PUBLIC_", "BUN_PUBLIC_"];

const ADDRESS: [RegExp, string] = [/(URL|URI|ENDPOINT)$/, "https://example.invalid"];
/** Forms that any app takes: an address that leads nowhere, some text, and t3's switch for server variables. */
const MADE_UP: [RegExp, string][] = [ADDRESS, [/_(KEY|SECRET|TOKEN|ID)$/, "made-up"], [/^SKIP_ENV_VALIDATION$/, "1"]];

function variablesIn(file: string): [name: string, value?: string][] {
  try {
    return Object.entries(parseEnv(readFileSync(file, "utf8")));
  } catch (error) {
    // The folder of a Python environment, or a file that nobody could take a value from.
    if (/^(EISDIR|EACCES|EPERM)$/.test((error as NodeJS.ErrnoException).code ?? "")) return [];
    throw error;
  }
}

/** As it is, on one line as the page shows it, and each line of a key. */
function formsOf(value: string): string[] {
  const lines = value.split(/\\n|\s*\n\s*/);
  return [value, lines.join(" ").replace(/\s+/g, " ").trim(), ...lines]
    .filter((text) => text.length >= 4)
    .flatMap((text) => [
      text,
      encodeURIComponent(text),
      JSON.stringify(text).slice(1, -1),
      Buffer.from(text).toString("base64").replace(/=+$/, ""),
    ]);
}

/** Variables whose value is a secret even if it is short or a plain word. */
const SECRET =
  /(^|_)(([A-Z]*(PW|PWD|PASSWORD|SECRET|TOKEN|KEY|SALT)|PASS\w*|PIN|CODE)(_|$)|(AUTH|COOKIE|CREDENTIALS?|DSN|LOGIN)$)/i;

/** Of these names, even a number or a short word is a secret. */
const PASSWORD = /(^|_)([A-Z]*(PW|PWD|PASSWORD|SECRET)|PASS\w*)(_|$)/i;

/** A plain word under one of these names is how the app is set up. */
const CHOICE =
  /(^|_)(NAME|ENV|MODE|LEVEL|DRIVER|PROVIDER|ADAPTER|CLIENT|CONNECTION|DIALECT|HOST|THEME|LOCALE|REGION|TYPE|FORMAT|STAGE)$/i;

/** What settings commonly hold: a number, a switch, a short word, a host. */
const SETTING =
  /^([\d.]+|true|false|TRUE|FALSE|[a-z]{1,7}|disabled|production|development|(localhost|([a-z\d-]+\.)+[a-z]{2,6})(:\d+)?)$/;

/** A digit, a letter and a sign: no setting looks like that, however short. */
const MIXED = /^(?=.*\d)(?=.*[a-z])(?=.*[^\w.:/-])/i;

/** Replacing a common word, a number or what the variable is called would garble the report. */
function isSecret(name: string, value: string): boolean {
  const isNamed = name.toLowerCase().includes(value.toLowerCase());
  if (PASSWORD.test(name)) return !isNamed && !/^(true|false|test|root|admin)$/i.test(value);
  // Who knows the address of a hook may call it, so its host is a secret, too.
  if (/HOOK$/i.test(name)) return !isNamed && value.length >= 6;
  if (SETTING.test(value)) return false;
  if (SECRET.test(name)) return !isNamed;
  return value.length >= (MIXED.test(value) ? 4 : 6) && !(CHOICE.test(name) && /^[a-z]{1,11}$/i.test(value));
}

/** Its forms, and those of the password in it if it is an address with one. */
function hiddenForms(name: string, value: string): string[] {
  const password = unescape(/^[a-z][\w+.-]*:\/\/[^/\s]*?:([^/\s]+)@/i.exec(value)?.[1] ?? "");
  const alone = password && isSecret("PASSWORD", password) ? formsOf(password) : [];
  return [...(isSecret(name, value) ? formsOf(value) : []), ...alone];
}

const envFolders = new Set<string>();

/** Every form in which a secret of a `.env` file above `file` may end up in a text, the longest first. */
export function secretsAbove(file: string): string[] {
  const directory = path.dirname(file);
  const forms = [directory, ...envFolders]
    .flatMap((folder) => globSync(".env{,.*}", { cwd: folder }).map((name) => path.join(folder, name)))
    .filter((name) => !/\.(example|sample|template)$/.test(name))
    .flatMap(variablesIn)
    .filter(([name]) => !["VITE_", ...PUBLIC].some((prefix) => name.startsWith(prefix)))
    .flatMap(([name, value = ""]) => hiddenForms(name, value));
  const isTop = existsSync(path.join(directory, ".git")) || directory === path.dirname(directory);
  const all = new Set(isTop ? forms : [...forms, ...secretsAbove(directory)]);
  return [...all].sort((a, b) => b.length - a.length);
}

/** A value for each variable the sources read, for when the component does not load without. */
export function madeUpEnv({ workspace }: Project): Record<string, string> {
  const names = sourceFiles(`**/*.{ts,tsx,js,jsx,mjs,${markupEndings()}}`, workspace).flatMap((file) => [
    ...captured(readFileSync(file, "utf8"), /[Ee]nv\.([A-Z][A-Z0-9_]+)/g),
  ]);
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = MADE_UP.find(([pattern]) => pattern.test(name))?.[1];
      return value ? [[name, value]] : [];
    }),
  );
}

function exampleEnv({ root, workspace }: Project) {
  const files = [workspace, root].flatMap((directory) =>
    globSync(".env{,.*}.{example,sample,template}", { cwd: directory })
      .sort()
      .map((name) => path.join(directory, name)),
  );
  return files.flatMap((file) =>
    variablesIn(file).flatMap(([name, value]) => {
      // "your-project-url" is meant for people, and clients throw at it.
      const isHint = ADDRESS[0].test(name) && !/^\/|:\/\//.test(value ?? "");
      return value ? [[name, isHint ? ADDRESS[1] : value] as const] : [];
    }),
  );
}

/** `process.env` and `import.meta.env` of the bundle. No real value without a public prefix gets in. */
export function environment(
  vite: typeof import("vite"),
  project: Project,
  { envDir, envPrefix }: UserConfig,
  madeUp: Record<string, string> = {},
) {
  const directory = path.resolve(project.appRoot, envDir || ".");
  envFolders.add(directory);
  // Astro and Rsbuild have their own prefix, and so has Bun.
  const prefixes = [envPrefix ?? (project.viteConfig ? "VITE_" : ["VITE_", "PUBLIC_", "BUN_PUBLIC_"])].flat();
  const load = (from: string, prefix: string | string[]) => vite.loadEnv("production", from, prefix);
  const set = { ...load(directory, ""), ...load(project.root, "") };
  const shared = load(project.root, PUBLIC);
  const client: Record<string, string> = { ...load(directory, prefixes), ...shared };
  const inDevelopment = vite.loadEnv("development", directory, [...prefixes, ...PUBLIC]);
  const examples = exampleEnv(project).filter(([name]) => !(name in set || name in inDevelopment));
  const only = Object.entries(inDevelopment).filter(([name]) => !(name in set));
  const taken = [...examples, ...only];
  const added = { ...madeUp, ...Object.fromEntries(taken) };
  const notes: string[] = [];
  if (only.length)
    notes.push(`Only .env.development sets ${only.map(([name]) => name).join(", ")}, so its values were taken.`);
  if (examples.length) notes.push("Took the variables no .env file sets from the .env example.");
  const invented = Object.keys(madeUp).filter((name) => !(name in client) && added[name] === madeUp[name]);
  if (invented.length)
    notes.push(
      `Loading failed at first, so values were made up for ${invented.slice(0, 3).join(", ")}${invented.length > 3 ? ` and ${invented.length - 3} more` : ""}.`,
    );
  const importMeta = Object.entries(added)
    .filter(([name]) => !(name in client) && prefixes.some((prefix) => name.startsWith(prefix)))
    .map(([name, value]) => [`import.meta.env.${name}`, JSON.stringify(value)]);
  // Create React App sets it to nothing, and components put it in front of every path.
  const processEnv: Record<string, string> = { ...added, PUBLIC_URL: "", ...shared };
  // Parcel puts in every variable that the code names.
  const named = Object.entries("parcel" in project.dependencies ? set : {}).filter(([name]) => /^\w+$/.test(name));
  const inlined = [...importMeta, ...named.map(([name, value]) => [`process.env.${name}`, JSON.stringify(value)])];
  // What a developer sees in the browser may come from the other value.
  const differing = Object.keys(inDevelopment).filter((name) => name in client && client[name] !== inDevelopment[name]);
  return { processEnv, inlined: Object.fromEntries(inlined), prefixes, notes, differing };
}
