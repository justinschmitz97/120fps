import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** Where results stay for the next run. Taken before a run moves the temp folder. */
export const KEPT = path.join(tmpdir(), "120fps-kept");

export function remove(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // Something still holds a file in it; a later run removes it.
  }
}

/** About 40 MB: what 120fps and some ten projects load. Each run adds the project's config, which Vite gives another name every time. */
const MAX_COMPILED = 4000;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Any other code means that it runs, but belongs to someone else.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** The temp folders of a process. */
export const scratchOf = (pid = 0): string[] =>
  readdirSync(tmpdir())
    .filter((name) => name.startsWith(`120f${pid}-`))
    .map((name) => path.join(tmpdir(), name));

const newFolder = () => mkdtempSync(path.join(tmpdir(), `120f${process.pid}-`));

/** A module of ours for Node.js to load, and gives its path. */
export function temporaryModule(name: string, code: string): string {
  const file = path.join(newFolder(), name);
  writeFileSync(file, code);
  return file;
}

/** A temp folder for this run, which a later one removes if it was killed. Short, for the socket paths of macOS. */
export function useScratch(): string {
  const temp = tmpdir();
  for (const name of readdirSync(temp)) {
    const pid = Number(/^120f(\d+)-/.exec(name)?.[1]);
    if (pid && !isAlive(pid)) remove(path.join(temp, name));
  }
  const cache = path.join(temp, "120fps-compile-cache");
  for (const version of existsSync(cache) ? readdirSync(cache) : [])
    if (readdirSync(path.join(cache, version)).length > MAX_COMPILED) remove(path.join(cache, version));
  const own = newFolder();
  process.env.TMPDIR = process.env.TEMP = process.env.TMP = own;
  return own;
}
