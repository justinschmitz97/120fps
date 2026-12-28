import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { Browser, CDPSession, Page } from "playwright-core";
import { MAY_SHRINK } from "./limits.js";
import { UserError } from "./types.js";

export const GROWS =
  "Render fewer elements at once, or look for a list, buffer or cache that grows with every render or timer.";

/** Gives back what the last component took. Of what a small object holds on to outside the heap Node.js knows nothing, and a finished build is hundreds of megabytes. */
export function collectGarbage(): void {
  setFlagsFromString("--expose-gc");
  runInNewContext("gc")();
}

/** Calls `fail` and stops all scripts once the page takes more than it may. */
export async function watchMemory(
  page: Page,
  cdp: CDPSession,
  browser: Browser,
  maxBytes: number,
  fail: (reason: UserError) => void,
): Promise<void> {
  let isCollected = false;
  while (!page.isClosed()) {
    const heap = cdp
      .send("Runtime.getHeapUsage")
      .then((size) => size.usedSize + size.embedderHeapUsedSize + size.backingStorageSize);
    // While a script runs, the page itself does not answer.
    const answer = await Promise.race([heap, sleep(400)]);
    const bytes = answer ?? (await Promise.race([heap, largestProcess(browser)]));
    // Until somebody collects it, what earlier mounts left behind counts as well.
    const mayShrink = !isCollected && bytes < maxBytes * MAY_SHRINK;
    isCollected = bytes > maxBytes;
    if (isCollected && mayShrink) await Promise.race([cdp.send("HeapProfiler.collectGarbage"), sleep(1000)]);
    else if (isCollected) {
      fail(new UserError(`It takes more than ${maxBytes / 1e9} GB of memory.`, { kind: "render", fix: GROWS }));
      // A page in a loop would not close.
      return void (await cdp.send("Runtime.terminateExecution"));
    }
    await sleep(250);
  }
}

async function largestProcess(browser: Browser): Promise<number> {
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  // To name them all takes it three times as long, in which some components fill gigabytes.
  const [command, args] =
    process.platform === "win32"
      ? ["tasklist", ["/fi", "memusage gt 500000", "/fo", "csv", "/nh"]]
      : ["ps", ["-A", "-o", "pid=", "-o", "rss="]];
  // Without `ps`, as in a slim container, only the page's own answer counts.
  const { stdout } = await promisify(execFile)(command, args).catch(() => ({ stdout: "" }));
  return Math.max(...processInfo.map(({ id }) => bytesOf(id, stdout)));
}

/** From a row like `"chrome.exe","123","Console","1","456.789 K"` or `  123 456789`. */
export function bytesOf(id: number, rows: string): number {
  const [, size = "0"] = new RegExp(`(?:^ *|",")${id}\\b.*?([\\d.,\\p{Zs}]+)( K"\\s*)?$`, "mu").exec(rows) ?? [];
  return Number(size.replace(/\D/g, "")) * 1024;
}
