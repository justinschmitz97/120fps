import { fork, type ForkOptions } from "node:child_process";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("bin.js", import.meta.url));

export const startProcess = (name: string, options: ForkOptions = {}) =>
  fork(BIN, [name], { stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true, ...options } as ForkOptions);

/**
 * Stands between the server and the worker. Windows ends a process together with its parent, before it can remove its
 * files, unless it is detached; and a detached one opens a window for every program it starts.
 */
export function keepWorker(): void {
  const worker = startProcess("mcp-worker");
  worker.on("message", (answer: object) => process.connected && process.send?.(answer));
  worker.on("exit", () => process.exit());
  process.on("message", (job: object) => worker.send(job));
  process.on("disconnect", () => {
    if (worker.connected) worker.disconnect();
    setTimeout(() => worker.kill(), 10_000);
  });
}
