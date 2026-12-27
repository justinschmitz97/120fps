import { spawn } from "node:child_process";
import { existsSync, readdirSync, rmSync, utimesSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout } from "node:timers/promises";
import { describe, it, vi, type TestContext } from "vitest";
import { card, PLAIN, react, styled, VUE, vueCard } from "./apps.js";
import { CLI, commitAll, installed, preload, tempDir, write } from "./files.js";

const LATEST = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };
const CARD = "export default function Card() {\n  return <p>Card</p>;\n}\n";
const busyFor = (ms: string) =>
  `export default function Card() {\n  const until = performance.now() + Number(${ms});\n  while (performance.now() < until);\n  return <p>Card</p>;\n}\n`;

interface Reply {
  id: number;
  result?: Record<string, any>;
  error?: { code: number; data?: object };
}

/** Of a run that was killed. */
const LEFTOVER = "120f999999999-dead/file";

const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** `npx 120fps mcp` as a client starts it. */
function serve(cwd: string, { onTestFinished }: Pick<TestContext, "onTestFinished">, more: NodeJS.ProcessEnv = {}) {
  const temp = tempDir({ [LEFTOVER]: "" });
  const env = { ...process.env, TMPDIR: temp, TEMP: temp, ...more };
  const server = spawn(process.execPath, [CLI, "mcp"], { cwd, env });
  onTestFinished(() => {
    server.kill();
    // Windows removes no folder that a process still runs in.
    return vi.waitFor(() => rmSync(cwd, { recursive: true, force: true }), 5000);
  });
  const waiting = new Map<number, (reply: Reply) => void>();
  createInterface({ input: server.stdout }).on("line", (line) => {
    const reply = JSON.parse(line) as Reply;
    waiting.get(reply.id)?.(reply);
  });
  let id = 0;
  const send = (message: object) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const ask = (method: string, params: object = {}) =>
    new Promise<Reply>((resolve) => {
      waiting.set(++id, resolve);
      send({ id, method, params });
    });
  const check = async (given: object) => {
    const { result } = await ask("tools/call", { name: "check", arguments: given });
    return { text: result?.content[0].text as string, isError: result?.isError as boolean | undefined };
  };
  const cancelLast = () => send({ method: "notifications/cancelled", params: { requestId: id } });
  /** Those that measure, by their temp folders. A folder may stay a while longer, held by a browser that is still closing. */
  const workers = () =>
    readdirSync(temp)
      .map((name) => Number(/^120f(\d+)-/.exec(name)?.[1]))
      .filter((pid) => pid && isAlive(pid));
  return { server, temp, send, ask, check, cancelLast, workers };
}

describe.concurrent("the MCP server", () => {
  it("speaks the current version and those before it", async ({ expect, ...test }) => {
    const { ask, send } = serve(tempDir(react()), test);
    const old = await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
    send({ method: "notifications/initialized" });
    expect(old.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "120fps" } });
    expect((await ask("initialize", { protocolVersion: "1999-01-01" })).result?.protocolVersion).toBe("2025-11-25");
    expect((await ask("ping")).result).toEqual({});
    const { tools } = (await ask("tools/list")).result!;
    expect(tools.map(({ name }: { name: string }) => name)).toEqual(["check"]);

    const found = await ask("server/discover", { _meta: LATEST });
    expect(found.result).toMatchObject({ supportedVersions: ["2026-07-28"], resultType: "complete" });
    const listed = await ask("tools/list", { _meta: LATEST });
    expect(listed.result).toMatchObject({ tools, resultType: "complete", ttlMs: expect.any(Number) });
    const unknown = { "io.modelcontextprotocol/protocolVersion": "2099-01-01" };
    expect((await ask("tools/list", { _meta: unknown })).error).toMatchObject({
      code: -32022,
      data: { supported: ["2026-07-28"] },
    });
    // How a client finds out that a server only knows the older versions.
    expect((await ask("server/discover")).error?.code).toBe(-32601);
    expect((await ask("tools/call", { name: "other" })).error?.code).toBe(-32602);
  });

  it("refuses what is not in the project or no git ref", async ({ expect, ...test }) => {
    const { check, workers } = serve(tempDir({ ...react(), "Card.jsx": CARD }), test);
    const answers = [{ files: ["../Card.jsx"] }, { files: [3] }, { files: "Card.jsx", vs: "--output=x" }].map(check);
    expect(await Promise.all(answers)).toEqual([
      { text: expect.stringMatching(/^\.\.\/Card\.jsx is outside of /), isError: true },
      { text: "files has to be a list of paths.", isError: true },
      { text: "vs has to be a git ref, for example HEAD.", isError: true },
    ]);
    expect(workers()).toEqual([]);
  });

  it("sees every edit from an open process, leaves no files behind and ends with its client", async ({
    expect,
    ...test
  }) => {
    const plugin = `{ name: "routes", buildStart() {
      if (existsSync("src/routes.gen.ts")) return;
      writeFileSync("src/routes.gen.ts", "");
      execFileSync(process.execPath, ["-e", 'fs.writeFileSync("src/types.gen.ts", "")']);
    } }`;
    const root = commitAll(
      tempDir({
        ...react(),
        "vite.config.mjs": `import { execFileSync } from "node:child_process";\nimport { existsSync, writeFileSync } from "node:fs";\nexport default { plugins: [${plugin}] };`,
        "src/Card.jsx": CARD,
      }),
    );
    const { server, temp, check, ask, cancelLast, workers } = serve(root, test);
    const job = { files: ["src/Card.jsx"], vs: "HEAD" };
    expect((await check({})).text).toMatch(/^No component changed since the last commit\./);
    const [worker] = workers();
    expect(existsSync(path.join(temp, LEFTOVER))).toBe(false);

    write(root, { "src/Card.jsx": busyFor("90") });
    const slow = await check(job);
    expect(slow.text).toMatch(/^FAIL src\/Card\.jsx {2}.*slower than before/);
    expect(slow.text).toMatch(/^ {2}line [1-3] {2}~/m);
    expect(slow.isError).toBeUndefined();
    expect(readdirSync(path.join(root, "src"))).toEqual(["Card.jsx"]);

    // From now on they are the user's own.
    write(root, { "src/Card.jsx": CARD, "src/routes.gen.ts": "", "src/types.gen.ts": "" });
    expect((await check(job)).text).toMatch(/^PASS src\/Card\.jsx {2}/);
    expect(readdirSync(path.join(root, "src"))).toEqual(["Card.jsx", "routes.gen.ts", "types.gen.ts"]);
    expect(workers()).toEqual([worker]);

    void ask("tools/call", { name: "check", arguments: job });
    await setTimeout(500);
    cancelLast();
    expect((await check({ files: ["src/None.jsx"] })).text).toMatch(/^src\/None\.jsx does not exist/);
    await expect.poll(workers, { timeout: 10_000 }).not.toContain(worker);

    const files = () => readdirSync(path.join(root, "src"));
    for (const name of ["routes", "types"]) rmSync(path.join(root, `src/${name}.gen.ts`));
    void ask("tools/call", { name: "check", arguments: job });
    await expect.poll(files, { timeout: 30_000 }).toContain("types.gen.ts");
    server.kill("SIGKILL");
    await expect.poll(workers, { timeout: 10_000 }).toEqual([]);
    expect(files()).toEqual(["Card.jsx"]);
  });

  it("keeps no config and no stylesheet from before an edit", async ({ expect, ...test }) => {
    const config = (ms: number) => ({ "next.config.mjs": `export default { env: { WORK: "${ms}" } };` });
    const packages = ["tailwindcss", "@tailwindcss/postcss", "@tailwindcss/node", "@tailwindcss/oxide"].map((name) => [
      `node_modules/${name}/package.json`,
      `{ "version": "4.0.0", "exports": "./index.mjs" }`,
    ]);
    const root = tempDir({
      ...react(),
      ...config(0),
      ...Object.fromEntries(packages),
      "node_modules/@tailwindcss/oxide/index.mjs": "export class Scanner { scan() { return []; } }",
      "node_modules/@tailwindcss/node/index.mjs": `import { readFileSync } from "node:fs";
const build = () => (readFileSync("Card.jsx", "utf8").includes("gap-4") ? ".gap-4 { --gap: 4 }" : "");
export const compile = async () => ({ root: "none", sources: [], build });`,
      "main.css": `@import "tailwindcss";`,
      "Card.jsx": `import "./main.css";\n${busyFor("process.env.WORK")}`,
    });
    const { check } = serve(root, test);
    expect((await check({ files: ["Card.jsx"] })).text).toMatch(/^PASS /);
    write(root, config(90));
    expect((await check({ files: ["Card.jsx"] })).text).toMatch(/^FAIL Card\.jsx {2}.*over budget/);
    write(root, {
      "Card.jsx": `import "./main.css";
const look = (element) => {
  if (element && !getComputedStyle(element).getPropertyValue("--gap")) throw new Error("no gap");
};
export default () => <p className="gap-4" ref={look}>Card</p>;
`,
    });
    expect((await check({ files: ["Card.jsx"] })).text).toMatch(/^PASS Card\.jsx {2}/);
  });

  it("compiles a Sass file again only when a file it uses was edited, or one to search for classes is new", async ({
    expect,
    ...test
  }) => {
    const cardThatExpects = (...expected: string[]) => {
      const seen = ["--vars", "--times", "--searched"].map((name) => styled(name));
      return card(`[${seen}]`, expected, `import "./theme.scss";`);
    };
    const setup = (files: Record<string, string>) => {
      const root = tempDir({
        ...react(),
        ...installed(
          "sass",
          `import { readFileSync } from "node:fs"; import { pathToFileURL } from "node:url"; let times = 0;
const compileStringAsync = async () => ({ css: ".card { --vars: " + readFileSync("_vars.scss") + "; --times: " + ++times + " }", loadedUrls: [pathToFileURL("_vars.scss")] });
export const initAsyncCompiler = async () => ({ compileStringAsync, dispose() {} });`,
        ),
        "theme.scss": `@use "./vars";\n`,
        "_vars.scss": "a",
        ...files,
      });
      const { check, workers } = serve(root, test);
      const expectToPass = async (file: string, code: string) => {
        write(root, { [file]: code });
        expect((await check({ files: [file] })).text).toMatch(/^PASS /);
      };
      return { root, expectToPass, workers };
    };
    const plain = setup({});
    await plain.expectToPass("Card.jsx", cardThatExpects("a", "1", ""));
    const [worker] = plain.workers();
    await plain.expectToPass("Card.jsx", `${cardThatExpects("a", "1", "")}// edited`);
    write(plain.root, { "_vars.scss": "b" });
    await plain.expectToPass("Card.jsx", cardThatExpects("b", "2", ""));
    // As if it were edited while it is compiled.
    const later = Date.now() / 1000 + 60;
    utimesSync(path.join(plain.root, "_vars.scss"), later, later);
    for (const times of ["3", "4"]) await plain.expectToPass("Card.jsx", cardThatExpects("b", times, ""));
    expect(plain.workers()).toEqual([worker]);

    const searching = `import { globSync } from "node:fs";
const Once = (root, { result }) => {
  root.first.append({ prop: "--searched", value: globSync("*.jsx").join("") });
  result.messages.push({ type: "dir-dependency", plugin: "search", dir: process.cwd(), glob: "*.jsx" });
};
export default { plugins: [{ postcssPlugin: "search", Once }] };`;
    const searched = setup({ "postcss.config.mjs": searching });
    await searched.expectToPass("Card.jsx", cardThatExpects("a", "1", "Card.jsx"));
    await searched.expectToPass("New.jsx", cardThatExpects("a", "2", "Card.jsxNew.jsx"));
  });

  it("measures on after a call that came to a standstill", async ({ expect, ...test }) => {
    const root = tempDir({
      ...react(),
      "vite.config.js": `export default { plugins: [{ name: "stuck", transform: (_code, id) =>
  /Stuck/.test(id) ? new Promise((done) => (globalThis.kept = done)) : null }] };`,
      "Stuck.jsx": PLAIN,
      "Later.jsx": PLAIN,
    });
    const inAHurry =
      "const every = setInterval; globalThis.setInterval = (run, ms, ...rest) => every(run, ms / 10, ...rest);";
    const { check } = serve(root, test, preload(inAHurry));
    const stuck = await check({ files: ["Stuck.jsx"] });
    expect(stuck).toMatchObject({ text: expect.stringContaining("nothing happened for 120 s"), isError: true });
    expect((await check({ files: ["Later.jsx"] })).text).toMatch(/^PASS Later\.jsx {2}/);
  });

  it("builds an edited Vue child with its new styles and types", async ({ expect, ...test }) => {
    const child = (color: string) => `<script setup lang="ts">
import type { Props } from "./types";
defineProps<Props>();
</script>
<template><b>{{ typeof label }}</b></template>
<style scoped>b { color: ${color} }</style>
`;
    const seen = `[${styled("color", "b")}, document.querySelector("b").textContent]`;
    const cardThatExpects = (...expected: string[]) =>
      vueCard(seen, expected)
        .replace("<script setup>", '<script setup>\nimport Child from "./Child.vue";')
        .replace("compiled by the root", '<Child label="Save" />');
    const root = commitAll(
      tempDir({
        ...VUE,
        "types.ts": "export interface Props { size?: number }\n",
        "Child.vue": child("rgb(1, 2, 3)"),
        "Card.vue": cardThatExpects("rgb(1, 2, 3)", "undefined"),
      }),
    );
    const { check, workers } = serve(root, test);
    const job = { files: ["Card.vue"], vs: "HEAD" };
    expect((await check(job)).text).toMatch(/^PASS Card\.vue {2}/);
    const [worker] = workers();
    write(root, {
      "types.ts": "export interface Props { label?: string }\n",
      "Child.vue": child("rgb(4, 5, 6)"),
      "Card.vue": cardThatExpects("rgb(4, 5, 6)", "string"),
    });
    expect((await check(job)).text).toMatch(/^PASS Card\.vue {2}/);
    expect(workers()).toEqual([worker]);
  });
});
