import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Browser } from "playwright-core";
import { withOwnLimit } from "./progress.js";
import { UserError } from "./types.js";
// `import … from` would first scan these megabytes for exports.
import playwright = require("playwright-core");

type LaunchOptions = Parameters<typeof playwright.chromium.launch>[0];

const CHROMIUM_PATHS = [
  ...["/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"],
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  path.join(process.env.LOCALAPPDATA ?? "", "Chromium/Application/chrome.exe"),
];

/** `note`: why another browser than the one in `CHROME_PATH` measures. */
export const launch = (args: string[]) => withOwnLimit(() => findAndStart(args));

async function findAndStart(args: string[]): Promise<{ browser: Browser; note?: string }> {
  const own = process.env.CHROME_PATH;
  let failure = "";
  const start = async (used: string, options: LaunchOptions) => {
    const browser = await playwright.chromium.launch({ args, ...options });
    return { browser, note: failure && `${failure}, so ${used} ${browser.version()} measured.` };
  };
  const attempts: [used: string, options: LaunchOptions][] = [
    ["", { executablePath: own }],
    ["Chrome", { channel: "chrome" }],
    ["Edge", { channel: "msedge" }],
    ...CHROMIUM_PATHS.filter(existsSync).map((executablePath): [string, object] => ["Chromium", { executablePath }]),
  ];
  for (const [used, options] of attempts)
    try {
      if (process.platform !== "win32") return await start(used, options);
      // On Windows only the sandbox ends a frozen page together with a browser that was killed.
      return await start(used, { ...options, chromiumSandbox: true }).catch(() => start(used, options));
    } catch (error) {
      // Only the user's own choice is worth a note: the others are guesses at what is installed.
      if (own) failure ||= `CHROME_PATH ${own} did not start (${causeOf(error as Error)})`;
    }
  const problem = await download();
  return start("the downloaded Chromium", {}).catch((error: Error) => {
    const reason = [failure, problem ?? causeOf(error)].filter(Boolean).join(". ");
    throw new UserError(`Could not start a browser: ${reason}`, { kind: "setup", fix: adviseBrowser(!!problem) });
  });
}

function adviseBrowser(isMissing: boolean): string {
  if (process.platform !== "linux" || isMissing)
    return "Set CHROME_PATH to a Chrome or Chromium you have, or HTTPS_PROXY to download one through your proxy.";
  // The exact version: another one would fetch another browser.
  const { version } = createRequire(import.meta.url)(PLAYWRIGHT);
  const isAlpine = existsSync("/etc/alpine-release");
  const install = isAlpine ? "apk add chromium" : `npx playwright-core@${version} install-deps chromium`;
  return `Add the system libraries the browser needs, as root: ${install}`;
}

const PLAYWRIGHT = createRequire(import.meta.url).resolve("playwright-core/package.json");
const causeOf = ({ message }: Error) =>
  /error while loading shared libraries: .*/.exec(message)?.[0] ??
  message.replace(/^browserType\.launch: \s*/, "").replace(/\n.*/s, "");

/** Returns what went wrong. The installer's own output is one line per percent and mirror. */
async function download(): Promise<string | undefined> {
  let state = "No Chromium, Chrome or Edge found. Downloading Chromium once";
  const show = () => writeSync(2, process.stderr.isTTY ? `\r\x1b[K${state}…` : `${state}…\n`);
  show();
  const cli = path.join(path.dirname(PLAYWRIGHT), "cli.js");
  const installer = spawn(process.execPath, [cli, "install", "--only-shell", "chromium"], { stdio: "pipe" });
  // The run may end before the download does.
  process.once("exit", () => installer.kill());
  installer.stdout.on("data", (text) => {
    const [, percent, size] = /.*\b(\d+)% of ([\d.]+ \w+)/s.exec(text) ?? [];
    if (percent) state = percent === "100" ? "Unpacking Chromium" : `Downloading Chromium: ${percent}% of ${size}`;
  });
  let errors = "";
  installer.stderr.on("data", (text) => (errors += text));
  const progress = setInterval(show, 4000);
  await once(installer, "close");
  clearInterval(progress);
  return /^Error: (.*)/m.exec(errors)?.[1];
}
