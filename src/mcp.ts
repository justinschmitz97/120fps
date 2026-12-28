import type { ChildProcess } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { COMMAND } from "./command.js";
import { startProcess } from "./keeper.js";
import { VERSION } from "./report.js";
import type { Answer, Job } from "./worker.js";

/** Here every request stands alone; in the older versions a conversation begins with `initialize`. */
const LATEST = "2026-07-28";
const OLDER = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const META = "io.modelcontextprotocol/";
const SERVER = { name: "120fps", version: VERSION };
const CAPABILITIES = { tools: {} };
/** Between two edits an agent thinks for a minute or two; after that the memory is worth more than a fast start. */
const IDLE_MS = 5 * 60_000;

const INSTRUCTIONS =
  "Speed of UI components (React, Preact, Vue, Svelte, Solid, Lit, Angular). After changing what a component renders or computes, call check on its file.";
const CHECK = {
  name: "check",
  description:
    "Measures React, Preact, Vue, Svelte, Solid, Lit and Angular components in a real browser: mount, update, clicks. Returns PASS, or FAIL with the file:line that is slow and how to fix it. Fix, then call again until PASS.",
  inputSchema: {
    type: "object",
    properties: {
      files: {
        type: "array",
        items: { type: "string" },
        description: "Files, folders or file.tsx#Export. Default: components changed since vs",
      },
      vs: { type: "string", description: "Git ref: report only what got slower since, e.g. HEAD" },
      full: { type: "boolean", description: "Every metric, finding and note" },
    },
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

type Id = string | number;
type Params = Record<string, unknown> & { _meta?: Record<string, unknown> };
interface Message {
  id?: Id;
  method?: string;
  params?: Params | null;
}

class Refused extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: object,
  ) {
    super(message);
  }
}

const send = (message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const failed = (text: string): Answer => ({ text, isError: true });

/** The project loads there: its config may print, change the folder or end the process. */
let worker: ChildProcess | undefined;
let settle: (answer: Answer) => void = () => {};
let idle: NodeJS.Timeout | undefined;
/** Until then a cancelled one may remove files that its build has created. */
let ended: Promise<unknown> = Promise.resolve();

function start(): ChildProcess {
  const child = startProcess("mcp-keeper", { detached: true });
  const end = () => {
    if (child !== worker) return;
    worker = undefined;
    settle(failed(`120fps ended while measuring: a plugin failed, or memory ran out. To see why: ${COMMAND} <file>`));
  };
  child.on("message", (answer: Answer) => child === worker && settle(answer));
  child.on("exit", end).on("error", end);
  return child;
}

/** It ends by itself once nobody is connected, and takes the browser and its files along. */
function stop(): void {
  if (worker?.connected) worker.disconnect();
  worker = undefined;
}

async function measure(job: Job): Promise<Answer> {
  clearTimeout(idle);
  const answer = await new Promise<Answer>((resolve) => {
    settle = resolve;
    worker ??= start();
    worker.send(job);
  });
  if (answer.isLast) stop();
  if (answer.text === undefined) return measure(job);
  // Its browser is there by the time the agent has made an edit.
  worker ??= start();
  idle = setTimeout(stop, IDLE_MS).unref();
  return answer;
}

let running: Id | undefined;
let last: Promise<unknown> = Promise.resolve();
const cancelled = new Set<Id>();

/** One after another, since two at once would slow each other down. */
function inTurn(id: Id, job: Job): Promise<Answer> {
  const isFree = last.then(() => ended);
  const answer = isFree.then(() => {
    if (cancelled.has(id)) return failed("Cancelled.");
    running = id;
    return measure(job);
  });
  last = answer.finally(() => (running = undefined));
  return answer;
}

function cancel(id: Id): void {
  cancelled.add(id);
  if (id !== running) return;
  const child = worker;
  if (child) ended = new Promise((resolve) => child.on("exit", resolve));
  stop();
  settle(failed("Cancelled."));
}

function jobOf({ files = [], vs, full }: Params): Job | string {
  const names = [files].flat();
  if (!names.every((name) => typeof name === "string")) return "files has to be a list of paths.";
  const isOutside = (name: string) => /^\.\.([\\/]|$)|^\w:|^\\\\/.test(path.relative("", name));
  const outside = names.find(isOutside);
  if (outside) return `${outside} is outside of ${process.cwd()}, the only folder this server measures in.`;
  // To git it would be an option.
  if (vs !== undefined && !/^[^-]/.test(String(vs))) return "vs has to be a git ref, for example HEAD.";
  return { files: names, vs: vs as string | undefined, isFull: full === true };
}

async function call(id: Id, { name, arguments: given }: Params): Promise<object> {
  if (name !== CHECK.name) throw new Refused(-32602, `Tool ${String(name)} not found`);
  const job = jobOf((given ?? {}) as Params);
  const { text, isError } = typeof job === "string" ? failed(job) : await inTurn(id, job);
  return { content: [{ type: "text", text }], ...(isError && { isError }) };
}

async function resultOf(id: Id, method: string, params: Params, isLatest: boolean): Promise<object> {
  const caching = { ttlMs: 3_600_000, cacheScope: "private" };
  if (method === "tools/call") return call(id, params);
  if (method === "tools/list") return { tools: [CHECK], ...(isLatest && caching) };
  if (isLatest && method === "server/discover")
    return { supportedVersions: [LATEST], capabilities: CAPABILITIES, instructions: INSTRUCTIONS, ...caching };
  if (!isLatest && method === "ping") return {};
  if (!isLatest && method === "initialize") {
    const protocolVersion = OLDER.find((version) => version === params.protocolVersion) ?? OLDER[0];
    return { protocolVersion, capabilities: CAPABILITIES, serverInfo: SERVER, instructions: INSTRUCTIONS };
  }
  throw new Refused(-32601, "Method not found");
}

async function answer({ id, method, params: given }: Message): Promise<void> {
  const params = given ?? {};
  if (method === "notifications/cancelled") return cancel(params.requestId as Id);
  if (id === undefined || !method) return;
  const version = params._meta?.[`${META}protocolVersion`];
  try {
    if (version !== undefined && version !== LATEST)
      throw new Refused(-32022, `Unsupported protocol version: ${String(version)}`, {
        supported: [LATEST],
        requested: version,
      });
    const result = await resultOf(id, method, params, !!version);
    if (cancelled.delete(id)) return;
    send({
      id,
      result: version ? { ...result, resultType: "complete", _meta: { [`${META}serverInfo`]: SERVER } } : result,
    });
  } catch (error) {
    const { code = -32603, message, data } = error as Refused;
    send({ id, error: { code, message, data } });
  }
}

createInterface({ input: process.stdin })
  .on("line", (line) => {
    try {
      // The version of March 2025 may send several at once.
      for (const message of [JSON.parse(line)].flat()) if (message) void answer(message as Message);
    } catch {
      // Not a message, and without an id there is nobody to tell.
    }
  })
  // The worker notices that this process is gone.
  .on("close", () => process.exit());
