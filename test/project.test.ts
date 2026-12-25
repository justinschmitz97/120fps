import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as vite from "vite";
import { describe, expect, it } from "vitest";
import { commandIn, environment, madeUpEnv, secretsAbove } from "../src/env.js";
import { findAppShell, findDocumentAttributes } from "../src/app-shell.js";
import {
  checkInstalled,
  findEntry,
  findGlobalImports,
  findProject,
  findSidecar,
  installing,
  localImports,
  measureInstead,
} from "../src/project.js";
import { addKnownProvider, allProviders, explainError, outerProviders, ownProvider } from "../src/providers.js";
import { Loader } from "../src/load.js";
import type { BundleInput } from "../src/bundle.js";
import { UserError } from "../src/types.js";
import { pathToFileURL } from "node:url";
import { routeOf, serverActionStubs, shimPlugin } from "../src/shims.js";
import { nuxtPlugin } from "../src/nuxt.js";
import { loadPostcss, tailwindPlugin } from "../src/postcss.js";
import { writeSidecar } from "../src/sidecar.js";
import { vueWrapper } from "../src/vue-sfc.js";
import { write, tempDir } from "./files.js";

describe("finding the project of a file", () => {
  const manifest = (dependencies: Record<string, string>) => JSON.stringify({ dependencies });
  const repository = tempDir({
    ".git/HEAD": "ref: refs/heads/main\n",
    "package.json": manifest({}),
    "packages/web/package.json": manifest({ react: "*" }),
    "packages/admin/package.json": manifest({ vue: "*" }),
    "apps/shop/vite.config.ts": "export default {};\n",
  });

  it.each([
    ["a React package of a workspace", "packages/web/src/Table.tsx", "packages/web", "react"],
    ["a Vue package of a workspace", "packages/admin/src/Table.tsx", "packages/admin", "vue"],
    ["an app with a config but no package.json", "apps/shop/src/Table.tsx", "apps/shop", "react"],
    ["a .vue file in a package that does not list vue", "packages/web/src/Table.vue", "packages/web", "vue"],
  ])("handles %s", (_, file, root, framework) => {
    const project = findProject(path.join(repository, file));
    expect(project).toMatchObject({ root: path.join(repository, root), workspace: repository, framework });
  });
});

it.each([
  ["renders one, further down", "list.tsx", "pick.tsx"],
  ["renders none", "chart.tsx", "no client component of your own, so there is nothing to measure"],
])("says what to measure for a server component that %s", (_, file, advice) => {
  const root = tempDir({
    "package.json": `{ "dependencies": { "next": "*", "react": "*" } }`,
    "list.tsx": 'import { Row } from "./row";\n',
    "row.tsx": 'import { Pick } from "@/pick";\n',
    "pick.tsx": '"use client";\n',
    "chart.tsx": 'import { format } from "./format";\n',
    "format.ts": "",
  });
  expect(measureInstead(path.join(root, file), findProject(path.join(root, file)))).toContain(advice);
});

it.each([
  ["pnpm-lock.yaml", "{}", true, "pnpm 120fps"],
  ["yarn.lock", "{}", true, "yarn 120fps"],
  ["bun.lock", "{}", true, "bunx 120fps"],
  ["package-lock.json", '{ "packageManager": "pnpm@10.0.0" }', true, "pnpm 120fps"],
  ["pnpm-lock.yaml", "{}", false, "npx 120fps"],
  ["package-lock.json", "{}", true, "npx 120fps"],
])("names the command that starts in a project with %s", (lock, manifest, isInstalled, command) => {
  const root = tempDir({ [lock]: "", "package.json": manifest, "app/package.json": "{}" });
  if (isInstalled) write(root, { "node_modules/120fps/package.json": "{}" });
  expect(commandIn(path.join(root, "app"))).toBe(command);
});

it("finds the secrets of .env files up to the git top, in every form a report may show them", () => {
  const root = tempDir({
    ".git/HEAD": "",
    ".env": "TOKEN=abc123xyz\nMODE=production\nPORT=300000\nNEXT_PUBLIC_DIR=src/widgets\n",
    ".env.example": "KEY=your-key-here\n",
    "app/.env.local": `KEY='first+line\nsecond"line'\nRAW=third+line\\nfourth+line\n`,
    // A Python environment.
    "app/ui/.env/pyvenv.cfg": "home = /usr/bin\n",
  });
  const secrets = secretsAbove(path.join(root, "app/ui/Page.tsx"));
  const plain = [
    "first+line",
    'second"line',
    'first+line second"line',
    'first+line\nsecond"line',
    "third+line fourth+line",
    "abc123xyz",
  ];
  const written = ["first%2Bline", "second%22line", 'second\\"line', "YWJjMTIzeHl6"];
  expect(secrets).toEqual(expect.arrayContaining([...plain, ...written]));
  expect(secrets.filter((secret) => /production|3000|your|widgets/.test(secret))).toEqual([]);
});

it("refuses Vue 2 at once", () => {
  const root = tempDir({ "package.json": "{}", "node_modules/vue/package.json": `{ "version": "2.7.16" }` });
  expect(() => findProject(path.join(root, "Card.vue"))).toThrow("has Vue 2.7.16");
});

it.each([
  ["nothing installed", "pnpm-lock.yaml", "vue is not installed"],
  ["Yarn's archives", ".pnp.cjs", "uses Yarn Plug'n'Play"],
])("says what to do about %s", (_, file, message) => {
  const project = findProject(path.join(tempDir({ "package.json": "{}", [file]: "" }), "Card.vue"));
  // The scratch folder would find the packages of this repository.
  expect(() => checkInstalled({ ...project, root: tmpdir(), workspace: project.root })).toThrow(message);
});

describe("telling which library a file is written for", () => {
  const app = tempDir({
    "package.json": JSON.stringify({ dependencies: { react: "*", preact: "*", "solid-js": "*" } }),
    "Default.tsx": "// moved over from vue\nexport default () => <p />;",
    "Preact.tsx": `import { useState } from "preact/hooks";`,
    "Pragma.tsx": "/** @jsxImportSource preact */",
    "Solid.tsx": `import { createSignal } from "solid-js";`,
    "Counter.svelte": "",
    "old/package.json": JSON.stringify({ dependencies: { preact: "*" } }),
    "old/Card.jsx": "",
  });

  it.each([
    ["Default.tsx", false],
    ["Preact.tsx", true],
    ["Pragma.tsx", true],
    ["old/Card.jsx", true],
  ])("takes %s for Preact: %s", (file, isPreact) => {
    expect(findProject(path.join(app, file))).toMatchObject({ framework: "react", isPreact });
  });

  it.each([
    ["Solid.tsx", "Solid"],
    ["Counter.svelte", "Svelte"],
  ])("refuses %s", (file, library) => {
    expect(() => findProject(path.join(app, file))).toThrow(`${file} is a ${library} component.`);
  });
});

it("takes the stylesheets of all layouts around a page, the outer ones first", () => {
  const root = tempDir({
    "package.json": `{ "dependencies": { "next": "*", "react": "*" } }`,
    "app/layout.tsx": `import "./globals.css";`,
    "app/shop/layout.tsx": `import "./shop.css";`,
    "app/shop/[id]/page.tsx": "",
    "app/blog/layout.tsx": `import "./blog.css";`,
    "components/Card.tsx": "",
  });
  const sheetsFor = (name: string) => {
    const file = path.join(root, name);
    return findGlobalImports(findProject(file), file).map(({ specifier }) => specifier);
  };
  expect(sheetsFor("app/shop/[id]/page.tsx")).toEqual(["./globals.css", "./shop.css"]);
  expect(sheetsFor("components/Card.tsx")).toEqual(["./globals.css"]);
});

it("never reads a folder that is named like a file", () => {
  const root = tempDir({
    "package.json": "{}",
    ".git/HEAD": "",
    "public/pdf.js/LICENSE": "",
    "src/main.js/LICENSE": "",
    "src/index.jsx": `import pdf from "../public/pdf.js"; fetch(process.env.API_KEY);`,
  });
  const entry = path.join(root, "src/index.jsx");
  const project = findProject(entry);
  expect(findEntry(project)).toBe(entry);
  expect(localImports(entry, project)).toEqual([]);
  expect(madeUpEnv(project)).toEqual({ API_KEY: "made-up" });
});

it("stands in for what React 16 does not have yet", async () => {
  const root = tempDir({
    "package.json": "{}",
    "node_modules/react/package.json": "{}",
    "node_modules/react/jsx-runtime.js": "",
    "node_modules/react-dom/package.json": "{}",
  });
  const { resolveId } = shimPlugin(findProject(path.join(root, "Card.jsx")), []);
  const resolved = ["react-dom/client", "react/jsx-runtime"].map((id) => (resolveId as Function)(id));
  expect(await Promise.all(resolved)).toEqual(["\0react-dom/client", null]);
});

it(
  "builds without a plugin that cannot start, an optional package and the tsconfig of an alias",
  { timeout: 60_000 },
  async () => {
    const root = tempDir({
      "package.json": JSON.stringify({ dependencies: { react: "*" } }),
      "vite.config.js": `export default { plugins: [
        { name: "routes", buildStart() { this.error("needs PHP"); } },
        { name: "sizes", closeBundle() { throw new Error("no dist"); } },
      ] };`,
      "node_modules/watcher/package.json": "{}",
      "node_modules/watcher/index.js": `try { require("not-installed"); } catch {}`,
      "src/server.js": `import fs from "node:fs"; import "watcher"; export const read = () => fs.readFileSync("a");`,
      "src/Card.jsx": `import { read } from "@/server"; export default () => <p onClick={read} />;`,
    });
    const built = await build(root, "src/Card.jsx");
    expect(built.notes).toEqual(["Built without routes, which failed: needs PHP"]);
    expect(path.normalize(built.serverFile!)).toBe(path.join(root, "src/server.js"));
  },
);

/** What the module sets on a page's `<html>` and `<body>`. */
function attributesFrom(source: string) {
  const set: Record<string, Record<string, string>> = { html: {}, body: {} };
  const document = {
    querySelector: (tag: string) => ({
      setAttribute: (name: string, value: string) => (set[tag]![name] = value),
    }),
  };
  new Function("document", source)(document);
  return set;
}

const attributesFor = (root: string, name: string, notes: string[] = []) => {
  const file = path.join(root, name);
  return attributesFrom(findDocumentAttributes(findProject(file), notes, file)!.source);
};

/** The page's own scripts only exist once they are compiled. */
async function build(root: string, name: string) {
  const compiled = path.join(import.meta.dirname, "../dist/bundle.js");
  const { bundle } = (await import(pathToFileURL(compiled).href)) as typeof import("../src/bundle.js");
  const file = path.join(root, name);
  return bundle({ file, exportName: "default", project: findProject(file), libraries: [], providers: [] });
}

const scriptOf = async (root: string, name: string) => String((await build(root, name)).assets.get("/entry.js"));

describe("building the way the project's own bundler does", { timeout: 60_000 }, () => {
  const react = (dependencies: Record<string, string> = {}) =>
    JSON.stringify({ dependencies: { react: "*", ...dependencies } });

  it("gives a static image its size as Next does, to require() too", async () => {
    const root = tempDir({
      "package.json": react({ next: "*" }),
      "node_modules/next/package.json": "{}",
      "node_modules/next/dist/compiled/image-size/index.js":
        "module.exports = (bytes) => { if (String(bytes) !== 'png') throw new TypeError('unsupported file type'); return { width: 40, height: 30 }; };",
      "src/a.png": "png",
      "src/b.png": "version https://git-lfs.github.com/spec/v1",
      "src/Card.jsx": `import b from "./b.png"; export default () => <p title={b.src}>{require("./a.png").default.width}</p>;`,
    });
    const { assets, notes } = await build(root, "src/Card.jsx");
    expect(String(assets.get("/entry.js"))).toContain("width: 40");
    expect(notes).toEqual(["src/b.png has no size to read. In Git LFS? Run: git lfs pull"]);
  });

  it("builds without the layout's attributes when these need code for a server", async () => {
    const root = tempDir({
      "package.json": react({ next: "*" }),
      "app/layout.jsx": `import { theme } from "../src/theme"; export default () => <html className={theme()} />;`,
      "src/theme.js": `import "server-only"; export const theme = () => "dark";`,
      "src/Card.jsx": `export default () => <p />;`,
      "src/Theme.jsx": `import { theme } from "./theme"; export default () => <p className={theme()} />;`,
    });
    expect((await build(root, "src/Card.jsx")).notes).toEqual([
      "Measured without what app/layout.jsx writes on <html> and <body>, since that does not run in a browser.",
    ]);
    await expect(build(root, "src/Theme.jsx")).rejects.toThrow("src/theme.js is server-only code");
  });

  it("says which file no plugin can read, in place of importing it as nothing", async () => {
    const root = tempDir({
      "package.json": react(),
      "src/data.yaml": "title: Hello\n",
      "src/Card.jsx": `import data from "./data.yaml"; export default () => <p>{data}</p>;`,
    });
    await expect(build(root, "src/Card.jsx")).rejects.toThrow("No plugin of this build reads src/data.yaml.");
  });

  it("takes the classes of index.html and names the stylesheets it links from elsewhere", async () => {
    const root = tempDir({
      "package.json": react(),
      "index.html": `<html lang=de class="<%= theme %>"><head><link rel="stylesheet" href="//fonts.test/a.css?v=1">
<script>const page = '<body class="other">';</script></head><body class="font-sans [&>p]:m-1" data-side="left" data-mode='{{ mode }}' onload="go()"></body></html>`,
      "src/Card.jsx": `export default () => <p />;`,
    });
    const built = await build(root, "src/Card.jsx");
    expect(built.notes).toEqual([expect.stringContaining("these stylesheets are missing: //fonts.test/a.css.")]);
    expect(String(built.assets.get("/entry.js"))).toContain("font-sans");
    expect(attributesFor(root, "src/Card.jsx")).toEqual({
      html: { lang: "de" },
      body: { class: "font-sans [&>p]:m-1", "data-side": "left" },
    });
  });

  it.each([
    ["an @import of a file that is not there", { "src/index.css": '/* theme */\n@import "./nope.css";\n' }],
    [
      "a rule that its PostCSS plugin rejects",
      {
        "src/index.css": ".a {}\n.nope { color: red }\n",
        "postcss.config.mjs": `export default { plugins: [{ postcssPlugin: "strict",
          Rule(rule) { if (rule.selector === ".nope") throw new Error("Unknown class 'nope'"); } }] };`,
      },
    ],
  ])("fails on a global stylesheet with %s, at its line", async (_, files) => {
    const root = tempDir({
      "package.json": react(),
      "src/main.jsx": `import "./index.css";`,
      "src/Card.jsx": `export default () => <p />;`,
      ...files,
    });
    await expect(build(root, "src/Card.jsx")).rejects.toMatchObject({
      details: { kind: "build", at: { file: path.join(root, "src/index.css"), line: 2 } },
    });
  });

  it("applies next.config, and names what of it Vite cannot do", async () => {
    const root = tempDir({
      "package.json": react({ next: "*", "babel-plugin-react-compiler": "*" }),
      ".env": "ONLY_IN_DOTENV=from-dotenv\nBUN_PUBLIC_A=from-bun\n",
      "next.config.mjs": `console.log("printed by the config");
        globalThis.timesRead = (globalThis.timesRead ?? 0) + 1;
        process.env.NEXT_PUBLIC_VERSION = "version from the config";
        export default (phase, { defaultConfig }) => ({
          ...defaultConfig,
          env: { FROM_CONFIG: phase + " " + process.env.ONLY_IN_DOTENV },
          basePath: "/docs",
          turbopack: { resolveAlias: { "turbo-alias": "./src/turbo.js" } },
          webpack(config) {
            config.resolve.alias["webpack-alias"] = "./src/webpack.js";
            config.module.rules.push({ use: "raw-loader" });
            return config;
          },
        });`,
      "src/turbo.js": `export default "by turbopack";`,
      "src/webpack.js": `export default "by webpack";`,
      "src/Card.jsx": `import a from "turbo-alias"; import b from "webpack-alias"; import Link from "next/link";
        export default () => <p><Link href="/a" />{a}{b}{process.env.FROM_CONFIG}{process.env.NEXT_PUBLIC_VERSION}{import.meta.env.BUN_PUBLIC_A}</p>;`,
    });
    await build(root, "src/Card.jsx");
    const built = await build(root, "src/Card.jsx");
    const script = String(built.assets.get("/entry.js"));
    const given = ["phase-production-build from-dotenv", `"/docs"`, "version from the config", "from-bun"];
    for (const text of ["by turbopack", "by webpack", ...given]) expect(script).toContain(text);
    expect(globalThis).toMatchObject({ timesRead: 1 });
    // No word about the React Compiler: Next.js runs it only when its config says so.
    expect(built.notes).toEqual(["Built without raw-loader of next.config.mjs."]);
    expect(process.env.ONLY_IN_DOTENV).toBeUndefined();
  });

  it.each([
    ["next.config.js", "throws", `throw new Error("needs a database");`, /^next\.config\.js .*needs a database$/],
    ["next.config.js", "ends the process", "process.exit(1);", /^next\.config\.js .*It calls process\.exit\(1\)\.$/],
    ["vite.config.js", "ends the process", "process.exit(1);", /^vite\.config\.js .*It calls process\.exit\(1\)\.$/],
  ])("builds without a %s that %s, and says so", async (name, _, code, note) => {
    const root = tempDir({ "package.json": react(), [name]: code, "src/Card.jsx": `export default () => <p />;` });
    const { exit } = process;
    expect((await build(root, "src/Card.jsx")).notes).toEqual([expect.stringMatching(note)]);
    expect(process.exit).toBe(exit);
  });

  it("reads a next.config in CommonJS, with what it requires", async () => {
    const root = tempDir({
      "package.json": react(),
      "node_modules/wrap/package.json": "{}",
      "node_modules/wrap/index.js": "module.exports = (config) => ({ ...config, images: {} });",
      "next.config.js": `module.exports = require("wrap")({ env: { DIR: require("path").basename(__dirname) } });`,
      "src/Card.jsx": `export default () => <p>{process.env.DIR}</p>;`,
    });
    const { assets, notes } = await build(root, "src/Card.jsx");
    expect(String(assets.get("/entry.js"))).toContain(path.basename(root));
    expect(notes).toEqual(["Built without images of next.config.js."]);
  });

  it("reads Parcel's aliases, and names loaders and Babel plugins it leaves out", async () => {
    const root = tempDir({
      "package.json": JSON.stringify({
        dependencies: { react: "*" },
        alias: { "parcel-alias": "./src/target.js" },
        babel: { plugins: ["macros"] },
      }),
      "webpack.config.js": `module.exports = { module: { rules: [{ use: ["babel-loader", "yaml-loader"] }] } };`,
      "src/target.js": `export default "by parcel";`,
      "src/Card.jsx": `import a from "parcel-alias"; export default () => <p>{a}</p>;`,
    });
    const built = await build(root, "src/Card.jsx");
    expect(String(built.assets.get("/entry.js"))).toContain("by parcel");
    expect(built.notes).toEqual([
      "Built without babel.plugins of package.json.",
      "Built without yaml-loader of webpack.config.js.",
    ]);
  });

  it("reads JSON that a project plugin turned into code, and imports CommonJS like the older Vite it names", async () => {
    const root = tempDir({
      "package.json": JSON.stringify({ type: "module", dependencies: { react: "*" } }),
      "node_modules/chart/package.json": "{}",
      "node_modules/chart/index.js": "exports.__esModule = true; exports.default = 'the chart';",
      "node_modules/vite/package.json": `{ "version": "5.4.0" }`,
      "node_modules/vite/dist/node/index.js": "",
      "vite.config.js": `export default { plugins: [{ name: "messages", enforce: "pre",
        transform: (code, id) => (id.endsWith(".json") ? "export default " + code : null) }] };`,
      "src/en.json": `{ "hi": "from messages" }`,
      "src/Card.jsx": `import en from "./en.json"; import Chart from "./Chart"; export default () => <p>{en.hi}<Chart /></p>;`,
      "src/Chart.jsx": `import chart from "chart"; export default () => chart;`,
    });
    const built = await build(root, "src/Card.jsx");
    const script = String(built.assets.get("/entry.js"));
    expect(script).toContain("from messages");
    // With `, 1` behind it, `default` is all of `exports`, as in Node.
    expect(script).toMatch(/the chart";\s*\}\)\)\)\(\)\);/);
    expect(built.notes).toEqual(["Built with Vite 8, not with your project's Vite 5."]);
  });

  it("leaves JSX to the Vue plugin, also one that still sets esbuild", async () => {
    const root = tempDir({
      "package.json": JSON.stringify({ dependencies: { vue: "*" } }),
      "vite.config.js": `export default { plugins: [{ name: "vite:vue-jsx",
        config: () => ({ esbuild: { include: /\\.ts$/ } }),
        transform: (code) => (code.includes("<p />") ? "export default () => 'by the Vue plugin';" : null) }] };`,
      "src/Card.jsx": `export default () => <p />;`,
    });
    expect(await scriptOf(root, "src/Card.jsx")).toContain("by the Vue plugin");
  });

  it("says how to install the JSX plugin of Vue with the project's own package manager", async () => {
    const root = tempDir({
      ".git/HEAD": "",
      "package.json": JSON.stringify({ packageManager: "yarn@4.9.1", dependencies: { vue: "*" } }),
      "src/Card.jsx": `export default () => <p />;`,
    });
    await expect(build(root, "src/Card.jsx")).rejects.toMatchObject({
      message: "@vitejs/plugin-vue-jsx is not installed; Vue needs it to compile Card.jsx.",
      details: { fix: "Run: yarn add @vitejs/plugin-vue-jsx" },
    });
  });

  it("finds the source of what a sibling package would build", async () => {
    const root = tempDir({
      "package.json": react({ "@acme/ui": "*" }),
      "node_modules/@acme/ui/package.json": JSON.stringify({ exports: { "./*": "./dist/*" } }),
      "node_modules/@acme/ui/src/name.ts": `export const name = "from source";`,
      "node_modules/@acme/ui/src/styles.css": `.from-source { color: red }`,
      "src/Card.jsx": `import "@acme/ui/dist/styles.css"; import { name } from "@acme/ui/dist/name.mjs";
        export default () => <p>{name}</p>;`,
    });
    const assets = [...(await build(root, "src/Card.jsx")).assets.values()].join();
    expect(assets).toContain("from source");
    expect(assets).toContain(".from-source");
  });

  it("measures without a global stylesheet whose alias leads nowhere, and never names its own files", async () => {
    const app = (target: string) =>
      tempDir({
        "package.json": JSON.stringify({ type: "module", dependencies: { react: "*" } }),
        "vite.config.js": `export default { resolve: { alias: { "@": ${JSON.stringify(target)} } } };`,
        "src/main.jsx": `import "@/theme.css";`,
        "src/Card.jsx": `export default () => <p />;`,
      });
    const inside = app("./assets");
    write(inside, {
      "vite.config.js": `export default { resolve: { alias: { "@": import.meta.dirname + "/assets" } } };`,
    });
    expect((await build(inside, "src/Card.jsx")).notes).toEqual([
      "Measured without @/theme.css, which does not resolve. Is it built?",
    ]);
    const failure = await build(app(path.join(tmpdir(), "120fps-nowhere")), "src/Card.jsx").catch((error) => error);
    expect(failure.message).toContain("Could not load");
    expect(failure.details.at).toBeUndefined();
  });

  it("takes the stylesheet that a plugin makes up under another name", async () => {
    const root = tempDir({
      "package.json": react(),
      "vite.config.js": `const made = (import.meta.dirname + "/src/__uno.css").replaceAll("\\\\", "/");
        export default { plugins: [{ name: "uno", resolveId: (id) => (id === "uno.css" ? made : null),
          load: (id) => (id === made ? ".made-up { color: red }" : null) }] };`,
      "src/main.jsx": `import "uno.css";`,
      "src/Card.jsx": `export default () => <p />;`,
    });
    const built = await build(root, "src/Card.jsx");
    expect(built.notes).toEqual([]);
    expect([...built.assets.values()].join()).toContain(".made-up");
  });

  it("compiles JSX in a .js file, whatever the tsconfig says about it", async () => {
    const root = tempDir({
      "package.json": react(),
      "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "preserve", allowJs: true }, include: ["src"] }),
      "src/Card.js": `export default () => <p />;`,
    });
    expect(await scriptOf(root, "src/Card.js")).toContain('jsx_runtime.jsx("p"');
  });

  it("takes a postcss plugin that is a file inside a package, and names one that is missing", async () => {
    const app = (plugin: string) =>
      tempDir({
        "package.json": react(),
        "node_modules/css-tools/package.json": "{}",
        "node_modules/css-tools/nesting/index.js": `module.exports = () => ({ postcssPlugin: "nesting" });`,
        "postcss.config.cjs": `module.exports = { plugins: { "${plugin}": {} } };`,
      });
    const load = (plugin: string) => loadPostcss(findProject(path.join(app(plugin), "Card.jsx")));
    expect(await load("css-tools/nesting")).toEqual({ plugins: [{ postcssPlugin: "nesting" }] });
    await expect(load("css-tools/gone")).rejects.toThrow('"css-tools/gone" from postcss.config.cjs is not installed');
  });

  it("asks to build a workspace package whose sources have only a folder of that name", async () => {
    const root = tempDir({
      ".git/HEAD": "",
      "package.json": react({ "@acme/ui": "*" }),
      "packages/ui/package.json": JSON.stringify({ exports: { "./*": "./dist/*.js" }, scripts: { build: "tsc" } }),
      "packages/ui/src/button/button.jsx": "",
      "src/Card.jsx": `import Button from "@acme/ui/button"; export default () => <Button />;`,
    });
    mkdirSync(path.join(root, "node_modules/@acme"), { recursive: true });
    symlinkSync(path.join(root, "packages/ui"), path.join(root, "node_modules/@acme/ui"), "junction");
    await expect(build(root, "src/Card.jsx")).rejects.toMatchObject({
      details: { fix: "Build that package first, in packages/ui: npm run build" },
    });
  });

  it("passes on what a command of the build said before it failed", async () => {
    const root = tempDir({
      "package.json": JSON.stringify({ type: "module", dependencies: { react: "*" } }),
      "vite.config.js": `import { execSync } from "node:child_process";
        export default { plugins: [{ name: "routes", resolveId(id) {
          if (id === "routes") execSync("node routes.cjs", { cwd: import.meta.dirname, stdio: "pipe" });
        } }] };`,
      "routes.cjs": `console.error("Reading routes\\n\\nNo database\\nSet DB_URL"); process.exit(1);`,
      "src/Card.jsx": `import routes from "routes"; export default () => <p>{routes}</p>;`,
    });
    await expect(build(root, "src/Card.jsx")).rejects.toMatchObject({
      message: "A command that your build runs failed: node routes.cjs. No database Set DB_URL",
      details: { kind: "setup", fix: expect.stringMatching(/: node routes\.cjs$/) },
    });
  });

  it("says that a package of a workspace has no stylesheet of its own", async () => {
    const root = tempDir({
      "package.json": "{}",
      "ui/package.json": react(),
      "ui/Card.jsx": `export default () => <p className="p-4" />;`,
      "ui/Plain.jsx": `import "./plain.css"; export default () => <p className="p" />;`,
      "ui/plain.css": "",
    });
    expect((await build(root, "ui/Card.jsx")).notes).toEqual([
      "This package loads no global stylesheet. Import the one of your app in 120fps.setup.tsx.",
    ]);
    expect((await build(root, "ui/Plain.jsx")).notes).toEqual([]);
  });

  it("locates built code of the repository in its source", async () => {
    const root = tempDir({
      "package.json": react(),
      "utils/dist/index.js": "export const total = () => 424242;\n//# sourceMappingURL=index.js.map\n",
      "utils/dist/index.js.map": JSON.stringify({
        version: 3,
        sources: ["../src/money.ts"],
        names: [],
        mappings: "AAEA" + ",CAAC".repeat(40),
      }),
      "utils/src/money.ts": "",
      "src/Card.jsx": `import { total } from "../utils/dist/index.js"; export default () => <p>{total()}</p>;`,
    });
    const built = await build(root, "src/Card.jsx");
    const lines = String(built.assets.get("/entry.js")).split("\n");
    const line = lines.findIndex((text) => text.includes("424242"));
    expect(built.locate("/entry.js", line, lines[line]!.indexOf("424242"))).toEqual({
      file: path.join(root, "utils/src/money.ts"),
      line: 3,
    });
  });

  it("builds with built code whose source map Git has not fetched", async () => {
    const root = tempDir({
      "package.json": react(),
      "utils/index.js": "export const total = 424242;\n//# sourceMappingURL=index.js.map\n",
      "utils/index.js.map": "version https://git-lfs.github.com/spec/v1\n",
      "src/Card.jsx": `import { total } from "../utils/index.js"; export default () => <p>{total}</p>;`,
    });
    expect(await scriptOf(root, "src/Card.jsx")).toContain("424242");
  });

  it("names the file a tsconfig alias points to", async () => {
    const root = tempDir({
      "package.json": react(),
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./nowhere/*"] } } }),
      "src/Card.jsx": `import a from "@/x"; export default () => <p>{a}</p>;`,
    });
    await expect(build(root, "src/Card.jsx")).rejects.toMatchObject({
      details: { fix: "tsconfig.json maps it to nowhere/x, which does not exist." },
    });
  });
});

describe("what to run for a package that is missing", () => {
  const root = tempDir({
    ".git/HEAD": "",
    "package.json": JSON.stringify({ dependencies: { "@acme/listed": "*" } }),
    "pnpm-lock.yaml": "",
    "packages/lib/package.json": JSON.stringify({ scripts: { "build:lib": "tsc" } }),
  });
  mkdirSync(path.join(root, "node_modules/@acme"), { recursive: true });
  symlinkSync(path.join(root, "packages/lib"), path.join(root, "node_modules/@acme/lib"), "junction");

  it.each([
    ["one that package.json does not list", "date-fns/format", "Run: pnpm add date-fns"],
    ["one that package.json lists", "@acme/listed/x", "Run: pnpm install"],
    ["an alias", "@/date", undefined],
    [
      "a sibling with its own build script",
      "@acme/lib",
      "Build that package first, in packages/lib: pnpm run build:lib",
    ],
  ])("handles %s", (_, specifier, fix) => {
    expect(installing(specifier, findProject(path.join(root, "Card.tsx"))).fix).toBe(fix);
  });
});

describe("finding the props a user wrote", () => {
  it("does not suggest a React component as the scene of a Vue one", () => {
    const root = tempDir({
      "package.json": `{ "dependencies": { "vue": "*" } }`,
      "Card.tsx": `import { defineComponent } from "vue";\nexport default defineComponent({ props: { title: String }, setup: () => () => null });`,
    });
    const sidecar = writeSidecar(path.join(root, "Card.tsx"));
    expect(readFileSync(sidecar, "utf8")).toMatch(/^\/\/ Props for Card\. .*\nexport default \{\n/);
  });

  const directory = tempDir({ "data-table.stories.tsx": "", "Row.120fps.tsx": "" });

  it.each([
    ["the component itself", undefined, "stories", "data-table.stories.tsx"],
    ["the component by name", "DataTable", "stories", "data-table.stories.tsx"],
    ["another export", "Row", "120fps", "Row.120fps.tsx"],
    ["another export without any", "Row", "stories", undefined],
  ] as const)("for %s", (_, exportName, kind, expected) => {
    const found = findSidecar(path.join(directory, "data-table.tsx"), kind, exportName);
    expect(found && path.basename(found)).toBe(expected);
  });
});

it.each([
  ["app/blog/[slug]/Post.tsx", "/blog/1"],
  ["app/(shop)/Cart.tsx", "/"],
  ["pages/users/[id].tsx", "/users/1"],
  ["components/Card.tsx", "/"],
])("knows the route of %s", (file, address) => {
  const root = tempDir({
    "app/blog/[slug]/page.tsx": "",
    "pages/users/[id].tsx": "",
    "app/docs/[[...path]]/page.tsx": "",
  });
  expect(routeOf(path.join(root, file), root)).toEqual({ path: address, params: { slug: "1", id: "1", path: ["1"] } });
});

it("stubs every form of export of a server action module", () => {
  const source = `"use server";
import { db } from "./db";
export type Item = { id: number };
async function a() { db(); }
const b = async () => {};
export { a, b as renamed };
export const c = async () => {};
export { d } from "./more";
export * from "./rest";
export default async function save() {}`;
  const stubs = serverActionStubs(source);
  expect([...stubs.matchAll(/ as (\w+) \}/g)].map(([, name]) => name).sort()).toEqual([
    "a",
    "c",
    "d",
    "default",
    "renamed",
  ]);
  expect(stubs).toContain(`export * from "./rest";`);
  expect(stubs).not.toContain("./db");
});

it("stands in for the globals that a preload script sets", () => {
  const root = tempDir({
    "package.json": `{ "devDependencies": { "electron": "*" } }`,
    "src/preload/index.ts": `contextBridge.exposeInMainWorld("api", {});`,
  });
  const notes: string[] = [];
  const { transform } = shimPlugin(findProject(path.join(root, "src/App.vue")), notes);
  const run = (code: string) => (transform as Function)(code, "/src/App.vue")?.code;
  expect(run("<script setup>\nwindow.api.ping();")).toMatch(/^<script setup>import "virtual:120fps-globals";\nwindow/);
  expect(run("<script setup>\nconst api = load();")).toBeUndefined();
  expect(notes).toEqual([expect.stringContaining("Only the real app has api")]);
});

it("stands in for the global that the links of Docusaurus prefetch with", () => {
  const root = tempDir({ "package.json": `{ "dependencies": { "@docusaurus/core": "*" } }` });
  const { transform } = shimPlugin(findProject(path.join(root, "src/App.jsx")), []) as any;
  const link = "export default () => window.docusaurus.prefetch(target);";
  expect(transform(link, "/node_modules/@docusaurus/core/lib/client/exports/Link.js").code).toMatch(/^import "virtual/);
});

it("stands in for Gatsby's images and says that query data is made up", async () => {
  const root = tempDir({
    "package.json": JSON.stringify({ dependencies: { gatsby: "*", "gatsby-plugin-image": "*" } }),
  });
  const notes: string[] = [];
  const { resolveId, load, transform } = shimPlugin(findProject(path.join(root, "Hero.jsx")), notes) as any;
  expect(await resolveId("gatsby-plugin-image")).toBe("\0gatsby-plugin-image");
  expect(load("\0gatsby-plugin-image")).toContain("export const StaticImage = ");
  transform("export const Nav = () => <Link />;", "/src/Nav.jsx");
  expect(notes).toEqual([]);
  transform("const data = useStaticQuery(query);", "/src/Hero.jsx");
  expect(notes).toEqual(["The data of Gatsby's static queries is made up."]);
});

it("compiles a stylesheet for Tailwind with what only the bundler can resolve", async () => {
  const root = tempDir({
    "package.json": "{}",
    ...Object.fromEntries(
      ["tailwindcss", "@tailwindcss/vite", "@tailwindcss/node", "@tailwindcss/oxide"].map((name) => [
        `node_modules/${name}/package.json`,
        `{ "version": "4.0.0", "exports": "./index.mjs" }`,
      ]),
    ),
    "node_modules/@tailwindcss/oxide/index.mjs": "export class Scanner { scan() { return []; } }",
    "node_modules/@tailwindcss/node/index.mjs": `export const compile = async (css, { base, customCssResolver }) => {
      const found = await Promise.all(["#build/ui.css", "tailwindcss", "tw-animate-css"].map((id) => customCssResolver(id, base)));
      return { root: "none", sources: [], build: () => JSON.stringify(found) };
    };`,
  });
  const { transform } = tailwindPlugin(findProject(path.join(root, "Card.jsx")), []) as any;
  const context = {
    resolve: async (id: string) => {
      if (id === "tw-animate-css") throw new Error('"." is not exported under the conditions ["import"]');
      return { id: id === "tailwindcss" ? "/lib.js" : "/.nuxt/ui.css" };
    },
  };
  const { code } = await transform.call(context, `@import "tailwindcss";`, path.join(root, "main.css"));
  // The stylesheets of packages are Tailwind's to find.
  expect(JSON.parse(code)).toEqual(["/.nuxt/ui.css", null, null]);
});

describe("the variables of a checkout", () => {
  const root = tempDir({
    ".env": "NEXT_PUBLIC_SET=real\nSERVER_SECRET=hidden\n",
    ".env.example": "NEXT_PUBLIC_SET=example\nSERVER_SECRET=example\nVITE_GAP=example\nEMPTY=\n",
    "src/env.ts": [
      "process.env.NEXT_PUBLIC_DB_URL; import.meta.env.VITE_API_KEY; process.env.SERVER_SECRET;",
      "process.env.NEXT_PUBLIC_ENABLE_MOCKS; runtimeEnv.SKIP_ENV_VALIDATION;",
    ].join("\n"),
  });
  const project = {
    root,
    appRoot: root,
    workspace: root,
    dependencies: {},
    framework: "react" as const,
    isPreact: false,
  };

  it("makes up only what has a harmless form", () => {
    expect(madeUpEnv(project)).toEqual({
      NEXT_PUBLIC_DB_URL: "https://example.invalid",
      VITE_API_KEY: "made-up",
      SERVER_SECRET: "made-up",
      SKIP_ENV_VALIDATION: "1",
    });
  });

  it("fills gaps from the example and never lets a real server value in", () => {
    const { processEnv, importMeta } = environment(vite, project, {});
    // Not `toEqual`: the machine may have public variables of its own.
    expect(processEnv).toMatchObject({ NEXT_PUBLIC_SET: "real", VITE_GAP: "example" });
    expect(Object.keys(processEnv)).not.toContain("SERVER_SECRET");
    expect(Object.keys(processEnv)).not.toContain("EMPTY");
    expect(importMeta).toEqual({ "import.meta.env.VITE_GAP": '"example"' });
    const retried = environment(vite, project, {}, { SERVER_SECRET: "made-up" });
    expect(retried.processEnv.SERVER_SECRET).toBe("made-up");
  });
});
describe("finding what an error says is missing around a component", () => {
  const root = tempDir({
    "package.json": `{ "dependencies": { "react": "*" } }`,
    "tsconfig.json": "{}",
    "node_modules/auth/package.json": `{ "name": "auth", "types": "index.d.ts" }`,
    "node_modules/auth/index.d.ts":
      "export declare function useSession(): object;\nexport declare function SessionProvider(props: { realm: string }): null;",
    "node_modules/icons/package.json": `{ "name": "icons", "types": "index.d.ts" }`,
    "node_modules/icons/index.d.ts": "export declare function Menu(): null;",
    "ui/menu.tsx": "export function DropdownMenu() {}\nexport function DropdownMenuItem() {}",
    "aside.tsx": "export function Aside() {}\nAside.Provider = function AsideProvider() {};",
    "cart/provider.tsx": "export function CartProvider({ limit }: { limit: number }) {}",
    "org.jsx": `import { createContext, useContext } from "react";
const Org = createContext(null);
export function OrgProvider({ children }) { return <Org.Provider value={{}}>{children}</Org.Provider>; }
export function useOrg() {
  const org = useContext(Org);
  if (!org) throw new Error("no organisation");
  const items = org.items;
  return items.map((item) => {
    if (!item.id) throw new Error("no organisation"); });
}`,
    "Subject.tsx": `import { Menu } from "icons";\nimport { useSession } from "auth";\nimport { DropdownMenuItem } from "./ui/menu";`,
  });
  const file = path.join(root, "Subject.tsx");
  const input = { file, exportName: "Subject", project: findProject(file), libraries: [], providers: [] };

  it.each([
    ["DropdownMenu", "`MenuItem` must be used within `Menu`", /ui\/menu\.tsx"/, `{ "open": true }`],
    [
      "SessionProvider",
      "Cannot destructure property 'data' of 'useSession$1(...)' as it is null.",
      /from "auth"/,
      "realm",
    ],
    ["CartProvider", "useCart must be used inside a CartProvider.", /cart\/provider\.tsx"/, `{ "limit": 20 }`],
    [
      "Aside.Provider",
      "useAside must be used within an AsideProvider",
      /{ Aside as __Aside } .*aside\.tsx"/,
      "(__Aside.Provider, {",
    ],
  ])("finds %s as the parent an error asks for", (from, message, imports, props) => {
    const provider = ownProvider(message, input)!;
    expect(provider).toMatchObject({
      from,
      imports: expect.stringMatching(imports),
      wrap: expect.stringContaining(props),
    });
    expect(ownProvider(message, { ...input, providers: [provider] })).toBeUndefined();
  });

  it("is found through the hook that throws, whatever its message says", () => {
    const at = { file: path.join(root, "org.jsx"), line: 6 };
    expect(ownProvider("no organisation", input, at)).toMatchObject({ from: "OrgProvider" });
    expect(ownProvider("no organisation", input, { ...at, line: 9 })).toBeUndefined();
  });

  it("is left alone when the project has no such parent", () => {
    expect(ownProvider("`TabsTrigger` must be used within `Tabs`", input)).toBeUndefined();
  });
});

describe("what to do about a missing provider", () => {
  const root = tempDir({
    "package.json": `{ "dependencies": { "react-router": "*" } }`,
    "tsconfig.json": "{}",
    "node_modules/react-redux/package.json": `{ "name": "react-redux", "types": "index.d.ts" }`,
    "node_modules/react-redux/index.d.ts":
      "export declare function useSelector(): any;\nexport declare function Provider(props: { store: object }): null;",
    "src/theme.ts": "export const ThemeContext = createContext(null);\nexport const themeKey = Symbol();",
    "src/Card.tsx": `import { useContext } from "react";
import { useSelector } from "react-redux";
import { ThemeContext, themeKey } from "./theme";
const { color } = useContext(ThemeContext);
const user = useSelector();
const { rows } = useLoaderData();
const theme = inject(themeKey);
const width = theme.width;
const translate = useContext(ThemeContext);
translate("hello");`,
  });
  const file = path.join(root, "src/Card.tsx");
  const input = { file, exportName: "Card", project: findProject(file), libraries: [], providers: [] };
  const inVue = { ...input, project: { ...input.project, framework: "vue" as const } };

  it.each([
    [
      "a context",
      input,
      "Cannot destructure property 'color' of 'import_react.useContext(...)' as it is null.",
      4,
      [
        "ThemeContext of src/theme.ts",
        `import { ThemeContext } from "./src/theme";`,
        "<ThemeContext.Provider value={{ color: FILL_IN }}>{children}</ThemeContext.Provider>",
      ],
    ],
    [
      "a library",
      input,
      "Cannot destructure property 'store' of 'useReduxContext$1(...)' as it is null.",
      5,
      [`import { Provider } from "react-redux";`, "<Provider {...FILL_IN}>{children}</Provider>"],
    ],
    [
      "a route's loader",
      input,
      "Cannot destructure property 'rows' of 'useLoaderData(...)' as it is undefined.",
      6,
      ["the data of its route's loader", "whose loader returns real data"],
    ],
    ["a context that is called", input, "t is not a function", 10, ["<ThemeContext.Provider value={FILL_IN}>"]],
    ["a global that nothing defines", input, "storage is not defined", 1, ["with globalThis.storage = FILL_IN;"]],
    [
      "an injection key",
      inVue,
      "Cannot read properties of undefined (reading 'width')",
      8,
      [`import { themeKey } from "./src/theme";`, "(app) => app.provide(themeKey, { width: FILL_IN });"],
    ],
  ])("prints the setup for %s", (_, given, message, line, parts) => {
    const text = explainError(message, given, { file, line });
    for (const part of parts) expect(text).toContain(part);
  });
});

describe("what is added when an error asks for a library", () => {
  const root = tempDir({
    "package.json": "{}",
    "tsconfig.json": "{}",
    "node_modules/next-intl/package.json": "{}",
    "node_modules/react-router/package.json": "{}",
    "node_modules/@tanstack/react-router/package.json": "{}",
    "messages/en.json": `{ "Cart": { "title": "YOUR PATH" } }`,
    "Chart.ts": "export function Chart() {}",
    "Card.tsx": `import Chart from "./Chart";\nconst route = getRouteApi("/posts/$postId");`,
  });
  const file = path.join(root, "Card.tsx");
  const input = { file, exportName: "Card", project: findProject(file), libraries: [], providers: [] };

  it.each([
    ["the app's texts", "No intl context found", `messages: {"Cart":{"title":"YOUR PATH"}}`, undefined],
    ["loader data", "useLoaderData must be used within a data router.", `__any("loader")`, "your loader's data"],
    ["the route the component names", "Invariant failed", `path: "/posts/$postId"`, "your loader's data"],
  ])("comes with %s", (_, message, part, without) => {
    const [provider] = addKnownProvider(message, input)!;
    expect(provider!.wrap).toContain(part);
    expect(provider!.without).toBe(without);
  });

  it.each([
    ["the project has the two packages", ["i18next", "react-i18next"], 1],
    ["only next-i18next itself can reach them", [], 0],
  ])("comes for next-i18next when %s", (_, installed, count) => {
    const packages = installed.map((name) => [`node_modules/${name}/package.json`, "{}"]);
    const app = tempDir({
      "package.json": `{ "dependencies": { "next-i18next": "*" } }`,
      ...Object.fromEntries(packages),
    });
    expect(outerProviders({ ...input, project: findProject(path.join(app, "Card.tsx")) })).toHaveLength(count);
  });

  it("names the import that leaves an element undefined", () => {
    expect(explainError("Element type is invalid: got: undefined.", input)).toMatch(/^Line 1 .*"\.\/Chart"/);
  });
});

it("gives a Vue route the parameters that the app's routes name", () => {
  const root = tempDir({
    "package.json": JSON.stringify({ dependencies: { vue: "*" } }),
    "node_modules/vue-router/package.json": "{}",
    "src/router/index.ts": `export const routes = [{ path: "/u/:user/:slug(.*)?" }, { path: "/about", name: "a:b" }];`,
    "src/pages/[id].vue": "",
  });
  const file = path.join(root, "src/pages/[id].vue");
  const given = { file, exportName: "default", project: findProject(file), libraries: [], providers: [] };
  const [router] = allProviders(given);
  expect(router!.wrap).toContain(`params: { ...{"id":"1","user":"1","slug":"1"}, `);
});

describe("the next step for a component that fails", () => {
  const root = tempDir({
    "package.json": "{}",
    "120fps.setup.tsx": "",
    "Nav.tsx": "const routes = [];\n\n\n\n\n\nroutes[0].items.map(String);\nexport default ({ logo }) => logo.src;",
  });
  const file = path.join(root, "Nav.tsx");
  const setup = path.join(root, "120fps.setup.tsx");
  const input = { file, project: findProject(file), setup, libraries: [], providers: [] };
  const loader = new Loader(null!, { props: [["logo", "1"]] } as never, { file: "Nav.tsx" } as never);
  const explain = (at: { file: string; line: number }) =>
    (loader as unknown as { explain(...given: unknown[]): UserError }).explain(input, { message: "broken" }, at);

  it.each([
    ["the setup file that throws", { file: setup, line: 1 }, /^120fps\.setup\.tsx itself throws/],
    ["no prop near the line", { file, line: 7 }, /^No prop is used there/],
    ["a prop on the line", { file, line: 8 }, /^Give it real props .*--init/],
  ])("follows from %s", (_, at, fix) => {
    expect(explain(at).details).toMatchObject({ kind: "render", fix: expect.stringMatching(fix) });
  });

  it("names the setup file that a Vue project needs", () => {
    const project = { ...input.project, framework: "vue" };
    const given = [{ ...input, setup: undefined, project }, { message: "broken" }, { file, line: 7 }];
    const { details } = (loader as unknown as { explain(...given: unknown[]): UserError }).explain(...given);
    expect(details.fix).toContain("in 120fps.setup.ts next to");
  });

  it.each([
    [
      "a page for the outlet",
      "export default () => <main><Outlet /></main>;",
      /^It only shows the page of a route.* 120fps .*src\/pages\/Home\.tsx$/,
    ],
    [
      "the redirect and its condition",
      `export default () => {\n  if (!user) {\n    return <Navigate to="/" />;\n  }\n};`,
      /^It renders nothing, and line 3 leads to another page if !user\./,
    ],
    ["the props of any other", "export default () => null;", /^It renders nothing on its own\./],
    [
      "no redirect that waits for a click",
      `export default function Bar() {\n  const pay = () => router.push("/pay");\n  return <Cart onPay={pay} onClose={() => navigate("/")} />;\n}`,
      /^It renders nothing on its own\./,
    ],
    [
      "a redirect that an effect calls",
      `export default function Guard() {\n  useEffect(() => {\n    const leave = async () => router.push("/");\n    leave();\n  }, []);\n}`,
      /^It renders nothing, and line 3 leads to another page\./,
    ],
  ])("names %s when nothing shows", (_, source, message) => {
    const root = tempDir({ "package.json": "{}", "src/App.tsx": source, "src/pages/Home.tsx": "" });
    const file = path.join(root, "src/App.tsx");
    const empty = new Loader(null!, { props: [] } as never, { file: "src/App.tsx" } as never);
    const given = { ...input, file, setup: undefined, project: findProject(file) };
    expect((empty as unknown as { explain(input: object): UserError }).explain(given).message).toMatch(message);
  });

  it("finds the redirect of a Vue file in its script only", () => {
    const source = `<template>\n  <Cart @pay="router.push('/pay')" />\n</template>\n<script setup>\nfunction pay() { router.push("/pay"); }\nonMounted(() => router.replace("/"));\n</script>`;
    const root = tempDir({ "package.json": "{}", "src/App.vue": source });
    const file = path.join(root, "src/App.vue");
    const empty = new Loader(null!, { props: [] } as never, { file: "src/App.vue" } as never);
    const given = { ...input, file, setup: undefined, project: findProject(file) };
    expect((empty as unknown as { explain(input: object): UserError }).explain(given).message).toMatch(
      / line 6 leads /,
    );
  });

  it("does not put the measured component's own providers around it", async () => {
    const root = tempDir({
      "package.json": "{}",
      "src/index.jsx": `import { Provider } from "ui"; import App from "./App"; render(<Provider><App /></Provider>);`,
      "src/App.jsx": `import { Router } from "ui"; export default () => <Router><Page /></Router>;`,
    });
    const file = path.join(root, "src/App.jsx");
    const shells: string[][] = [];
    const open = async ({ shell }: BundleInput): Promise<never> => {
      shells.push([...(shell?.keys() ?? [])]);
      throw new UserError("stop");
    };
    const loader = new Loader(open, { props: [] } as never, {} as never);
    await loader.load({ ...input, file, setup: undefined, project: findProject(file) } as never).catch(() => {});
    expect(shells).toEqual([[path.join(root, "src/index.jsx")], []]);
  });

  it("sends Nuxt users to its generator for a component it does not know", () => {
    const notes: string[] = [];
    const loader = new Loader(null!, null!, { notes } as never) as any;
    const project = { framework: "vue", dependencies: { nuxt: "*" } };
    loader.reportUnregistered({ nodes: 9, unknown: ["ExtraCard"] }, { ...input, project });
    expect(notes).toEqual([
      "Not registered, so only empty tags: ExtraCard. Nuxt finds components when it prepares. Run: npx nuxi prepare",
    ]);
  });
});

it.each([
  ["@clerk/nextjs", "useUser"],
  ["@inertiajs/react", "usePage"],
])("stands in for the session of %s, keeping the rest of the package", async (name, hook) => {
  const notes: string[] = [];
  const root = tempDir({ "package.json": JSON.stringify({ dependencies: { [name]: "*" } }) });
  const plugin = shimPlugin(findProject(path.join(root, "Card.jsx")), notes);
  const { resolveId, load } = plugin as unknown as Record<"resolveId" | "load", (...args: string[]) => unknown>;
  expect(await resolveId(name)).toBe(`\0${name}`);
  expect(await resolveId(name, `\0${name}`)).toBeNull();
  expect(load(`\0${name}`)).toContain(`export const ${hook} = `);
  expect(notes).toEqual([`The signed-in user and page data of ${name} are made up.`]);
});

it("knows which theme it cannot take along", () => {
  const root = tempDir({
    "package.json": "{}",
    "src/main.jsx": `import { StoreProvider, ThemeProvider, store } from "ui";
export default function App({ brand }) {
  return <StoreProvider store={store}><ThemeProvider theme={brand}><Page /></ThemeProvider></StoreProvider>;
}`,
  });
  const { shell, themes } = findAppShell(findProject(path.join(root, "src/main.jsx")));
  expect([...shell!.values()].join()).toContain("<StoreProvider store={store}>{children}</StoreProvider>");
  expect([...themes].map(([theme, isInShell]) => [theme.tagName.getText(), isInShell])).toEqual([
    ["ThemeProvider", false],
  ]);
});

it("takes the providers of the second of two branches, which is the usual case", () => {
  const root = tempDir({
    "package.json": "{}",
    "src/main.jsx": `import { ThemeProvider, CacheProvider, CssBaseline, themes, useDirection } from "ui";
export default function App() {
  const isRtl = useDirection() === "rtl";
  return isRtl ? <CacheProvider><ThemeProvider theme={themes.rtl}><CssBaseline /><Page /></ThemeProvider></CacheProvider> : <ThemeProvider theme={themes.ltr}><CssBaseline /><Page /></ThemeProvider>;
}`,
  });
  const [shell] = findAppShell(findProject(path.join(root, "src/main.jsx"))).shell!.values();
  expect(shell).toContain("return <><ThemeProvider theme={themes.ltr}><CssBaseline />{children}</ThemeProvider></>;");
});

it("takes along the styles an app renders as an element", () => {
  const root = tempDir({
    "package.json": "{}",
    "src/main.jsx": `import { ThemeProvider, CssBaseline, theme } from "ui";
export default () => <ThemeProvider theme={theme}><CssBaseline /><Page /></ThemeProvider>;`,
  });
  const [shell] = findAppShell(findProject(path.join(root, "src/main.jsx"))).shell!.values();
  expect(shell).toContain("<ThemeProvider theme={theme}><CssBaseline />{children}</ThemeProvider>");
});

it("leaves out global styles that may read a theme it cannot take along", () => {
  const root = tempDir({
    "package.json": "{}",
    "src/main.jsx": `import { StoreProvider, ThemeProvider, GlobalStyle, store } from "ui";
export default ({ brand }) => <StoreProvider store={store}><ThemeProvider theme={brand}><GlobalStyle /><Page /></ThemeProvider></StoreProvider>;`,
  });
  const [shell] = findAppShell(findProject(path.join(root, "src/main.jsx"))).shell!.values();
  expect(shell).toContain("<StoreProvider store={store}>{children}</StoreProvider>");
});

it("takes along what a Vue app puts on every component", () => {
  const root = tempDir({
    "package.json": JSON.stringify({ dependencies: { vue: "*" } }),
    "src/main.js": `import { createApp } from "vue";
import { money } from "./money";
const app = createApp({});
app.config.globalProperties.$money = money;`,
    "src/money.js": "export const money = String;",
  });
  const [shell] = findAppShell(findProject(path.join(root, "src/main.js"))).shell!.values();
  expect(shell).toContain("app.config.globalProperties.$money = money;");
});

it("gives html and body what the layout writes on them, without what only the running app knows", () => {
  const root = tempDir({
    "package.json": "{}",
    "app/[lang]/layout.jsx": `const theme = "dark";
const cn = (...names) => names.join(" ");
export default async function Layout({ children, params, isOpen }) {
  const { lang } = await params;
  const font = "inter";
  const mode = useMode();
  const props = { "data-font": font, hidden: true };
  return (
    <html lang={lang} dir="ltr" {...props}>
      <body className={cn(theme, isOpen && "open", mode)} data-theme={theme + lang}>{children}</body>
    </html>
  );
}`,
  });
  expect(attributesFor(root, "src/Card.jsx")).toEqual({
    html: { dir: "ltr", "data-font": "inter" },
    body: { class: "dark" },
  });
});

it.each([
  ['cn("a", store.get("mode"), getTheme("dark-key", store))', "a"],
  ['["antialiased", isRtl && "rtl"].filter(Boolean).join(" ")', "antialiased"],
])("takes only classes from %s", (classes, expected) => {
  const root = tempDir({
    "package.json": "{}",
    "app/layout.jsx": `export default ({ store, isRtl }) => <html className={${classes}} />;`,
  });
  expect(attributesFor(root, "src/Card.jsx").html).toEqual({ class: expected });
});

it("takes the root layout around the component, else says which one it took", () => {
  const layout = (name: string) => `export default () => <html className="${name}" />;`;
  const root = tempDir({
    "package.json": "{}",
    "app/(a)/layout.jsx": layout("a"),
    "app/(b)/layout.jsx": layout("b"),
  });
  const notes: string[] = [];
  expect(attributesFor(root, "app/(b)/Card.jsx", notes).html).toEqual({ class: "b" });
  expect(notes).toEqual([]);
  expect(attributesFor(root, "src/Card.jsx", notes).html).toEqual({ class: "a" });
  expect(notes).toEqual(["Of 2 files that write <html> or <body>, app/(a)/layout.jsx is the one used here."]);
});

it("stands in for next/font with the family, the classes and the variable an app relies on", () => {
  const notes: string[] = [];
  const root = tempDir({ "package.json": JSON.stringify({ dependencies: { next: "*" } }) });
  const plugin = shimPlugin(findProject(path.join(root, "Card.jsx")), notes);
  const { load, transform, generateBundle } = plugin as unknown as Record<string, (...args: unknown[]) => any>;

  const layout = `import { Source_Sans_3 as Sans } from "next/font/google";
import localFont from "next/font/local";
localFont({ src: [{ path: "fonts/a.woff2" }] });`;
  const { code } = transform!(layout, "/app/layout.jsx");
  expect(code.split("\n")).toHaveLength(3);
  expect(code).toContain(`path: new URL("./fonts/a.woff2", import.meta.url).href`);
  expect(code).toContain(`const Sans = (options) => __googleFont(options, "Source_Sans_3");`);
  generateBundle!({}, {});
  expect(notes).toEqual([expect.stringContaining("show in a fallback font: Source Sans 3.")]);

  const rules: string[] = [];
  const document = { head: { append: (style: { textContent: string }) => rules.push(style.textContent) } };
  const source = load!("\0next/font/local").replace("export default", "return");
  const font = new Function("document", source)({ ...document, createElement: () => ({}) });
  const family = "__Source_Sans_3, sans-serif";
  expect(font({ variable: "--font-sans", weight: "700" }, "Source_Sans_3")).toEqual({
    className: "__font1",
    variable: "__font1_var",
    style: { fontFamily: family, fontWeight: 700 },
  });
  expect(rules).toEqual([`.__font1{font-family:${family};font-weight:700}.__font1_var{--font-sans:${family}}`]);
});

it("wraps like the root of a Vue app, without what its state decides", () => {
  const app = `<script setup>
import { computed } from "vue";
import zh from "ui/zh";
import Page from "./Page.vue";
import ThemeProvider from "./ThemeProvider.vue";
const size = computed(() => 1);
</script>
<template><div><ui-provider name="ep" :locale="zh" :size="size" :theme="{ token: { size: 1 } }"><ThemeProvider><Page /></ThemeProvider></ui-provider></div></template>`;
  expect(vueWrapper(app, process.cwd())).toBe(`<script setup lang="ts">
import zh from "ui/zh"
import ThemeProvider from "./ThemeProvider.vue"
</script>
<template><ui-provider name="ep" :locale="zh" :theme="{ token: { size: 1 } }"><ThemeProvider><slot /></ThemeProvider></ui-provider></template>`);
});

describe("what Nuxt generates", () => {
  const root = tempDir({
    "package.json": JSON.stringify({ dependencies: { nuxt: "*", "@nuxt/ui": "*" } }),
    "node_modules/@nuxtjs/i18n/package.json": "{}",
    "app/.nuxt/ui/button.ts": "",
    "app/.nuxt/tsconfig.json": `{ "compilerOptions": { "paths": { "#build/*": ["./*"] } } }`,
    "app/.nuxt/app.config.mjs": "",
    "app/composables/useMoney.ts": "export const useMoney = () => 1;\n",
    "app/.nuxt/imports.d.ts":
      "export { defineAppConfig, useThing } from '#app/nuxt';\nexport { cn } from '../utils/cn';\nexport { useI18n, useLocalePath } from '../../node_modules/@nuxtjs/i18n/dist/runtime/composables/index';\n",
    "app/.nuxt/components.d.ts": `export const Carousel: typeof import("../Carousel.vue")['default']\nexport const NuxtImg: typeof import("../../node_modules/@nuxt/image/dist/NuxtImg.vue")['default']\nexport const NuxtLayout: typeof import("../../node_modules/nuxt/dist/app/components/nuxt-layout.mjs")['default']\nexport const NuxtWelcome: typeof import("../../node_modules/nuxt/dist/app/components/welcome.vue")['default']\n`,
  });
  const [{ transform, ...modules }] = nuxtPlugin(findProject(path.join(root, "app/pages/index.vue")));
  const { resolveId, load } = modules as unknown as Record<"resolveId" | "load", (id: string) => unknown>;
  const context = {
    resolve: async (target: string, importer: string) =>
      target === "vue-i18n" ? importer : existsSync(`${target}.ts`) ? `${target}.ts` : null,
  };

  it.each([
    ["a template on disk", "#build/ui/button", path.join(root, "app/.nuxt/ui/button.ts")],
    ["a template kept in memory", "#build/fetch", "\0#app"],
    ["a part of Nuxt itself", "#app/composables/router", "\0#app"],
    ["a package", "vue", null],
    ["what a module brings along", "vue-i18n", path.join(root, "node_modules/@nuxtjs/i18n/package.json")],
  ])("resolves %s", async (_, id, expected) => {
    expect(await resolveId.call(context, id)).toBe(expected);
  });

  it("hands on the app's config", () => {
    const source = String(load("\0#app"));
    expect(source).toContain('import appConfig from "#build/app.config"');
    expect(source.match(/ defineAppConfig\b/g)).toHaveLength(1);
    expect(source).toContain("export const useThing = ");
    // The colors that the app config picks for Nuxt UI, which its plugin would add.
    expect(source).toContain("export const addColors = ");
  });

  it("shows what is inside a component it has no stand-in for", () => {
    const [, NuxtLayout] = /export const NuxtLayout = (.*);/.exec(String(load("\0#app")))!;
    const render = new Function(`return ${NuxtLayout}`)();
    expect(render({}, { slots: { default: () => "the page" } })).toBe("the page");
    expect(render()).toBeUndefined();
  });

  it.each([
    ["a function in a template", "_ctx.cn(a)", "__nuxt_cn(a)", "app/utils/cn"],
    ["a composable written since `nuxi prepare`", "useMoney()", "useMoney", "app/composables/useMoney.ts"],
    ["a component", '_resolveComponent("carousel")', "__nuxt_Carousel", "app/Carousel.vue"],
    ["one with the name of the file", '_resolveComponent("Carousel", true)', "__nuxt_Carousel", "app/Carousel.vue"],
    ["a composable of @nuxtjs/i18n, as a stand-in", "useLocalePath()", "useLocalePath", "#app"],
    ["the welcome page itself", '_resolveComponent("NuxtWelcome")', "__nuxt_NuxtWelcome", "components/welcome.vue"],
    ["an image of @nuxt/image, as a stand-in", '_resolveComponent("NuxtImg")', "__nuxt_NuxtImg", "#app"],
  ])("imports %s", (_, code, expected, from) => {
    const { handler } = transform as unknown as { handler: (code: string, id: string) => { code: string } };
    const result = handler(code, "/app/carousel.vue").code;
    expect(result).toContain(` ${expected}`);
    expect(result).toContain(`${from}";`);
  });
});

describe("the parent a Vue part asks for", () => {
  const root = tempDir({
    "package.json": JSON.stringify({ dependencies: { vue: "*" } }),
    "src/Part.vue": "",
    "src/layout/ThemeProvider.vue": "",
    "node_modules/reka-ui/package.json": `{ "exports": "./dist/index.js" }`,
  });
  const file = path.join(root, "src/Part.vue");
  const input = { file, project: findProject(file), exportName: "default", libraries: [], providers: [] };

  it.each([
    ["useTheme must be used within a ThemeProvider", "{ default as __ThemeProvider }", "src/layout/ThemeProvider.vue"],
    ["Component must be used within `TabsRoot`", "{ TabsRoot as __TabsRoot }", "reka-ui/dist/index.js"],
  ])("finds the parent for: %s", (message, names, from) => {
    const provider = ownProvider(message, input)!;
    expect(provider.imports).toContain(names);
    expect(provider.imports).toContain(`${from}"`);
    expect(ownProvider(message, { ...input, providers: [provider] })).toBeUndefined();
  });
});
