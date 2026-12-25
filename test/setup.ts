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
  const run = (...command: string[]) => execFileSync(process.execPath, command, { cwd: repository, stdio: "inherit" });
  run("node_modules/typescript/bin/tsc");
  // Not a full build, since that empties the folder other runs are using.
  if (!existsSync(path.join(repository, "dist/vendor")))
    run("node_modules/vite/bin/vite.js", "build", "--config", "vendor.config.js");
  return () => [SCRATCH, VUE_SCRATCH].forEach((directory) => rmSync(directory, { recursive: true, force: true }));
}
