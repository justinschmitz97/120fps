import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, utimesSync } from "node:fs";
import * as module from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout } from "node:timers/promises";
import { describe, it, vi, type TestContext } from "vitest";
import { card, PLAIN, react, styled, VUE, vueCard } from "./apps.js";
import { CLI, commitAll, installed, preload, TAILWINDS, tempDir, write } from "./files.js";

const LATEST = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };
const CARD = "export default function Card() {\n  return <p>Card</p>;\n}\n";
const busyFor = (ms: string) =>
  `export default function Card() {\n  const until = performance.now() + Number(${ms});\n  while (performance.now() < until);\n  return <p>Card</p>;\n}\n`;

const nextWith = (work: number) => `export default { env: { WORK: "${work}" } };`;
const postcssWith = (value: string) =>
  `export default { plugins: [{ postcssPlugin: "from", Once(root) { root.first.append({ prop: "--from", value: "${value}" }); } }] };`;
const typed = (prop: string) => ({
  ...installed("typed", "", { version: "1.0.0", types: "index.d.ts" }),
  "node_modules/typed/index.d.ts": `export interface Props { ${prop} }`,
});
const cardWith = (prop: string, from = "typed") => `import type { Props } from "${from}";
export default function Card(props: Props) {
  if (!("${prop}" in props)) throw new Error("${prop}");
  return <p>Card</p>;
}
`;
/** Puts a number into the component that says how long it takes. */
const vitePlugin = (work: string) => `{ name: "own", async transform(code, id) {
  if (id.endsWith("Card.jsx")) return code.replace("WORK", ${work});
} }`;
/** Loads its config while it builds, by a loader that Node.js knows nothing of, as version 3 does. */
const TAILWIND_3 = {
  "node_modules/tailwindcss/package.json": `{ "version": "3.4.0", "main": "lib/index.js" }`,
  "node_modules/tailwindcss/lib/index.js": `const load = require("jiti");
let config;
module.exports = ({ file }) => ({ postcssPlugin: "tailwindcss", Once(root) {
  config ??= load(file);
  root.first.append({ prop: "--from", value: config.from });
} });`,
  "node_modules/jiti/package.json": "{}",
  "node_modules/jiti/index.js": `const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const load = (file) => {
  const exports = {};
  new Function("exports", "require", readFileSync(file, "utf8"))(exports, (name) => load(resolve(file, "..", name)));
  return exports;
};
module.exports = load;`,
};
/** Takes one file over, if any. */
const SASS = installed(
  "sass",
  `import { readFileSync } from "node:fs";
const compileStringAsync = async (css, { importers: [{ canonicalize }], url }) => {
  const [, name] = /@use "(.+)"/.exec(css) ?? [];
  if (!name) return { css, loadedUrls: [] };
  const found = await canonicalize(name, { fromImport: false, containingUrl: url });
  return { css: readFileSync(found, "utf8"), loadedUrls: [found] };
};
export const initAsyncCompiler = async () => ({ compileStringAsync, dispose() {} });`,
);
const from = (value: string) => `.card { --from: ${value} }`;
const sassCard = (value: string) => ({ "app/Card.jsx": card(styled("--from"), value, `import "./card.scss";`) });
const addsToSass = (value: string) => `export const additionalData = (sheet) => sheet + "${from(value)}";`;
const pathsTo = (folder: string) => `{ "compilerOptions": { "paths": { "@styles/*": ["../${folder}/*"] } } }`;
const hurry = (times: number) =>
  preload(
    `const every = setInterval; globalThis.setInterval = (run, ms, ...rest) => every(run, ms / ${times}, ...rest);`,
  );

interface Reply {
  id: number;
  result?: Record<string, any>;
  error?: { code: number; data?: object };
}

/** Of a run that was killed. */
const LEFTOVER = "120f999999999-dead/file";

/** Node.js before 22.15 does not tell what it loads, so there each call gets a worker of its own. */
const STAYS = "registerHooks" in module;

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
    // Windows removes no folder that a process still runs in, and no file that a browser still writes to.
    const remove = () => [cwd, temp].forEach((folder) => rmSync(folder, { recursive: true, force: true }));
    // The worker and its browser end by themselves, which on a loaded machine takes long.
    return vi.waitFor(remove, 100_000);
  });
  const waiting = new Map<number, (reply: Reply) => void>();
  createInterface({ input: server.stdout }).on("line", (line) => {
    const reply = JSON.parse(line) as Reply;
    waiting.get(reply.id)?.(reply);
  });
  let id = 0;
  const send = (message: object) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const ask = (method: string, params: object | null = {}) =>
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
    const { server, ask, send } = serve(tempDir(react()), test);
    const old = await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
    send({ method: "notifications/initialized" });
    expect(old.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "120fps" } });
    expect((await ask("initialize", { protocolVersion: "1999-01-01" })).result?.protocolVersion).toBe("2025-11-25");
    for (const line of ["null", "garbage", "[]"]) server.stdin.write(`${line}\n`);
    send({ method: "notifications/cancelled", params: null });
    expect((await ask("ping", null)).result).toEqual({});
    const { tools } = (await ask("tools/list")).result!;
    expect(tools.map(({ name }: { name: string }) => name)).toEqual(["check"]);
    const [many] = await Promise.all([
      ask("ping"),
      server.stdin.write('[{ "jsonrpc": "2.0", "id": 2, "method": "ping" }]\n'),
    ]);
    expect(many.result).toEqual({});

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
    // One that removed files is replaced: whatever created them may take them for done.
    await expect.poll(workers, { timeout: 10_000 }).not.toContain(worker);
    const [next] = workers();
    expect((await check(job)).text).toMatch(/^PASS src\/Card\.jsx {2}/);
    if (STAYS) expect(workers()).toEqual([next]);

    void ask("tools/call", { name: "check", arguments: job });
    await setTimeout(500);
    cancelLast();
    expect((await check({ files: ["src/None.jsx"] })).text).toMatch(/^src\/None\.jsx does not exist/);
    await expect.poll(workers, { timeout: 10_000 }).not.toContain(next);

    const files = () => readdirSync(path.join(root, "src"));
    for (const name of ["routes", "types"]) rmSync(path.join(root, `src/${name}.gen.ts`));
    void ask("tools/call", { name: "check", arguments: job });
    await expect.poll(files, { timeout: 30_000 }).toContain("types.gen.ts");
    server.kill("SIGKILL");
    await expect.poll(workers, { timeout: 10_000 }).toEqual([]);
    expect(files()).toEqual(["Card.jsx"]);
  });

  it("leaves no process behind when its client goes while a worker starts", async ({ expect, ...test }) => {
    const root = tempDir({ ...react(), "Card.jsx": "export default () => { throw new Error(); };" });
    const { server, check, workers } = serve(root, test);
    // After an error the next worker is on its way.
    expect((await check({ files: ["Card.jsx"] })).isError).toBe(true);
    server.kill("SIGKILL");
    // By then one that did not notice has long been there.
    await setTimeout(4000);
    await expect.poll(workers, { timeout: 15_000 }).toEqual([]);
  });

  it.for<[string, Record<string, string>, Record<string, string>, after?: RegExp]>([
    [
      "in an app without a package.json of its own",
      { "app/next.config.mjs": nextWith(0), "app/Card.jsx": busyFor("process.env.WORK") },
      { "app/next.config.mjs": nextWith(90) },
      /^FAIL .* over budget/,
    ],
    [
      "that the config imports",
      {
        "app/next.config.mjs": `import { work } from "./env.mjs";\nexport default { env: { WORK: work } };`,
        "app/env.mjs": `export const work = "0";`,
        "app/Card.jsx": busyFor("process.env.WORK"),
      },
      { "app/env.mjs": `export const work = "90";` },
      /^FAIL .* over budget/,
    ],
    [
      "that the config reads",
      {
        "app/next.config.mjs": `import { readFileSync } from "node:fs";
export default () => ({ env: { WORK: readFileSync("work.txt", "utf8") } });`,
        "app/work.txt": "0",
        "app/Card.jsx": busyFor("process.env.WORK"),
      },
      { "app/work.txt": "90" },
      /^FAIL .* over budget/,
    ],
    [
      "of another package that the config takes over",
      {
        "app/next.config.mjs": nextWith(0),
        "app/postcss.config.mjs": `export { default } from "../ui/postcss.config.mjs";`,
        "ui/postcss.config.mjs": postcssWith("one"),
        "app/card.css": ".card { color: red }",
        "app/Card.jsx": card(styled("--from"), "one", `import "./card.css";`),
      },
      {
        "ui/postcss.config.mjs": postcssWith("two"),
        "app/Card.jsx": card(styled("--from"), "two", `import "./card.css";`),
      },
    ],
    [
      "that Tailwind 3 loads while it builds",
      {
        ...TAILWIND_3,
        "app/next.config.mjs": nextWith(0),
        "app/postcss.config.cjs": `module.exports = { plugins: [require("tailwindcss")({ file: __dirname + "/tailwind.config.ts" })] };`,
        "app/tailwind.config.ts": `exports.from = require("../ui/preset.ts").from;`,
        "ui/preset.ts": `exports.from = "one";`,
        "app/card.css": ".card { color: red }",
        "app/Card.jsx": card(styled("--from"), "one", `import "./card.css";`),
      },
      {
        "ui/preset.ts": `exports.from = "two";`,
        "app/Card.jsx": card(styled("--from"), "two", `import "./card.css";`),
      },
    ],
    [
      "that a module reads which a plugin imports while it builds",
      {
        "app/vite.config.mjs": `export default { plugins: [${vitePlugin(`(await import(new URL("work.mjs", import.meta.url).href)).work`)}] };`,
        "app/work.mjs": `import { readFileSync } from "node:fs";
export const work = readFileSync(new URL("work.txt", import.meta.url), "utf8");`,
        "app/work.txt": "0",
        "app/Card.jsx": busyFor("WORK"),
      },
      { "app/work.txt": "90" },
      /^FAIL .* over budget/,
    ],
    [
      "that the package of a plugin keeps",
      {
        "node_modules/own/package.json": `{ "type": "module", "main": "index.js" }`,
        "node_modules/own/index.js": `import { readFile } from "node:fs/promises";
let work;
export default (file) => (${vitePlugin(`(work ??= await readFile(file, "utf8"))`)});`,
        "app/vite.config.mjs": `import own from "own";\nexport default { plugins: [own(new URL("work.txt", import.meta.url))] };`,
        "app/work.txt": "0",
        "app/Card.jsx": busyFor("WORK"),
      },
      { "app/work.txt": "90" },
      /^FAIL .* over budget/,
    ],
    [
      "that is new far below a folder which the config lists",
      {
        "app/next.config.mjs": `import { readdirSync } from "node:fs";
export default () => ({ env: { WORK: String(90 * (readdirSync("posts", { recursive: true }).length - 2)) } });`,
        "app/posts/2026/one.md": "",
        "app/Card.jsx": busyFor("process.env.WORK"),
      },
      { "app/posts/2026/two.md": "" },
      /^FAIL .* over budget/,
    ],
    [
      "with a function for Sass, which the config imports",
      {
        ...SASS,
        "app/vite.config.mjs": `import { additionalData } from "./sass.mjs";
export default { css: { preprocessorOptions: { scss: { additionalData } } } };`,
        "app/sass.mjs": addsToSass("one"),
        "app/card.scss": ".card { color: red }",
        ...sassCard("one"),
      },
      { "app/sass.mjs": addsToSass("two"), ...sassCard("two") },
    ],
    [
      "with paths for stylesheets, which the tsconfig extends",
      {
        ...SASS,
        "app/next.config.mjs": nextWith(0),
        "app/tsconfig.json": `{ "extends": "../shared/base.json" }`,
        "shared/base.json": pathsTo("one"),
        "one/card.scss": from("one"),
        "two/card.scss": from("two"),
        "app/card.scss": `@use "@styles/card";`,
        ...sassCard("one"),
      },
      { "shared/base.json": pathsTo("two"), ...sassCard("two") },
    ],
    [
      "in a package whose version stays the same",
      { ...typed("size: number"), "app/Card.tsx": cardWith("size") },
      { ...typed("label: string"), "app/Card.tsx": cardWith("label") },
    ],
    [
      "that the config writes, and that is gone after the call",
      {
        "app/next.config.mjs": `import { existsSync, mkdirSync, writeFileSync } from "node:fs";
if (!existsSync("generated")) {
  mkdirSync("generated");
  writeFileSync("generated/text.js", "export default 'text';");
}
export default {};`,
        "app/Card.jsx": `import text from "./generated/text.js";\nexport default () => <p>{text}</p>;`,
      },
      {},
    ],
  ])("reads again what has changed: a file %s", async ([, files, edit, after = /^PASS /], { expect, ...test }) => {
    const root = tempDir({ ...react(), ...files });
    const { check } = serve(root, test);
    const job = { files: ["app"] };
    expect((await check(job)).text).toMatch(/^PASS /);
    write(root, edit);
    expect((await check(job)).text).toMatch(after);
  });

  it.runIf(STAYS)("goes on with its process while only sources change", async ({ expect, ...test }) => {
    const root = tempDir({
      ...react(),
      ...TAILWINDS[3],
      "types.ts": "export interface Props { size: number }",
      "Label.jsx": PLAIN,
      "Card.tsx": `import "./main.css";\nimport "./Label.jsx";\n${cardWith("size", "./types")}`,
    });
    const { check, workers } = serve(root, test);
    const job = { files: ["Card.tsx"] };
    expect((await check(job)).text).toMatch(/^PASS /);
    const before = workers();
    write(root, {
      "types.ts": "export interface Props { label: string }",
      "Label.jsx": CARD,
      "main.css": "@tailwind utilities; p { color: red }",
      "Card.tsx": `import "./main.css";\nimport "./Label.jsx";\n${cardWith("label", "./types")}`,
    });
    expect((await check(job)).text).toMatch(/^PASS /);
    expect(workers()).toEqual(before);
  });

  it("measures right after a cancelled call whose build is still busy", async ({ expect, ...test }) => {
    const builds = path.join(tempDir({}), "builds");
    const code = `appendFileSync(process.env.BUILDS, "+");
      if (existsSync("text.gen.js")) return;
      writeFileSync("text.gen.js", "export default 'text';");
      for (const end = Date.now() + 2500; Date.now() < end; );`;
    const root = tempDir({
      ...react(),
      "vite.config.mjs": `import { appendFileSync, existsSync, writeFileSync } from "node:fs";\nexport default { plugins: [{ name: "own", buildStart() { ${code} } }] };`,
      "Card.jsx": `import text from "./text.gen.js";\nexport default () => <p>{text}</p>;`,
    });
    const { ask, check, cancelLast } = serve(root, test, { BUILDS: builds });
    const job = { files: ["Card.jsx"] };
    void ask("tools/call", { name: "check", arguments: job });
    await expect.poll(() => readdirSync(root), { timeout: 30_000 }).toContain("text.gen.js");
    cancelLast();
    // Cancelled while it waits for the first one to end.
    void ask("tools/call", { name: "check", arguments: job });
    await setTimeout(300);
    cancelLast();
    expect((await check(job)).text).toMatch(/^PASS /);
    expect(readFileSync(builds, "utf8")).toBe("++");
  });

  it("ends a worker that the project's code blocks, and names all that is needed to go on after a late answer", async ({
    expect,
    ...test
  }) => {
    const config = (code: string) => ({
      "vite.config.mjs": `import { writeFileSync } from "node:fs";\nexport default { plugins: [{ name: "own", transform(_code, id) { ${code} } }] };`,
    });
    const root = commitAll(
      tempDir({
        ...react(),
        ...config('writeFileSync("own.gen.js", ""); while (true);'),
        "A.jsx": PLAIN,
        "B.jsx": PLAIN,
      }),
    );
    const { check, workers } = serve(root, test, hurry(8));
    const blocked = await check({ files: ["A.jsx"] });
    expect(blocked).toMatchObject({ text: expect.stringContaining("blocked the measuring process"), isError: true });
    expect(readdirSync(root)).not.toContain("own.gen.js");
    // As if the first one took more than half a minute.
    const wait = "const { now } = performance; performance.now = () => now.call(performance) + 31_000;";
    write(root, { ...config(`if (/A\\.jsx/.test(id)) { ${wait} }`), "A.jsx": CARD, "B.jsx": CARD });
    const late = (await check({})).text;
    expect(late).toMatch(/^1 component compared .* 1 pass/);
    expect(late).toContain('1 not started within 30 s. Call again with files: ["B.jsx"] and vs: "HEAD"');
    await expect.poll(workers, { timeout: 10_000 }).toHaveLength(1);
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

  it.runIf(STAYS)(
    "compiles a Sass file again only when a file it uses was edited, or one to search for classes is new",
    async ({ expect, ...test }) => {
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
export default { postcssPlugin: "tailwindcss", Once };`;
      const searched = setup({
        ...installed("tailwindcss", searching, { type: "module", version: "3.4.0", main: "index.js" }),
        "postcss.config.mjs": `import search from "tailwindcss";\nexport default { plugins: [search] };`,
      });
      await searched.expectToPass("Card.jsx", cardThatExpects("a", "1", "Card.jsx"));
      const before = searched.workers();
      await searched.expectToPass("New.jsx", cardThatExpects("a", "2", "Card.jsxNew.jsx"));
      expect(searched.workers()).toEqual(before);
    },
  );

  it("measures on after a call that came to a standstill", async ({ expect, ...test }) => {
    const root = tempDir({
      ...react(),
      "vite.config.js": `export default { plugins: [{ name: "stuck", transform: (_code, id) =>
  /Stuck/.test(id) ? new Promise((done) => (globalThis.kept = done)) : null }] };`,
      "Stuck.jsx": PLAIN,
      "Later.jsx": PLAIN,
    });
    const { check } = serve(root, test, hurry(10));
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
        "BlockCard.vue": cardThatExpects("rgb(1, 2, 3)", "undefined"),
      }),
    );
    const { check, workers } = serve(root, test);
    const job = { files: ["BlockCard.vue"], vs: "HEAD" };
    expect((await check(job)).text).toMatch(/^PASS BlockCard\.vue {2}/);
    const [worker] = workers();
    write(root, {
      "types.ts": "export interface Props { label?: string }\n",
      "Child.vue": child("rgb(4, 5, 6)"),
      "BlockCard.vue": cardThatExpects("rgb(4, 5, 6)", "string"),
    });
    expect((await check(job)).text).toMatch(/^PASS BlockCard\.vue {2}/);
    if (STAYS) expect(workers()).toEqual([worker]);
  });
});
