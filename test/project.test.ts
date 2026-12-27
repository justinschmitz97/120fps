import { mkdirSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import * as vite from "vite";
import { describe, expect, it } from "vitest";
import { environment, madeUpEnv, secretsAbove } from "../src/env.js";
import { commandIn } from "../src/command.js";
import { findAppShell } from "../src/app-shell.js";
import { findDocumentAttributes } from "../src/document.js";
import { findProject, findSetup, findSidecar } from "../src/project.js";
import { findGlobalImports } from "../src/global-styles.js";
import { findEntry, localImports, adviseAlternative as measureInstead } from "../src/entry.js";
import { checkInstalled, installing } from "../src/packages.js";
import { addKnownProvider, allProviders, outerProviders } from "../src/providers.js";
import { ownProvider } from "../src/missing-provider.js";
import { explainError } from "../src/provider-advice.js";
import { pathToFileURL } from "node:url";
import { routeOf } from "../src/shims.js";
import { nuxtStyleOptions } from "../src/nuxt.js";
import { loadPostcss, tailwindPlugin } from "../src/postcss.js";
import { writeSidecar } from "../src/sidecar.js";
import { write, tempDir } from "./files.js";

describe("finding the project of a file", () => {
  const manifest = (dependencies: Record<string, string>) => JSON.stringify({ dependencies });
  const repository = tempDir({
    ".git/HEAD": "ref: refs/heads/main\n",
    "package.json": manifest({}),
    "packages/web/package.json": manifest({ react: "*" }),
    "packages/admin/package.json": manifest({ vue: "*" }),
    "apps/shop/vite.config.ts": "export default {};\n",
    "120fps.setup.tsx": "",
  });

  it.each([
    ["a React package of a workspace", "packages/web/src/Table.tsx", "packages/web", "react"],
    ["a Vue package of a workspace", "packages/admin/src/Table.tsx", "packages/admin", "vue"],
    ["an app with a config but no package.json", "apps/shop/src/Table.tsx", "apps/shop", "react"],
    ["a .vue file in a package that does not list vue", "packages/web/src/Table.vue", "packages/web", "vue"],
  ])("handles %s", (_, file, root, framework) => {
    const project = findProject(path.join(repository, file));
    expect(project).toMatchObject({ root: path.join(repository, root), workspace: repository, framework });
    expect(findSetup(path.join(repository, file), project)).toBe(path.join(repository, "120fps.setup.tsx"));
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
    ".env":
      "TOKEN=abc123xyz\nMODE=production\nPORT=300000\nNEXT_PUBLIC_DIR=src/widgets\nDB_PASSWORD=zebra\nPOSTGRES_PASSWORD=postgres\nOWNER=hunterzebramarker\n",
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
    "zebra",
    "hunterzebramarker",
  ];
  const written = ["first%2Bline", "second%22line", 'second\\"line', "YWJjMTIzeHl6"];
  expect(secrets).toEqual(expect.arrayContaining([...plain, ...written]));
  expect(secrets.filter((secret) => /production|3000|your|widgets|postgres/.test(secret))).toEqual([]);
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

it("asks for Docusaurus, whose files every build needs, when package.json has it", () => {
  const root = tempDir({ "package.json": '{ "dependencies": { "react": "*", "@docusaurus/core": "3" } }' });
  expect(() => checkInstalled(findProject(path.join(root, "Go.tsx")))).toThrow(
    expect.objectContaining({
      message: "@docusaurus/core is not installed in this project.",
      details: { kind: "setup", fix: "Run: pnpm install" },
    }),
  );
});

describe("telling which library a file is written for", () => {
  const app = tempDir({
    "package.json": JSON.stringify({ dependencies: { react: "*", preact: "*" } }),
    "Default.tsx": "// moved over from vue\nexport default () => <p />;",
    "Preact.tsx": `import { useState } from "preact/hooks";`,
    "Pragma.tsx": "/** @jsxImportSource preact */",
    "old/package.json": JSON.stringify({ dependencies: { preact: "*" } }),
    "old/Card.jsx": "",
    "old/Alias.tsx": `import { useState } from "react";`,
  });

  it.each([
    ["Default.tsx", false],
    ["Preact.tsx", true],
    ["Pragma.tsx", true],
    ["old/Card.jsx", true],
    ["old/Alias.tsx", true],
  ])("takes %s for Preact: %s", (file, isPreact) => {
    expect(findProject(path.join(app, file))).toMatchObject({ framework: "react", isPreact });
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
function attributesFrom(source: string, __fps = { notes: [] as string[] }) {
  const set: Record<string, Record<string, string>> = { html: {}, body: {} };
  const document = {
    querySelector: (tag: string) => ({
      setAttribute: (name: string, value: string) => (set[tag]![name] = value),
    }),
  };
  new Function("document", "__fps", source)(document, __fps);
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

  it("stands in for what React 16 does not have yet", async () => {
    const root = tempDir({
      "package.json": react(),
      "node_modules/react-dom/package.json": "{}",
      "node_modules/react-dom/index.js": `export default { render: () => "by React 16" };`,
      "src/Card.jsx": `export default () => <p />;`,
    });
    expect(await scriptOf(root, "src/Card.jsx")).toContain("by React 16");
  });

  it("compiles with the Vue that pnpm hides from a Nuxt project's root", async () => {
    const compiler = JSON.stringify(createRequire(import.meta.url).resolve("vue/compiler-sfc"));
    const root = tempDir({
      "package.json": JSON.stringify({ dependencies: { vue: "*" } }),
      "node_modules/.pnpm/node_modules/vue/package.json": '{ "version": "3.5.0" }',
      // Says who compiled; the Vue above the root would leave the template as it is.
      "node_modules/.pnpm/node_modules/vue/compiler-sfc.js": `const vue = require(${compiler}); module.exports = { ...vue, parse: (source, options) => vue.parse(source.replace("by the root", "by the project"), options) };`,
      "src/Card.vue": "<template><p>compiled by the root</p></template>",
    });
    expect(await scriptOf(root, "src/Card.vue")).toContain("compiled by the project");
  });

  it("gives a Nuxt app with @nuxtjs/tailwindcss the sheet and the plugin that the module adds", async () => {
    const root = tempDir({
      "package.json": JSON.stringify({ dependencies: { vue: "*" } }),
      "node_modules/@nuxtjs/tailwindcss/package.json": "{}",
      "node_modules/tailwindcss/package.json": '{ "version": "3.4.0", "main": "plugin.js" }',
      "node_modules/tailwindcss/tailwind.css": "@tailwind utilities;",
      "node_modules/tailwindcss/loadConfig.js": "module.exports = require;",
      "node_modules/tailwindcss/plugin.js": `module.exports = ({ theme }) => ({ postcssPlugin: "tw", AtRule: { tailwind: (rule) => rule.replaceWith({ selector: "." + theme, nodes: [] }) } });`,
      "tailwind.config.js": `module.exports = { theme: "by-the-config" };`,
      "src/Card.vue": "<template><p>card</p></template>",
    });
    const { assets } = await build(root, "src/Card.vue");
    expect([...assets].find(([name]) => name.endsWith(".css"))?.[1]).toContain(".by-the-config");
  });

  it("hands Sass and Less what nuxt.config writes for them", async () => {
    const root = tempDir({
      "package.json": JSON.stringify({ dependencies: { vue: "*" } }),
      "nuxt.config.ts": `export default defineNuxtConfig({ vite: { css: { preprocessorOptions: { scss: { additionalData: "$brand: red;" } } } } });`,
    });
    const options = await nuxtStyleOptions(vite, findProject(path.join(root, "Card.vue")), []);
    expect(options).toEqual({ preprocessorOptions: { scss: { additionalData: "$brand: red;" } } });
  });

  it.each([
    [
      "the Sass variable that nothing defines",
      `throw new Error("Undefined variable.\\n  ╷\\n3 │   color: $brand;\\n  │          ^^^^^^\\n  ╵")`,
      { message: "Build failed: Sass does not know $brand.", fix: expect.stringContaining("additionalData") },
    ],
    [
      "the package to install",
      `throw new Error('postcss plugin "nope" from postcss.config.js is not installed')`,
      { message: expect.stringContaining("is not installed"), fix: expect.stringMatching(/ add nope$/) },
    ],
  ])("names %s when a stylesheet does not compile", async (_, thrown, expected) => {
    const root = tempDir({
      "package.json": react(),
      "postcss.config.mjs": `export default { plugins: [{ postcssPlugin: "strict", Once() { ${thrown}; } }] };`,
      "src/index.css": ".a {}\n",
      "src/main.jsx": `import "./index.css";`,
      "index.html": `<script type="module" src="/src/main.jsx"></script>`,
      "src/Card.jsx": `export default () => <p />;`,
    });
    const error = await build(root, "src/Card.jsx").then(
      () => undefined,
      (failure: { message: string; details: { fix?: string } }) => failure,
    );
    expect({ message: error?.message, fix: error?.details.fix }).toEqual(expected);
  });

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

  it("gives an image as the object Astro does", async () => {
    const root = tempDir({
      "package.json": react({ astro: "*" }),
      "src/a.png": "png",
      "src/Card.jsx": `import a from "./a.png"; export default () => <p title={a.src} />;`,
    });
    expect(await scriptOf(root, "src/Card.jsx")).toMatch(/src: a_default/);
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

  it("does not measure what is made for phones", async () => {
    const root = tempDir({
      "package.json": react(),
      "src/Phone.jsx": `import { View } from "react-native"; export default () => <View />;`,
    });
    await expect(build(root, "src/Phone.jsx")).rejects.toThrow("Phone.jsx uses React Native");
  });

  it("takes the react-dom that fits the React of a package that lists none", async () => {
    const version = (version: string) => JSON.stringify({ version });
    const root = tempDir({
      ".git/HEAD": "",
      "package.json": "{}",
      "node_modules/react-dom/package.json": version("18.0.0"),
      "node_modules/react-dom/index.js": `export default "the one of the other app";`,
      "apps/web/node_modules/react/package.json": version("19.0.0"),
      "apps/web/node_modules/react-dom/package.json": version("19.0.0"),
      "apps/web/node_modules/react-dom/index.js": `export const flushSync = "the one that fits";`,
      "apps/web/node_modules/react-dom/client.js": "export const createRoot = 1;",
      "packages/ui/package.json": react(),
      "packages/ui/node_modules/react/package.json": version("19.0.0"),
      "packages/ui/node_modules/react/index.js": "export const createElement = 1;",
      "packages/ui/node_modules/react/jsx-runtime.js": "export const jsx = 1;",
      "packages/ui/Card.jsx": "export default () => <p />;",
    });
    expect(await scriptOf(root, "packages/ui/Card.jsx")).toContain("the one that fits");
  });

  it.each([
    ["app.json", `{ "expo": { "experiments": { "reactCompiler": true } } }`, true],
    ["babel.config.mjs", `export default { plugins: ["babel-plugin-react-compiler"] };`, true],
    ["babel.config.js", `module.exports = { presets: [] };`, false],
  ])("runs the React Compiler only if the project does: %s", async (name, config, isCompiled) => {
    const root = tempDir({
      "package.json": react({ "babel-plugin-react-compiler": "*" }),
      "node_modules/babel-plugin-react-compiler/package.json": "{}",
      "node_modules/@babel/core/package.json": `{ "main": "index.js" }`,
      "node_modules/@babel/core/index.js": `exports.transformAsync = async (code) => ({ code: code + "\\nconsole.log('compiled');" });`,
      [name]: config,
      "src/Card.jsx": `export default () => <p />;`,
    });
    expect((await scriptOf(root, "src/Card.jsx")).includes("compiled")).toBe(isCompiled);
  });

  it("takes the classes of index.html and names the stylesheets it links from elsewhere", async () => {
    const root = tempDir({
      "package.json": react(),
      "index.html": `<html lang=de class="<%= theme %>"><head><link rel="stylesheet" href="//fonts.test/a.css?v=1"><link rel="preconnect" href="https://fonts.googleapis.com">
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

  it("applies next.config, starts no build from it, and names what of it Vite cannot do", async () => {
    const root = tempDir({
      "node_modules/webpack/package.json": `{ "main": "lib/index.js" }`,
      "node_modules/webpack/lib/index.js": `exports.Compiler = class { run() { globalThis.timesRead = "built"; } };`,
      "package.json": react({ next: "*", "babel-plugin-react-compiler": "*" }),
      ".env": "ONLY_IN_DOTENV=from-dotenv\nBUN_PUBLIC_A=from-bun\n",
      // Left from before the move to Next.js.
      "index.html": `<html><link rel="stylesheet" href="https://fonts.test/a.css"></html>`,
      "next.config.mjs": `import webpack from "webpack";
        console.log("printed by the config");
        globalThis.timesRead = (globalThis.timesRead ?? 0) + 1;
        process.env.NEXT_PUBLIC_VERSION = "version from the config";
        export default (phase, { defaultConfig }) => ({
          ...defaultConfig,
          env: { FROM_CONFIG: phase + " " + process.env.ONLY_IN_DOTENV },
          basePath: "/docs",
          turbopack: { resolveAlias: { "turbo-alias": "./src/turbo.js" } },
          webpack(config) {
            new webpack.Compiler().run();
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
    ["next.config.ts", "lacks a package", `import "@/lib";`, /^next\.config\.ts .*Cannot find package '@\/lib'$/],
    ["vite.config.js", "ends the process", "process.exit(1);", /^vite\.config\.js .*It calls process\.exit\(1\)\.$/],
  ])("builds without a %s that %s, and says so", async (name, _, code, note) => {
    const files = { [name]: code, "src/Card.jsx": `export default () => <p />;` };
    const root = tempDir({ "package.json": `{ "type": "module", "dependencies": { "react": "*" } }`, ...files });
    const { exit } = process;
    expect((await build(root, "src/Card.jsx")).notes).toEqual([expect.stringMatching(note)]);
    expect(process.exit).toBe(exit);
  });

  it("reads a next.config in CommonJS, with what it requires", async () => {
    const root = tempDir({
      "package.json": react(),
      "node_modules/wrap/package.json": "{}",
      "node_modules/wrap/index.js":
        "module.exports = (config) => ({ ...config, images: {}, compiler: { emotion: true } });",
      "next.config.js": `module.exports = require("wrap")({ env: { DIR: require("path").basename(__dirname) } });`,
      "src/Card.jsx": `export default () => <p>{process.env.DIR}</p>;`,
    });
    const { assets, notes } = await build(root, "src/Card.jsx");
    expect(String(assets.get("/entry.js"))).toContain(path.basename(root));
    expect(notes).toEqual(["Built without emotion of next.config.js."]);
  });

  it("reads what Parcel, webpack and Rsbuild put into the code, and names what it leaves out", async () => {
    const root = tempDir({
      "package.json": JSON.stringify({
        dependencies: { react: "*" },
        alias: { "parcel-alias": "./src/target.js" },
        babel: { plugins: ["macros"] },
      }),
      "webpack.config.js": `module.exports = (env, { mode }) => ({
        module: { rules: [{ use: ["babel-loader", "yaml-loader"] }] },
        resolve: { alias: { target$: "./src/exact.js" } },
        source: { define: { __RSBUILD__: '"by rsbuild"' } },
        tools: { swc: {} },
        plugins: [
          { definitions: { "process.env": { MODE: JSON.stringify("mode " + mode) }, SUM: "1 + 1" } },
          { keys: ["NODE_ENV", "FROM_PLUGIN"], defaultValues: { NODE_ENV: "development", FROM_PLUGIN: "by default" } },
        ],
      });`,
      "src/target.js": `export default "by parcel";`,
      "src/exact.js": `export default "by exact name";`,
      "src/Card.jsx": `import a from "parcel-alias"; import b from "target";
        export default () => <p>{a}{b}{__RSBUILD__}{process.env.MODE}{process.env.FROM_PLUGIN}</p>;`,
    });
    const built = await build(root, "src/Card.jsx");
    const script = String(built.assets.get("/entry.js"));
    const given = ["by parcel", "by exact name", "by rsbuild", "mode production", "by default"];
    for (const text of given) expect(script).toContain(text);
    expect(built.notes).toEqual([
      "Built without babel.plugins of package.json.",
      "Built without yaml-loader, tools.swc, SUM of webpack.config.js.",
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
      "node_modules/@acme/ui/src/styles.scss": `.from-source { color: red }`,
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
    const broken = tempDir({ "package.json": react(), "postcss.config.mjs": `throw new Error("no colors");` });
    await expect(loadPostcss(findProject(path.join(broken, "Card.jsx")))).rejects.toThrow(
      "postcss.config.mjs fails: no colors",
    );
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
    "packages/new/package.json": JSON.stringify({ name: "@acme/new" }),
    "packages/moved/package.json": "{}",
    "app/utils/a.js": "",
  });
  mkdirSync(path.join(root, "node_modules/@acme"), { recursive: true });
  for (const name of ["lib", "moved"])
    symlinkSync(path.join(root, "packages", name), path.join(root, "node_modules/@acme", name), "junction");
  renameSync(path.join(root, "packages/moved"), path.join(root, "elsewhere"));

  it.each([
    ["one that package.json does not list", "date-fns/format", "Run: pnpm add date-fns"],
    ["one that package.json lists", "@acme/listed/x", "Run: pnpm install"],
    ["an alias", "@/date", undefined],
    ["a sibling that nothing links to", "@acme/new", "List packages/new in package.json, then run: pnpm install"],
    ["a sibling whose folder is gone", "@acme/moved", "Restore packages/moved, its folder."],
    [
      "a folder of the project",
      "utils/a",
      `Map your folder in tsconfig.json, under compilerOptions.paths: "utils/*": ["./app/utils/*"]`,
    ],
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
    ["the default export by that name", "default", "stories", "data-table.stories.tsx"],
    ["another export without any", "Row", "stories", undefined],
  ] as const)("for %s", (_, exportName, kind, expected) => {
    const found = findSidecar(path.join(directory, "data-table.tsx"), kind, exportName);
    expect(found && path.basename(found)).toBe(expected);
  });
});

it.each([
  ["app/blog/[slug]/Post.tsx", "/blog/1"],
  ["app/(shop)/Cart.tsx", "/"],
  ["app/[locale]/Nav.tsx", "/en"],
  ["pages/users/[id].tsx", "/users/1"],
  ["components/Card.tsx", "/"],
])("knows the route of %s", (file, address) => {
  const root = tempDir({
    "app/blog/[slug]/page.tsx": "",
    "pages/users/[id].tsx": "",
    "app/docs/[[...path]]/page.tsx": "",
    "app/[locale]/page.tsx": "",
  });
  const params = { slug: "1", id: "1", path: ["1"], locale: "en" };
  expect(routeOf(path.join(root, file), root)).toEqual({ path: address, params });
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
    ".env.development": "NEXT_PUBLIC_SET=development\nNEXT_PUBLIC_GAP=development\nPRIVATE=hidden\n",
    ".env.example":
      "NEXT_PUBLIC_SET=example\nNEXT_PUBLIC_GAP=example\nSERVER_SECRET=example\nVITE_GAP=example\nEMPTY=\n",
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
    const { processEnv, inlined, notes } = environment(vite, project, {});
    // Not `toEqual`: the machine may have public variables of its own.
    expect(processEnv).toMatchObject({ NEXT_PUBLIC_SET: "real", NEXT_PUBLIC_GAP: "development", VITE_GAP: "example" });
    expect(notes[0]).toBe("Only .env.development sets NEXT_PUBLIC_GAP, so its values were taken.");
    expect(Object.keys(processEnv)).not.toContain("SERVER_SECRET");
    expect(Object.keys(processEnv)).not.toContain("PRIVATE");
    expect(Object.keys(processEnv)).not.toContain("EMPTY");
    expect(inlined).toEqual({ "import.meta.env.VITE_GAP": '"example"' });
    const retried = environment(vite, project, {}, { SERVER_SECRET: "made-up" });
    expect(retried.processEnv.SERVER_SECRET).toBe("made-up");
    const parcel = environment(vite, { ...project, dependencies: { parcel: "*" } }, {});
    expect(parcel.inlined).toMatchObject({ "process.env.SERVER_SECRET": '"hidden"' });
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
export const useOrg = () => {
  const org = useContext(Org);
  if (!org) throw new Error("no organisation");
  const items = org.items;
  return items.map((item) => {
    if (!item.id) throw new Error("no organisation"); });
}`,
    "node_modules/hooks/package.json": `{ "name": "hooks", "types": "index.d.ts" }`,
    "node_modules/hooks/index.d.ts": "export declare function useState(): any;\nexport type Provider = object;",
    "shop.tsx": `import { useState } from "hooks";
const Shop = createContext(null);
export function ShopProvider({ children }) { useState(); return <Shop value={{}}>{children}</Shop>; }
export const useShop = () => {
  const shop = useContext(Shop);
  if (!shop) throw new Error("no shop");
};
export function Sign() { useState(); const shop = useContext(Shop); if (!shop) throw new Error("no shop"); }`,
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
    const shop = path.join(root, "shop.tsx");
    expect(ownProvider("no shop", input, { file: shop, line: 6 })).toMatchObject({ from: "ShopProvider" });
    // The `Provider` beside `useState` is only a type.
    expect(ownProvider("no shop", input, { file: shop, line: 8 })).toBeUndefined();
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
    ["loader data", "useLoaderData must be used within a data router.", `data = any("loader")`, "your loader's data"],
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

it("says which attribute of <html> it could not work out in the page", () => {
  const root = tempDir({
    "package.json": "{}",
    "app/layout.jsx": `export default () => {
  const mode = document.cookie.match(/mode=(\\w+)/)[1];
  return <html className={mode} />;
};`,
  });
  const file = path.join(root, "src/Card.jsx");
  const page = { notes: [] as string[] };
  attributesFrom(findDocumentAttributes(findProject(file), [], file)!.source, page);
  expect(page.notes).toEqual([
    expect.stringMatching(/^Measured without what app\/layout\.jsx writes on <html> as className, .*\.setup\.tsx\. /),
  ]);
});

it.each([
  ["", false],
  [' locale="de"', true],
])("takes next-intl's provider from the layout only with its locale: <NextIntlClientProvider%s>", (locale, isTaken) => {
  const root = tempDir({
    "package.json": `{ "dependencies": { "next": "*", "react": "*" } }`,
    "app/layout.jsx": `import { NextIntlClientProvider } from "next-intl";
import { ThemeProvider } from "./theme";
export default ({ children }) => <NextIntlClientProvider${locale}><ThemeProvider>{children}</ThemeProvider></NextIntlClientProvider>;`,
  });
  const [source] = findAppShell(findProject(path.join(root, "src/Card.jsx"))).shell!.values();
  expect([source!.includes("<ThemeProvider>"), source!.includes("<NextIntl")]).toEqual([true, isTaken]);
});

it("sets up each plugin of a Vue app on its own, and keeps the condition around one", () => {
  const root = tempDir({
    "package.json": `{ "dependencies": { "vue": "*" } }`,
    "index.html": '<script type="module" src="/src/main.js"></script>',
    "src/main.js": `import { createApp } from "vue";
import { broken, texts, tracking } from "./plugins";
const app = createApp({});
app.use(broken);
if (window.tracked) {
  app.use(tracking);
}
app.use(texts);`,
  });
  const [source] = findAppShell(findProject(path.join(root, "src/Card.vue"))).shell!.values();
  const wrap = source!.split("export const __wrap =")[1]!;
  const used: string[] = [];
  const page = { notes: [] as string[] };
  const app = {
    use: (name: string) => {
      if (name === "broken") throw new Error("no id");
      used.push(name);
    },
  };
  const given = ["broken", "texts", "tracking", "window", "__fps"];
  new Function(...given, `return ${wrap}`)("broken", "texts", "tracking", {}, page)(app);
  expect(used).toEqual(["texts"]);
  expect(page.notes).toEqual(["main.js: app.use(broken); failed, so what it adds is missing. no id"]);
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
