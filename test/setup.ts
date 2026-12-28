import { execFileSync } from "node:child_process";
import { existsSync, globSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { remove } from "../src/scratch.js";
import { OUTSIDE, SCRATCH } from "./files.js";

const repository = path.dirname(import.meta.dirname);

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Compiling anew what did not change takes as long as all the quick tests. */
function isBuilt(): boolean {
  const timeOf = (file: string) => statSync(path.join(repository, file), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const sources = globSync("src/**/*.ts", { cwd: repository });
  const built = sources.map((file) => file.replace(/^src(.*)ts$/, "dist$1js"));
  return Math.min(...built.map(timeOf)) >= Math.max(...["tsconfig.json", ...sources].map(timeOf));
}

export default function setup() {
  // A run that was killed never got to remove its own.
  for (const folder of [SCRATCH, OUTSIDE]) {
    const [parent, prefix] = [path.dirname(folder), path.basename(folder).replace(/\d+$/, "")];
    for (const name of existsSync(parent) ? readdirSync(parent) : []) {
      const pid = name.startsWith(prefix) && /^\d+$/.exec(name.slice(prefix.length))?.[0];
      if (pid && !isRunning(Number(pid))) rmSync(path.join(parent, name), { recursive: true, force: true });
    }
  }
  // And what a killed command line left in the temp folder stays until the next one, which a run of tests may not start.
  for (const name of readdirSync(tmpdir())) {
    const pid = /^120f(\d+)-/.exec(name)?.[1];
    if (pid && !isRunning(Number(pid))) remove(path.join(tmpdir(), name));
  }
  const run = (...command: string[]) => execFileSync(process.execPath, command, { cwd: repository, stdio: "inherit" });
  if (!isBuilt()) run("node_modules/typescript/bin/tsc");
  // Not a full build, since that empties the folder other runs are using.
  if (!existsSync(path.join(repository, "dist/vendor")))
    run("node_modules/vite/bin/vite.js", "build", "--config", "vendor.config.js");
  return () => [SCRATCH, OUTSIDE].forEach((folder) => rmSync(folder, { recursive: true, force: true }));
}
