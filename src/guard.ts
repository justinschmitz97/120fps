import fs, { existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { devNull } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const roots: string[] = [];
const created: string[] = [];
const isInside = (file: string, directory: string) => !/^\.\.|^\w:/.test(path.relative(directory, file));

/** Plugins write type declarations and routes. Files that are there stay as they are, new ones go away at the end. */
export function keepFiles(root: string): void {
  if (roots.push(root) > 1) return;
  const mayChange = (target: unknown): boolean => {
    if (typeof target !== "string" && !(target instanceof URL)) return true;
    const file = path.resolve(target instanceof URL ? fileURLToPath(target) : target);
    const isKept = roots.some((root) => isInside(file, root)) && !/[\\/]node_modules([\\/]|$)/.test(file);
    if (!isKept || file === process.env.GITHUB_STEP_SUMMARY || created.some((known) => isInside(file, known)))
      return true;
    if (existsSync(file)) return false;
    let top = file;
    while (!existsSync(path.dirname(top))) top = path.dirname(top);
    created.push(top);
    return true;
  };
  const guard = (owner: any, name: string, position: number, instead: (args: any[], original: any) => unknown) => {
    const original = owner[name];
    owner[name] = function guarded(...args: any[]) {
      return mayChange(args[position]) ? original.apply(this, args) : instead(args, original);
    };
  };
  const later = (args: any[]) => void queueMicrotask(() => args.at(-1)?.(null));
  for (const name of ["writeFile", "appendFile", "mkdir", "unlink", "rm", "rename", "copyFile", "cp"]) {
    const position = /^(rename|copyFile|cp)$/.test(name) ? 1 : 0;
    guard(fs, `${name}Sync`, position, () => {});
    guard(fs.promises, name, position, async () => {});
    guard(fs, name, position, later);
  }
  guard(fs, "createWriteStream", 0, ([, ...options], original) => original(devNull, ...options));
  syncBuiltinESMExports();
  process.on("exit", () => {
    for (const file of created) fs.rmSync(file, { recursive: true, force: true });
  });
}
