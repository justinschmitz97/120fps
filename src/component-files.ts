import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** Tests, stories and files for 120fps, which sit next to a component. */
export const isBeside = (file: string) => /\.(test|spec|stories|120fps)\.|120fps\.setup/.test(path.basename(file));

/** Looks no higher than the git top, so that neither its name nor the current folder changes the answer. */
function isAmongSources(folder: string): boolean {
  if (existsSync(path.join(folder, ".git")) || folder === path.dirname(folder)) return false;
  return /^(src|app|components)$/.test(path.basename(folder)) || isAmongSources(path.dirname(folder));
}

/** Whether a tool wrote the `build` folder around a file; among the sources such a folder holds components. */
export function isInOutput(file: string, root: string): boolean {
  const inRoot = path.relative(root, file);
  const output = /(?<=^|[\\/])(dist|build|coverage)[\\/]/.exec(inRoot);
  if (!output) return false;
  const parent = path.resolve(root, inRoot.slice(0, output.index));
  return existsSync(path.join(parent, "package.json")) || !isAmongSources(parent);
}

/** Whether to measure a file found below `root`; `.js` only when it contains JSX. */
export function isComponent(file: string, root: string): boolean {
  const inRoot = path.relative(root, file);
  if (/(^|[\\/])(__tests__|__mocks__|node_modules|\.next|\.nuxt)[\\/]/.test(inRoot) || isBeside(file)) return false;
  if (isInOutput(file, root)) return false;
  return /\.(tsx|jsx|vue)$/.test(file) || (file.endsWith(".js") && /<\/[\w.]*>|\/>/.test(readFileSync(file, "utf8")));
}
