import { existsSync } from "node:fs";
import path from "node:path";
import { contentOf } from "./files.js";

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
function commandIn(directory: string, isInstalled = false): string {
  const isHere = isInstalled || existsSync(path.join(directory, "node_modules/120fps"));
  const manager = managerIn(directory);
  const parent = path.dirname(directory);
  if (!manager && parent !== directory) return commandIn(parent, isHere);
  return `${(isHere && RUNNERS[manager ?? ""]) || "npx"} 120fps`;
}

export const COMMAND = commandIn(STARTED_IN);

export const relative = (file: string) => path.relative(STARTED_IN, file).replaceAll("\\", "/");

/** `Table.tsx#Row`. A file that exists may have a `#` in its own name or in a folder's. */
export function splitTarget(target: string): { name: string; exportName?: string } {
  const [, name = target, exportName] = (!existsSync(target) && /^(.+)#([\w$-]+)$/.exec(target)) || [];
  return { name, exportName };
}

export function shellArgument(file: string, exportName?: string): string {
  const target = exportName ? `${relative(file)}#${exportName}` : relative(file);
  // Between double quotes, shells would put in the value of `$id`.
  if (target.includes("$")) return `'${target}'`;
  return /[\s()[\]&]/.test(target) ? `"${target}"` : target;
}
