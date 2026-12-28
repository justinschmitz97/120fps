import { fork, type ForkOptions } from "node:child_process";
import { fileURLToPath } from "node:url";
import { removeCreated } from "./guard.js";
import { MAX_QUIET_SECONDS, WORKER_END_MS } from "./limits.js";
import { remove, scratchOf } from "./scratch.js";

const BIN = fileURLToPath(new URL("bin.js", import.meta.url));

export const startProcess = (name: string, options: ForkOptions = {}) =>
  fork(BIN, [name], { stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true, ...options } as ForkOptions);

/** Whoever started this process may have gone before it was ready to hear about it. */
export function whenAlone(leave: () => void): void {
  if (process.connected) process.on("disconnect", leave);
  else leave();
}

const BLOCKED = {
  text: `Stopped: the project's code blocked the measuring process for ${MAX_QUIET_SECONDS} s.\n→ A plugin or a config here never finishes: see whether your own build does.`,
  isError: true,
  isLast: true,
};

/**
 * Stands between the server and the worker. Windows ends a process together with its parent, before it can remove its
 * files, unless it is detached; and a detached one opens a window for every program it starts.
 */
export function keepWorker(): void {
  const worker = startProcess("mcp-worker");
  const answer = (message: object) => process.connected && process.send?.(message);
  // Its browser listens to the gentler signals, and none of its own code runs while it is blocked.
  const end = () => worker.kill("SIGKILL");
  let isBusy = false;
  let quietSeconds = 0;
  let isBlocked = false;
  worker.on("message", (message: object) => {
    quietSeconds = 0;
    if ("isAlive" in message) return;
    isBusy = false;
    answer(message);
  });
  worker.on("exit", () => {
    for (const folder of scratchOf(worker.pid)) {
      removeCreated(folder);
      remove(folder);
    }
    // Not before they are gone: another process measures next.
    if (isBlocked && process.connected) process.send?.(BLOCKED, () => process.exit());
    else process.exit();
  });
  process.on("message", (job: object) => {
    isBusy = true;
    quietSeconds = 0;
    worker.send(job);
  });
  setInterval(() => {
    if (!isBusy || ++quietSeconds < MAX_QUIET_SECONDS) return;
    isBlocked = true;
    end();
  }, 1000);
  whenAlone(() => {
    if (worker.connected) worker.disconnect();
    setTimeout(end, WORKER_END_MS);
  });
}
