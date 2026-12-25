import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { SCRATCH, VUE_SCRATCH } from "./files.js";

const repository = path.dirname(import.meta.dirname);

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export default function setup() {
  // A run that was killed never got to remove its own.
  for (const parent of [SCRATCH, VUE_SCRATCH].map((directory) => path.dirname(directory)))
    for (const run of existsSync(parent) ? readdirSync(parent) : [])
      if (/^\d+$/.test(run) && !isRunning(Number(run)))
        rmSync(path.join(parent, run), { recursive: true, force: true });
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc"], { cwd: repository, stdio: "inherit" });
  return () => [SCRATCH, VUE_SCRATCH].forEach((directory) => rmSync(directory, { recursive: true, force: true }));
}
