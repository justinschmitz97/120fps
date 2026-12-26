import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import type { UserConfig } from "vite";
import type { Project } from "./project.js";

export const isFile = (name: string) => existsSync(name) && statSync(name).isFile();
export const contentOf = (file: string) => (isFile(file) ? readFileSync(file, "utf8") : undefined);

const PUBLIC = ["NEXT_PUBLIC_", "REACT_APP_", "PUBLIC_", "GATSBY_", "EXPO_PUBLIC_", "BUN_PUBLIC_"];

const ADDRESS: [RegExp, string] = [/(URL|URI|ENDPOINT)$/, "https://example.invalid"];
/** Forms that any app takes: an address that leads nowhere, some text, and t3's switch for server variables. */
const MADE_UP: [RegExp, string][] = [ADDRESS, [/_(KEY|SECRET|TOKEN|ID)$/, "made-up"], [/^SKIP_ENV_VALIDATION$/, "1"]];

// Measuring changes into the project, so hints keep the folder the command was started in.
const STARTED_IN = process.cwd();
const LOCKS = {
  pnpm: ["pnpm-lock.yaml"],
  yarn: ["yarn.lock"],
  bun: ["bun.lock", "bun.lockb"],
  npm: ["package-lock.json"],
};
const RUNNERS: Record<string, string> = { pnpm: "pnpm", yarn: "yarn", bun: "bunx" };

export function managerIn(directory: string): string | undefined {
  const manifest = contentOf(path.join(directory, "package.json")) ?? "";
  const hasLock = ([, locks]: [string, string[]]) => locks.some((lock) => existsSync(path.join(directory, lock)));
  return /"packageManager":\s*"(\w+)/.exec(manifest)?.[1] ?? Object.entries(LOCKS).find(hasLock)?.[0];
}

/** How to start 120fps here: `npx` cannot start on Windows what pnpm installed. */
export function commandIn(directory: string, isInstalled = false): string {
  const isHere = isInstalled || existsSync(path.join(directory, "node_modules/120fps"));
  const manager = managerIn(directory);
  const parent = path.dirname(directory);
  if (!manager && parent !== directory) return commandIn(parent, isHere);
  return `${(isHere && RUNNERS[manager ?? ""]) || "npx"} 120fps`;
}

export const COMMAND = commandIn(STARTED_IN);
export const relative = (file: string) => path.relative(STARTED_IN, file).replaceAll("\\", "/");

export function argument(file: string, exportName?: string): string {
  const target = exportName ? `${relative(file)}#${exportName}` : relative(file);
  return /[\s()[\]&]/.test(target) ? `"${target}"` : target;
}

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
const SECRET = /(^|_)(PASS\w*|PWD|PIN|CODE|SECRET|TOKEN|KEY|SALT)(_|$)/i;

/** Replacing a common word, a port number or what the variable is called would garble the report, and none is a secret. */
const isSecret = (name: string, value: string) =>
  SECRET.test(name)
    ? !/^(true|false|test|root|admin)$/i.test(value) && !name.toLowerCase().includes(value.toLowerCase())
    : value.length >= 6 && !/^([a-z]{1,11}|[\d.]+)$/i.test(value);

/** Folders outside of the project's own that Vite's `envDir` names. */
const envFolders = new Set<string>();

/** Every form in which a secret of a `.env` file above `file` may end up in a text, the longest first. */
export function secretsAbove(file: string): string[] {
  const directory = path.dirname(file);
  const forms = [directory, ...envFolders]
    .flatMap((folder) => globSync(".env{,.*}", { cwd: folder }).map((name) => path.join(folder, name)))
    .filter((name) => !/\.(example|sample|template)$/.test(name))
    .flatMap(variablesIn)
    .filter(([name]) => !["VITE_", ...PUBLIC].some((prefix) => name.startsWith(prefix)))
    .flatMap(([name, value = ""]) => (isSecret(name, value) ? formsOf(value) : []));
  const isTop = existsSync(path.join(directory, ".git")) || directory === path.dirname(directory);
  const all = new Set(isTop ? forms : [...forms, ...secretsAbove(directory)]);
  return [...all].sort((a, b) => b.length - a.length);
}

/** Files only: a folder can be called `pdf.js` too. */
export const filesIn = (directory: string, pattern: string, exclude = (_name: string) => false): string[] =>
  globSync(pattern, { cwd: directory, exclude })
    .map((name) => path.join(directory, name))
    .filter(isFile);

/** Files of the project itself, by a glob pattern. */
export const sourceFiles = (pattern: string, directory: string): string[] =>
  filesIn(directory, pattern, (inner) => /^(node_modules|dist|build|\..+)$/.test(path.basename(inner)));

/** A value for each variable the sources read, for when the component does not load without. */
export function madeUpEnv({ workspace }: Project): Record<string, string> {
  const names = sourceFiles("**/*.{ts,tsx,js,jsx,mjs,vue}", workspace).flatMap((file) => [
    ...readFileSync(file, "utf8").matchAll(/[Ee]nv\.([A-Z][A-Z0-9_]+)/g),
  ]);
  return Object.fromEntries(
    names.flatMap(([, name]) => {
      const value = MADE_UP.find(([pattern]) => pattern.test(name!))?.[1];
      return value ? [[name!, value]] : [];
    }),
  );
}

/** What a fresh checkout's `.env` would hold, as far as its examples say. */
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
  const inDevelopment = { ...vite.loadEnv("development", directory, [...prefixes, ...PUBLIC]) };
  const forDevelopment = Object.entries(inDevelopment).filter(([name]) => !(name in set));
  const examples = exampleEnv(project).filter(([name]) => !(name in set || name in inDevelopment));
  const added = { ...madeUp, ...Object.fromEntries([...examples, ...forDevelopment]) };
  const notes: string[] = [];
  if (forDevelopment.length)
    notes.push(
      `Only .env.development sets ${forDevelopment.map(([name]) => name).join(", ")}, so its values were taken.`,
    );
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
  // Parcel and dotenv-webpack put in every variable that the code names.
  const isWhole = ["parcel", "dotenv-webpack"].some((name) => name in project.dependencies);
  const named = Object.entries(isWhole ? set : {}).filter(([name]) => /^\w+$/.test(name));
  const inlined = [...importMeta, ...named.map(([name, value]) => [`process.env.${name}`, JSON.stringify(value)])];
  return { processEnv, inlined: Object.fromEntries(inlined), prefixes, notes };
}
