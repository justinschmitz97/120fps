import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import type { UserConfig } from "vite";
import type { Project } from "./project.js";

const PUBLIC = ["NEXT_PUBLIC_", "REACT_APP_", "PUBLIC_", "GATSBY_", "EXPO_PUBLIC_", "BUN_PUBLIC_"];

const ADDRESS: [RegExp, string] = [/(URL|URI|ENDPOINT)$/, "https://example.invalid"];
/** Forms that any app takes: an address that leads nowhere, some text, and t3's switch for server variables. */
const MADE_UP: [RegExp, string][] = [ADDRESS, [/_(KEY|SECRET|TOKEN|ID)$/, "made-up"], [/^SKIP_ENV_VALIDATION$/, "1"]];

/** Files of the project itself, by a glob pattern. */
export const sourceFiles = (pattern: string, directory: string): string[] =>
  globSync(pattern, {
    cwd: directory,
    exclude: (inner) => /^(node_modules|dist|build|\..+)$/.test(path.basename(inner)),
  }).map((file) => path.join(directory, file));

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
    Object.entries(parseEnv(readFileSync(file, "utf8"))).flatMap(([name, value]) => {
      // "your-project-url" is meant for people, and clients throw at it.
      const isHint = ADDRESS[0].test(name) && !/^\/|:\/\//.test(value!);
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
  // Astro and Rsbuild have their own prefix.
  const prefixes = [envPrefix ?? (project.viteConfig ? "VITE_" : ["VITE_", "PUBLIC_"])].flat();
  const load = (from: string, prefix: string | string[]) => vite.loadEnv("production", from, prefix);
  const set = { ...load(directory, ""), ...load(project.root, "") };
  const shared = load(project.root, PUBLIC);
  const client: Record<string, string> = { ...load(directory, prefixes), ...shared };
  const examples = exampleEnv(project).filter(([name]) => !(name in set));
  const added = { ...madeUp, ...Object.fromEntries(examples) };
  const notes: string[] = [];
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
  return { processEnv, importMeta: Object.fromEntries(importMeta), prefixes, notes };
}
