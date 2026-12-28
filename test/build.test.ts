import { cpSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { attributes, card, PLAIN, react, styled, VUE, vueCard, describeApps, describeAppsIn } from "./apps.js";
import { at, type Files, installed, manifest, measure, OUTSIDE, reportsOf, run, tempDir, write } from "./files.js";

const MISSING = { "pnpm-lock.yaml": "", ...react({ "@acme/listed": "*" }) };

/** In the folder of pnpm, where the project does not find it, with an entry that is no `index.js`. */
const hidden = (name: string, type: string, entry: object, code: string): Files =>
  at(`node_modules/.pnpm/node_modules/${name}`, {
    "package.json": JSON.stringify({ types: "./index.d.ts", ...entry }),
    "index.d.ts": `export declare class ${type} { last: T; from: string }`,
    "dist/main.mjs": code,
  });

/** Projects that only a repository with links shows. */
function linkedRepository(): string {
  const root = tempDir({});
  const link = (name: string, target: string) => {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    symlinkSync(path.join(root, target), path.join(root, name), "junction");
  };
  link("unbuilt/node_modules/@acme/ui", "unbuilt/packages/ui");
  link("unbuiltSheet/node_modules/@acme/ui", "unbuiltSheet/packages/ui");
  link("unbuiltScript/node_modules/@acme/lib", "unbuiltScript/packages/lib");
  write(root, { "movedAway/packages/moved/package.json": "{}" });
  link("movedAway/node_modules/@acme/moved", "movedAway/packages/moved");
  renameSync(path.join(root, "movedAway/packages/moved"), path.join(root, "movedAway/elsewhere"));
  return root;
}

describe.concurrent("apps of one repository", { timeout: 600_000 }, () => {
  it("build one after the other, whatever Vite, plugins and variables the last one had", async () => {
    const root = tempDir({
      ...react(),
      // Plugins often share a hook between all that they are used in.
      ...installed(
        "shared-plugin",
        `const transform = { filter: { id: /x$/ }, handler: () => null };
export default () => ({ name: "shared", transform });`,
      ),
      ...at("first", {
        ...react(),
        "vite.config.js": `import shared from "shared-plugin"; process.env.VITE_PLACE = "first";
export default { plugins: [shared()] };`,
        "src/Card.jsx": card("import.meta.env.VITE_PLACE", "first"),
      }),
      ...at("second", {
        ...react(),
        "vite.config.js": `import shared from "shared-plugin"; export default { plugins: [shared()] };`,
        "src/Card.jsx": card("import.meta.env.VITE_PLACE ?? 'none'", "none"),
      }),
    });
    const vite = path.dirname(createRequire(import.meta.url).resolve("vite/package.json"));
    const own = path.join(root, "first/node_modules");
    for (const name of ["package.json", "dist", "misc"])
      cpSync(path.join(vite, name), path.join(own, "vite", name), { recursive: true });
    for (const name of ["lightningcss", "picomatch", "postcss", "rolldown", "tinyglobby"])
      symlinkSync(realpathSync(path.join(vite, "..", name)), path.join(own, name), "junction");
    const { reports } = await measure(root, "first/src/Card.jsx", "second/src/Card.jsx");
    expect(reports.map(({ verdict, error }) => error?.message ?? verdict)).toEqual(["pass", "pass"]);
  });
});

describe.concurrent("a project is built the way its own bundler does", { timeout: 600_000 }, () => {
  describeApps("applies next.config, starts no build from it, and names what of it Vite cannot do", {
    "the config as a whole, also in CommonJS": {
      whole: [
        {
          ...react({ next: "*", "babel-plugin-react-compiler": "*" }),
          ".env": "ONLY_IN_DOTENV=from-dotenv\nBUN_PUBLIC_A=from-bun\n",
          "node_modules/webpack/package.json": `{ "main": "lib/index.js" }`,
          "node_modules/webpack/lib/index.js": `exports.Compiler = class { run() { throw new Error("a build"); } };`,
          // Left from before the move to Next.js.
          "index.html": `<html><link rel="stylesheet" href="https://fonts.test/a.css"></html>`,
          "next.config.mjs": `import webpack from "webpack";
console.log("printed by the config");
process.env.NEXT_PUBLIC_VERSION = "by the config";
export default (phase, { defaultConfig }) => ({
  ...defaultConfig,
  env: { FROM_CONFIG: phase + " " + process.env.ONLY_IN_DOTENV },
  basePath: "/docs",
  compiler: { define: { DEFINED: "by the compiler" } },
  turbopack: {
    resolveAlias: { "turbo-alias": "./src/turbo.js" },
    rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } },
  },
  webpack(config, { webpack: ofNext }) {
    new webpack.Compiler().run();
    const define = new ofNext.DefinePlugin({ BY_PLUGIN: '"by a plugin"', SUM: "1 + 1" });
    config.plugins.push(define, new ofNext.ProvidePlugin({}), new (class OwnPlugin {})());
    config.resolve.alias["webpack-alias"] = "./src/webpack.js";
    config.resolve.modules.push("src/shared");
    config.module.rules.push({ use: "raw-loader" });
    return config;
  },
});`,
          "src/turbo.js": `export default "by turbopack";`,
          "src/webpack.js": `export default "by webpack";`,
          "src/shared/name.js": `export default "by its folder";`,
          "src/shared/react.js": "",
          "src/Card.jsx": card(
            "[a, b, c, DEFINED, BY_PLUGIN, process.env.FROM_CONFIG, process.env.NEXT_PUBLIC_VERSION, import.meta.env.BUN_PUBLIC_A]",
            [
              "by turbopack",
              "by webpack",
              "by its folder",
              "by the compiler",
              "by a plugin",
              "phase-production-build from-dotenv",
              "by the config",
              "from-bun",
            ],
            `import a from "turbo-alias"; import b from "webpack-alias"; import c from "name";`,
          ),
        },
        "pass",
        // No word about the React Compiler: Next.js runs it only when its config says so.
        "Built without ProvidePlugin, OwnPlugin, SUM, raw-loader of next.config.mjs.",
      ],
      commonjs: [
        {
          ...react(),
          ...installed(
            "wrap",
            "module.exports = (config) => ({ ...config, images: {}, compiler: { emotion: true } });",
            {},
          ),
          "next.config.js": `module.exports = require("wrap")({ env: {
            DIR: require("path").basename(__dirname), OF_ANOTHER_APP: String(process.env.ONLY_IN_DOTENV) } });`,
          "src/Card.jsx": card("[process.env.DIR, process.env.OF_ANOTHER_APP]", ["commonjs", "undefined"]),
        },
        "pass",
        "Built without emotion of next.config.js.",
      ],
    },
    "a config that throws, ends or imports what it must not": {
      byTsconfigPaths: [
        {
          ...react(),
          "tsconfig.json": `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
          "next.config.ts": `import { place } from "@/place";
import path from "node:path";
export default { env: { PLACE: place + path.basename(__dirname) } };`,
          "src/place.ts": `import { by } from "@/by";\nexport const place: string = by + " in ";`,
          "src/by.ts": `export const by = "by an alias";`,
          "src/Card.jsx": card("process.env.PLACE", "by an alias in byTsconfigPaths"),
        },
        "pass",
      ],
      throwing: [
        { ...react(), "next.config.js": `throw new Error("needs a database");`, "src/Card.jsx": PLAIN },
        "pass",
        expect.stringMatching(/^next\.config\.js .*needs a database$/),
      ],
      ending: [
        { ...react(), "next.config.js": "process.exit(1);", "src/Card.jsx": PLAIN },
        "pass",
        expect.stringMatching(/^next\.config\.js .*It calls process\.exit\(1\)\.$/),
      ],
      importing: [
        { ...react(), "next.config.ts": `import "@/lib";`, "src/Card.jsx": PLAIN },
        "pass",
        expect.stringMatching(/^next\.config\.ts .*Cannot find (module|package) '@\/lib'$/),
      ],
    },
    "images, layouts and code that only the server runs": {
      images: [
        {
          ...react({ next: "*" }),
          "node_modules/next/package.json": "{}",
          "node_modules/next/dist/compiled/image-size/index.js":
            "module.exports = (bytes) => { if (String(bytes) !== 'png') throw new TypeError('unsupported file type'); return { width: 40, height: 30 }; };",
          "src/a.png": "png",
          "src/b.png": "version https://git-lfs.github.com/spec/v1",
          "src/Card.jsx": card(
            `[require("./a.png").default.width, typeof b.src]`,
            [40, "string"],
            `import b from "./b.png";`,
          ),
        },
        "pass",
        "src/b.png has no size to read. In Git LFS? Run: git lfs pull",
      ],
      layouts: [
        {
          ...react({ next: "*" }),
          "app/layout.tsx": `import "./globals.css";`,
          "app/globals.css": ":root { --outer: 1; --inner: 1 }",
          "app/shop/layout.tsx": `import "./shop.css";`,
          "app/shop/shop.css": ":root { --inner: 2 }",
          "app/blog/layout.tsx": `import "./blog.css";`,
          "app/blog/blog.css": ":root { --other: 1 }",
          "app/shop/[id]/Card.jsx": card(
            `["--outer", "--inner", "--other"].map((name) => ${styled("X").replace('"X"', "name")})`,
            ["1", "2", ""],
          ),
        },
        "pass",
      ],
      serverLayout: [
        {
          ...react({ next: "*" }),
          "app/layout.jsx": `import { theme } from "../src/theme"; export default () => <html className={theme()} />;`,
          "src/theme.js": `import "server-only"; export const theme = () => "dark";`,
          "src/Card.jsx": PLAIN,
        },
        "pass",
        "Measured without what app/layout.jsx writes on <html> and <body>, since that does not run in a browser.",
      ],
      serverCode: [
        {
          ...react({ next: "*" }),
          "src/theme.js": `import "server-only"; export const theme = () => "dark";`,
          "src/Card.jsx": `import { theme } from "./theme"; export default () => <p className={theme()} />;`,
        },
        "skip",
        expect.stringContaining("src/theme.js is server-only code"),
      ],
    },
  });

  describeApps("reads the configs of Vite, webpack, Parcel and Rsbuild, and names what it leaves out", {
    "webpack, module folders and CRACO": {
      webpack: [
        {
          ...react({}, { alias: { "parcel-alias": "./src/target.js" }, babel: { plugins: ["macros"] } }),
          "webpack.config.js": `module.exports = (env, { mode }) => ({
  module: { rules: [
    { use: ["babel-loader", "yaml-loader?a"] },
    { oneOf: [{ use: { loader: __dirname + "/loaders/texts.js", options: { use: "x" } } }] },
  ] },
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
          "src/Card.jsx": card(
            "[a, b, __RSBUILD__, process.env.MODE, process.env.FROM_PLUGIN]",
            ["by parcel", "by exact name", "by rsbuild", "mode production", "by default"],
            `import a from "parcel-alias"; import b from "target";`,
          ),
        },
        "pass",
        "Built without the Babel plugins macros of package.json.",
        "Built without yaml-loader, loaders/texts.js, tools.swc, SUM of webpack.config.js.",
      ],
      workerOfMonaco: [
        {
          ...react({ "monaco-editor": "*" }),
          ...installed(
            "monaco-editor",
            `import "./other.js";\nexport const worker = {\n  esmModuleLocationBundler: () => new URL('./main.js', import.meta.url),\n};\n`,
          ),
          "node_modules/monaco-editor/main.js": `import { answer } from "./other.js";\nif (!globalThis.document) postMessage(answer);\n`,
          "node_modules/monaco-editor/other.js": "export const answer = 42;\n",
          "Card.jsx": `import { useEffect, useState } from "react";
import { worker } from "monaco-editor";
export default function Card() {
  const [answer, setAnswer] = useState(0);
  useEffect(() => {
    const started = new Worker(worker.esmModuleLocationBundler(), { type: "module" });
    started.onmessage = ({ data }) => setAnswer(data);
    started.onerror = () => { throw new Error("no worker"); };
    return () => started.terminate();
  }, []);
  return <p>{answer}</p>;
}
`,
        },
        "pass",
      ],
      webpackThatEnds: [
        {
          ...react({}, { scripts: { build: "webpack --config prod.js" } }),
          "prod.js": "process.exit(1);",
          "Card.jsx": PLAIN,
        },
        "pass",
        "prod.js could not be loaded, built without it: It calls process.exit(1).",
      ],
      webpackInParts: [
        {
          ...react(
            {},
            { scripts: { dev: "webpack serve --config dev.js", build: "webpack --config build/webpack.prod.js" } },
          ),
          "build/webpack.common.js": `exports.module = { rules: [{ use: "./build/token-loader.js" }] };`,
          "build/webpack.prod.js": `module.exports = { ...require("./webpack.common.js"), resolve: { alias: { target: "./src/exact.js" } } };`,
          "src/exact.js": `export default "by exact name";`,
          "src/Card.jsx": card("a", "by exact name", `import a from "target";`),
        },
        "pass",
        "Built without build/token-loader.js of build/webpack.prod.js.",
      ],
      moduleFolders: [
        {
          ...react(),
          "webpack.config.js": `module.exports = { resolve: { modules: ["src/first", "node_modules", __dirname + "/src/second"] } };`,
          "tsconfig.json": JSON.stringify({
            compilerOptions: { allowJs: true, paths: { mapped: ["./src/mapped.js"] } },
          }),
          "src/mapped.js": `export default "by tsconfig";`,
          "src/first/mapped.js": "",
          "src/first/react.svg": "",
          "src/first/both.js": `export default "by the first";`,
          "src/second/both.js": "",
          "src/second/badge.css": "",
          "src/second/badge.js": `export default "a script";`,
          "src/Card.jsx": card(
            "[mapped, both, badge]",
            ["by tsconfig", "by the first", "a script"],
            `import mapped from "mapped"; import both from "both"; import badge from "badge"; import "badge.css";`,
          ),
        },
        "pass",
      ],
      craco: [
        {
          ...react(),
          "craco.config.js": `const define = (definitions) => ({ definitions });
module.exports = { webpack: { plugins: { add: [define({ FIRST: 1 }), [define({ SECOND: 2 }), "append"]] } } };`,
          "src/Card.jsx": card("[FIRST, SECOND]", [1, 2]),
        },
        "pass",
      ],
    },
    "an older Vite, and plugins that are broken or not Vite's": {
      olderVite: [
        {
          "package.json": manifest({ react: "*" }, { type: "module" }),
          ...installed("chart", "exports.__esModule = true; exports.default = 'the chart';", {}),
          "node_modules/vite/package.json": `{ "version": "5.4.0", "type": "module", "exports": "./dist/node/index.js" }`,
          "node_modules/vite/dist/node/index.js": `export { defineConfig };\nconst defineConfig = (config) => ({ ...config, define: { VITE: "5" } });`,
          ...installed(
            "asks-vite",
            `export default () => ({ name: "asks", async load(id) {
  if (!id.endsWith("asked.js")) return null;
  const vite = await import("vite");
  if ("rolldownVersion" in vite) throw new Error("taken for Vite 8");
  return (this.meta.rolldownVersion ? await vite.transformWithOxc("export default <i /> as object", "a.tsx") : { code: "" }).code;
} });`,
          ),
          "src/asked.js": "",
          "vite.config.js": `import { defineConfig } from "vite"; import asks from "asks-vite";
export default defineConfig({ plugins: [asks(), { name: "messages", enforce: "pre",
  transform: (code, id) => (id.endsWith(".json") ? "export default " + code : null) }] });`,
          "src/en.json": `{ "hi": "from messages" }`,
          // The older Vite imports CommonJS as browsers do, Node gives all of \`exports\`.
          "src/Card.jsx": card(
            "[en.hi, chart, asked.type, VITE]",
            ["from messages", "the chart", "i", 5],
            `import en from "./en.json"; import chart from "chart"; import asked from "./asked.js";`,
          ),
        },
        "pass",
        "Built with Vite 8, not with your project's Vite 5.",
      ],
      brokenPlugins: [
        {
          ...react(),
          "vite.config.js": `export default { plugins: [
  { name: "routes", buildStart() { this.error("needs PHP"); } },
  { name: "sizes", closeBundle() { throw new Error("no dist"); } },
  { name: "unplugin-auto-import", config() { throw new Error("no server"); } },
] };`,
          ...installed("watcher", `try { require("not-installed"); } catch {}`, {}),
          "src/read.js": `import "watcher"; export const read = () => "read";`,
          "src/Card.jsx": card("read()", "read", `import { read } from "@/read";`),
        },
        "pass",
        "Built without routes, which failed: needs PHP",
      ],
      foreignPlugins: [
        {
          "package.json": manifest({ react: "*" }, { type: "module" }),
          // Node before 22.15 has no way to leave it out.
          ...installed(
            "vite-plugin-vue-devtools",
            `import * as module from "node:module"; if (module.registerHooks) throw new Error("loaded for nothing");
export default () => []; export const upload = () => [];`,
          ),
          ...installed("electron-kit", "export const defineConfig = (given) => given;"),
          "vite.config.js": `import devtools, { upload } from "vite-plugin-vue-devtools";
import { defineConfig } from "electron-kit";
// The second one takes out what is only there while somebody develops.
const own = [["config", "SEEN = 1;"], ["remove-devtools-on-build", ""]].map(([name, by]) => ({
  name: "@tanstack/devtools:" + name, transform: (code) => code.replace("DEVTOOLS();", by) }));
export default defineConfig({ plugins: [devtools(), upload(), own], define: { SEEN: '"config"' } });`,
          "src/Card.jsx": `DEVTOOLS(); ${card("SEEN", "config")}`,
        },
        "pass",
      ],
      foreignSettings: [
        {
          "package.json": manifest({ react: "*" }, { type: "module" }),
          ...installed(
            "@tanstack/router-plugin",
            `export default () => [];
export const scope = Object.assign(() => '"/app"', { base: '"/base"' }); export const aliases = () => [{ find: "~lib", replacement: "/src/lib.js" }];`,
          ),
          "vite.config.js": `import router, { aliases, scope } from "@tanstack/router-plugin";
export default { plugins: [router()], resolve: { alias: aliases().map(({ find, replacement }) => ({ find, replacement: import.meta.dirname + replacement })) }, define: { SCOPE: scope(), BASE: scope.base } };`,
          "src/lib.js": `export const lib = "aliased";`,
          "src/Card.jsx": card("[SCOPE, BASE, lib]", ["/app", "/base", "aliased"], `import { lib } from "~lib";`),
        },
        "pass",
      ],
      neededFromForeign: [
        {
          "package.json": manifest({ react: "*" }, { type: "module" }),
          ...installed(
            "vite-plugin-legacy-macros",
            `export default () => ({ name: "macros", transform: (code) => code.replaceAll("ROWS()", "3") });`,
          ),
          "vite.config.js": `import macros from "vite-plugin-legacy-macros";
export default { plugins: [macros()] };`,
          "src/Card.jsx": card("ROWS()", 3),
        },
        "pass",
      ],
      endingVite: [
        {
          "package.json": manifest({ react: "*" }, { type: "module" }),
          "vite.config.js": "process.exit(1);",
          "src/Card.jsx": PLAIN,
        },
        "pass",
        expect.stringMatching(/^vite\.config\.js .*It calls process\.exit\(1\)\.$/),
      ],
    },
    "sheets and commands that only a plugin can make": {
      madeUpSheet: [
        {
          ...react(),
          "vite.config.js": `const made = (import.meta.dirname + "/src/__uno.css").replaceAll("\\\\", "/");
export default { plugins: [{ name: "uno", resolveId: (id) => (id === "uno.css" ? made : null),
  load: (id) => (id === made ? ".card { color: rgb(1, 2, 3) }" : null) }] };`,
          "src/main.jsx": `import "uno.css";`,
          "src/Card.jsx": card(styled("color"), "rgb(1, 2, 3)"),
        },
        "pass",
      ],
      unbuiltSheet: [
        {
          "package.json": manifest({ react: "*" }, { type: "module" }),
          "vite.config.js": `export default { resolve: { alias: { "@": import.meta.dirname + "/assets" } } };`,
          "src/main.jsx": `import "@/theme.css";`,
          "src/Card.jsx": PLAIN,
        },
        "pass",
        "Measured without @/theme.css, which does not resolve. Is it built?",
      ],
      foreignSheet: [
        {
          "package.json": manifest({ react: "*" }, { type: "module" }),
          "vite.config.js": `export default { resolve: { alias: { "@": ${JSON.stringify(path.join(OUTSIDE, "nowhere"))} } } };`,
          "src/main.jsx": `import "@/theme.css";`,
          "src/Card.jsx": PLAIN,
        },
        "error",
        // No place, since none of the project's files is at fault.
        expect.stringMatching(/Could not load \S+theme\.css[^→]*→/),
      ],
      command: [
        {
          "package.json": manifest({ react: "*" }, { type: "module" }),
          "vite.config.js": `import { execSync } from "node:child_process";
export default { plugins: [{ name: "routes", resolveId(id) {
  if (id === "routes") execSync("node routes.cjs", { cwd: import.meta.dirname, stdio: "pipe" });
} }] };`,
          "routes.cjs": `console.error("Reading routes\\n\\nNo database\\nSet DB_URL"); process.exit(1);`,
          "src/Card.jsx": `import routes from "routes"; export default () => <p>{routes}</p>;`,
        },
        "error",
        expect.stringMatching(
          /^A command that your build runs failed: node routes\.cjs\. No database Set DB_URL → Run it in your project folder to see more\.\nThis is about this machine/,
        ),
      ],
      page: [
        {
          ...react(),
          "index.html": `<html lang=de class="<%= theme %>"><head><link rel="stylesheet" href="//fonts.test/a.css?v=1"><link rel="preconnect" href="https://fonts.googleapis.com">
<script>const page = '<body class="other">';</script></head><body class="font-sans [&>p]:m-1" data-side="left" data-mode='{{ mode }}' onload="go()"></body></html>`,
          "src/Card.jsx": card(
            `[document.documentElement.lang, document.documentElement.className, ${attributes("body")}]`,
            ["de", "", { class: "font-sans [&>p]:m-1", "data-side": "left" }],
          ),
        },
        "pass",
        expect.stringContaining("these stylesheets are missing: //fonts.test/a.css."),
      ],
    },
  });

  it("compiles a Sass file once for all components of a run, unless what it uses has changed", async () => {
    const uses = (times: number) => card(styled("--times"), String(times), `import "./theme.scss";`);
    const root = tempDir({
      ...react(),
      ...installed(
        "sass",
        `import { pathToFileURL } from "node:url"; let times = 0;
const compileStringAsync = async () => ({ css: ".card { --times: " + ++times + " }", loadedUrls: [pathToFileURL("_vars.scss")] });
export const initAsyncCompiler = async () => ({ compileStringAsync, dispose() {} });`,
      ),
      "vite.config.js": `const { utimesSync } = require("node:fs");
module.exports = { plugins: [{ name: "touch", transform: (code, id) => void (id.endsWith("Third.jsx") && utimesSync("_vars.scss", 1, 1)) }] };`,
      "theme.scss": `@use "./vars";\n`,
      "_vars.scss": "$gap: 1px;\n",
      "First.jsx": uses(1),
      "Second.jsx": uses(1),
      "Third.jsx": uses(2),
    });
    const { reports, output } = await measure(root, "First.jsx", "Second.jsx", "Third.jsx");
    expect(
      reports.map(({ verdict }) => verdict),
      output,
    ).toEqual(["pass", "pass", "pass"]);
  });

  it("keeps a compiled Sass file for the next run, until something changes that it depends on", async () => {
    const sass = (version: string) => manifest({}, { name: "sass", version, type: "module", exports: "./index.js" });
    const root = tempDir({
      ...react(),
      ...installed(
        "sass",
        `import { readFileSync } from "node:fs"; import { pathToFileURL } from "node:url";
const compileStringAsync = async () => ({ css: ".card { --run: " + readFileSync("run.txt", "utf8") + " }", loadedUrls: [pathToFileURL("_vars.scss")] });
export const initAsyncCompiler = async () => ({ compileStringAsync, dispose() {} });`,
      ),
      "vite.config.js": "export default {};\n",
      "theme.scss": `@use "./vars";\n`,
      "_vars.scss": "$gap: 1px;\n",
    });
    const changes: [compiledIn: number, change: Record<string, string>][] = [
      [1, {}],
      [1, {}],
      [3, { "_vars.scss": "$gap: 2px;\n" }],
      // It may stand in front of the other one.
      [4, { "_vars.sass": "$gap: 3px\n" }],
      [5, { "node_modules/sass/package.json": sass("2.0.0") }],
      [6, { "vite.config.js": `export default { css: { preprocessorOptions: { scss: { quietDeps: true } } } };\n` }],
      [7, { "vite.config.js": "export default { css: { postcss: { plugins: [{ postcssPlugin: 'other' }] } } };\n" }],
      [8, {}],
    ];
    for (const [index, [compiledIn, change]] of changes.entries()) {
      const code = card(styled("--run"), String(compiledIn), `import "./theme.scss";`);
      write(root, { ...change, "run.txt": String(index + 1), "Card.jsx": code });
      const { reports, output } = await measure(root, "Card.jsx");
      expect([index + 1, reports[0]?.verdict], output).toEqual([index + 1, "pass"]);
    }
  });

  describeApps("compiles stylesheets like the project, and fails at the line of one that is broken", {
    "Sass and Tailwind": {
      sass: [
        {
          "package.json": manifest({ vue: "*", nuxt: "*" }),
          "nuxt.config.ts": `export default defineNuxtConfig({ vite: { css: { preprocessorOptions: { scss: { additionalData: "$brand: rgb(1, 2, 3);" } } } } });`,
          "src/Card.vue": vueCard(
            styled("color"),
            "rgb(1, 2, 3)",
            `<style lang="scss">.card { color: $brand }</style>\n`,
          ),
        },
        "pass",
      ],
      noVariable: [
        { ...VUE, "src/Card.vue": vueCard("1", 1, `<style lang="scss">.card { color: $brand }</style>\n`) },
        "error",
        expect.stringMatching(/^Build failed: Sass does not know \$brand\. .*→ .*additionalData/),
      ],
      nuxtTailwind: [
        {
          ...VUE,
          "node_modules/@nuxtjs/tailwindcss/package.json": "{}",
          "node_modules/tailwindcss/package.json": '{ "version": "3.4.0", "main": "plugin.js" }',
          "node_modules/tailwindcss/tailwind.css": "@tailwind utilities;",
          "node_modules/tailwindcss/loadConfig.js": "module.exports = require;",
          // The index of a package that is not built names its components, too.
          "ui/index.js": `require("./Button"); exports.theme = require("./name.tsx").name;`,
          "ui/Button.tsx": "export const Button = () => <button />;\n",
          "ui/name.tsx": `export const name = "card";\n`,
          "node_modules/tailwindcss/plugin.js": `module.exports = ({ theme }) => ({ postcssPlugin: "tw", AtRule: { tailwind: (rule) => rule.replaceWith({ selector: "." + theme, nodes: [{ prop: "color", value: "rgb(1, 2, 3)" }] }) } });`,
          "tailwind.config.js": `module.exports = { theme: require("./ui").theme };`,
          "src/Card.vue": vueCard(styled("color"), "rgb(1, 2, 3)"),
        },
        "pass",
      ],
      tailwind4: [
        {
          ...react(),
          "main.css": `@import "tailwindcss";`,
          // Built twice, with the login and without.
          "src/main.jsx": `import "../main.css"; import { createRoot } from "react-dom/client";
const LoginProvider = () => { throw new Error("no session"); };
createRoot(document.body).render(<LoginProvider><i /></LoginProvider>);`,
          "vite.config.js": `export default { plugins: [{ name: "ui", resolveId: (id) =>
  id === "#build/ui.css" ? "/ui.css" : id === "tw-animate-css" ? Promise.reject(new Error("not exported")) : null }] };`,
          ...Object.fromEntries(
            ["tailwindcss", "@tailwindcss/vite", "@tailwindcss/node", "@tailwindcss/oxide"].map((name) => [
              `node_modules/${name}/package.json`,
              `{ "version": "4.0.0", "exports": "./index.mjs" }`,
            ]),
          ),
          "node_modules/tailwindcss/index.mjs": "",
          "node_modules/@tailwindcss/oxide/index.mjs": "export class Scanner { scan() { return []; } }",
          "node_modules/@tailwindcss/node/index.mjs": `let times = 0;
export const compile = async (css, { base, customCssResolver }) => {
  const found = await Promise.all(["#build/ui.css", "tailwindcss", "tw-animate-css"].map((id) => customCssResolver(id, base)));
  return { root: "none", sources: [], build: () => ".card { --found: " + ++times + " " + found.map(String).join(" ").replaceAll("/", "|") + " }" };
};`,
          // The stylesheets of packages are Tailwind's to find.
          "src/Card.jsx": card(styled("--found"), "1 |ui.css undefined undefined"),
        },
        "pass",
        'Measured without what the app sets up around its root: "no session"',
      ],
    },
    "PostCSS and configs that fail": {
      postcss: [
        {
          ...react(),
          "node_modules/css-tools/package.json": "{}",
          "node_modules/css-tools/paint/index.js": `module.exports = () => ({ postcssPlugin: "paint", Declaration: { color: (one) => { if (one.value === "red") one.value = "rgb(1, 2, 3)"; } } });`,
          "postcss.config.cjs": `module.exports = { plugins: { "css-tools/paint": {}, "css-tools/off": false } };`,
          "src/card.css": ".card { color: red }",
          "src/Card.jsx": card(styled("color"), "rgb(1, 2, 3)", `import "./card.css";`),
        },
        "pass",
      ],
      ofComponent: [
        {
          ...react(),
          "postcss.config.cjs": `module.exports = { plugins: [require("./theme.tsx").brand] };`,
          "theme.tsx": "export const brand = <b />;\n",
          "Card.jsx": `import "./card.css";\n${PLAIN}`,
          "card.css": "p { color: red }",
        },
        "error",
        expect.stringContaining("cannot use brand of theme.tsx, which has JSX"),
      ],
      missingPlugin: [
        {
          ...react(),
          "postcss.config.cjs": `module.exports = { plugins: { "css-tools/gone": {} } };`,
          "src/Card.jsx": PLAIN,
        },
        "error",
        expect.stringMatching(
          /"css-tools\/gone" from postcss\.config\.cjs is not installed → Run in missingPlugin: npm add css-tools/,
        ),
      ],
      failingConfig: [
        { ...react(), "postcss.config.mjs": `throw new Error("no colors");`, "src/Card.jsx": PLAIN },
        "error",
        expect.stringContaining("postcss.config.mjs fails: no colors → Correct postcss.config.mjs"),
      ],
      brokenConfig: [
        { ...react(), ".postcssrc.json": "{", "src/card.css": "", "src/Card.jsx": `import "./card.css";\n${PLAIN}` },
        "error",
        expect.stringMatching(/^\.postcssrc\.json fails: .*→ Correct \.postcssrc\.json/),
      ],
    },
    "stylesheets that cannot be had": {
      missingImport: [
        {
          ...react(),
          "src/main.jsx": `import "./index.css";`,
          "src/index.css": '/* theme */\n@import "./nope.css";\n',
          "src/Card.jsx": PLAIN,
        },
        "error",
        expect.stringMatching(/ at missingImport\/src\/index\.css:2 → /),
      ],
      missingFromConfig: [
        {
          ...react(),
          "src/main.jsx": `import "./index.css";`,
          "src/index.css": ".a {}\n",
          "postcss.config.cjs": `module.exports = { plugins: [{ postcssPlugin: "kit", Once() { require("./kit.cjs"); } }] };`,
          "kit.cjs": `require("./Missing");\n`,
          "src/Card.jsx": PLAIN,
        },
        "error",
        expect.stringMatching(
          /Cannot find module '\.\/Missing'.* at missingFromConfig\/kit\.cjs:1 → Node finds no such file/,
        ),
      ],
      rejectedRule: [
        {
          ...react(),
          "src/main.jsx": `import "./index.css";`,
          "src/index.css": ".a {}\n.nope { color: red }\n",
          "postcss.config.mjs": `export default { plugins: [{ postcssPlugin: "strict",
  Rule(rule) { if (rule.selector === ".nope") throw new Error("Unknown class 'nope'"); } }] };`,
          "src/Card.jsx": PLAIN,
        },
        "error",
        expect.stringMatching(/Unknown class 'nope'.* at rejectedRule\/src\/index\.css:2 → /),
      ],
      noSheet: [
        {
          "package.json": "{}",
          "ui/package.json": JSON.stringify({ name: "@acme/ui", peerDependencies: { react: "*" } }),
          // Which of its apps shows it is a guess, and that app's Tailwind config is out of reach here.
          "web/package.json": manifest({ "@acme/ui": "*", react: "*" }),
          "web/src/index.css": "@tailwind utilities;",
          "ui/Card.jsx": `export default () => <p className="p-4">Card</p>;`,
        },
        "pass",
        "This package loads no global stylesheet. Import the one of your app in 120fps.setup.tsx.",
      ],
      ownSheet: [
        {
          "package.json": "{}",
          "ui/package.json": manifest({ react: "*" }),
          "ui/Card.jsx": `import "./card.css"; export default () => <p className="p">Card</p>;`,
          "ui/card.css": "",
        },
        "pass",
      ],
    },
  });

  it("mounts with React 16, which has no createRoot() yet", async () => {
    const real = (name: string) => JSON.stringify(createRequire(import.meta.url).resolve(name));
    const old = { version: "16.14.0" };
    const root = tempDir(
      {
        ...react(),
        ...installed("react", `module.exports = require(${real("react")});`, old),
        ...installed(
          "react-dom",
          `module.exports = { ...require(${real("react-dom")}), render: (node, root) => (root.made ??= require(${real("react-dom/client")}).createRoot(root)).render(node) };`,
          old,
        ),
        "Card.jsx": card("1", 1),
      },
      OUTSIDE,
    );
    const { reports, output } = await measure(root, "Card.jsx");
    expect(reports, output).toMatchObject([{ verdict: "pass" }]);
    write(root, {
      "node_modules/react-dom/index.js": `let calls = 0; module.exports = { ...require(${real("react-dom")}), unmountComponentAtNode() {}, render() { if (calls++ >= 3) throw new Error("no rows"); } };`,
    });
    // What a component throws comes out of render() there. The page without it was drawn and cleared before.
    const broken = await measure(root, "Card.jsx");
    expect(broken.reports, broken.output).toMatchObject([{ verdict: "error", error: { message: '"no rows"' } }]);
  });

  const COMPILER = {
    ...react({ "babel-plugin-react-compiler": "*" }),
    "node_modules/babel-plugin-react-compiler/package.json": "{}",
    "node_modules/@babel/core/package.json": `{ "main": "index.js" }`,
    "node_modules/@babel/core/index.js": `exports.transformAsync = async (code) => ({ code: code + "\\nglobalThis.isCompiled = true;" });`,
  };
  const isCompiled = (expected: boolean) => ({ "src/Card.jsx": card("!!globalThis.isCompiled", expected) });
  const versioned = (version: string) => ({ "package.json": JSON.stringify({ version }) });

  it("gives the React Compiler only what is new to it", async () => {
    const temp = tempDir({}, OUTSIDE);
    const list = path.join(temp, "compiled");
    const setting = (mode: string) => `module.exports = { reactCompiler: { compilationMode: "${mode}" } };`;
    const root = tempDir({
      ...COMPILER,
      ...react({ next: "*", "babel-plugin-react-compiler": "*" }),
      "node_modules/@babel/core/index.js": `exports.transformAsync = async (code, { filename }) => {
  require("fs").appendFileSync(${JSON.stringify(list)}, require("path").basename(filename) + " ");
  return { code };
};`,
      "next.config.js": setting("infer"),
      "Name.jsx": `export const Name = () => "Ada";`,
      "Card.jsx": `import { Name } from "./Name";\nexport default () => <p><Name /></p>;`,
    });
    const compiledAfter = async (files: Files) => {
      write(root, files);
      writeFileSync(list, "");
      const { output, reports } = reportsOf(
        await run(root, ["Card.jsx", "--json"], { TEMP: temp, TMP: temp, TMPDIR: temp }),
      );
      expect(reports[0]?.verdict, output).toBe("pass");
      // Without the files of 120fps itself, which are in no package here.
      const names = readFileSync(list, "utf8").match(/[A-Z]\w+\.jsx/g);
      return names?.sort();
    };
    const both = ["Card.jsx", "Name.jsx"];
    expect([
      await compiledAfter({}),
      await compiledAfter({ "Name.jsx": `export const Name = () => "Bob";` }),
      await compiledAfter({ "next.config.js": setting("all") }),
      await compiledAfter({ "node_modules/babel-plugin-react-compiler/package.json": `{ "version": "2.0.0" }` }),
      await compiledAfter({ "node_modules/@babel/core/package.json": `{ "main": "index.js", "version": "8.0.0" }` }),
    ]).toEqual([both, ["Name.jsx"], both, both, both]);
  });

  describeApps("compiles components with the framework, the compiler and the JSX of the project", {
    "the React Compiler": {
      compiler: [
        { ...COMPILER, ...isCompiled(true), "app.json": `{ "expo": { "experiments": { "reactCompiler": true } } }` },
        "pass",
      ],
      compilerInBabel: [
        {
          ...COMPILER,
          ...isCompiled(true),
          "babel.config.mjs": `import lodash from "babel-plugin-lodash";
export default { plugins: ["babel-plugin-react-compiler", [lodash, {}], ["inline-svg", {}]],
  env: { test: { plugins: ["istanbul"] } } };`,
        },
        "pass",
        "Built without the Babel plugins lodash, inline-svg of babel.config.mjs.",
      ],
      compilerInBrokenConfig: [
        {
          ...COMPILER,
          ...isCompiled(true),
          "next.config.js": `require("gone");\nmodule.exports = { reactCompiler: true };`,
        },
        "pass",
        expect.stringMatching(/^next\.config\.js could not be loaded, built without it, but with the React Compiler: /),
      ],
      compilerOffInBrokenConfig: [
        {
          ...COMPILER,
          ...isCompiled(false),
          "next.config.js": `require("gone");\n// reactCompiler: true\nmodule.exports = { reactCompiler: false };`,
        },
        "pass",
        expect.stringMatching(/^next\.config\.js could not be loaded, built without it: /),
      ],
      noCompiler: [
        { ...COMPILER, ...isCompiled(false), "babel.config.js": "module.exports = { presets: [] };" },
        "pass",
      ],
    },
    "values of a library that pnpm hides, because only another package lists it": {
      hiddenLibrary: [
        {
          ...react(),
          ...installed("feeds", "", { types: "index.d.ts" }),
          "node_modules/feeds/index.d.ts": `import type { Observable } from "../.pnpm/node_modules/rxjs/index";
import type { FormControl } from "../.pnpm/node_modules/@angular/forms/index";
export interface Feed { entries: Observable<string>; search: FormControl<string> }
`,
          ...hidden(
            "rxjs",
            "Observable<T>",
            { module: "./dist/main.mjs" },
            "export const of = (last) => ({ last, from: 'rxjs' });",
          ),
          ...hidden(
            "@angular/forms",
            "FormControl<T>",
            { exports: { ".": { default: "./dist/main.mjs" } } },
            "export class FormControl { from = 'forms' }",
          ),
          "src/Card.tsx": `import type { Feed } from "feeds";
export default function Card({ feed }: { feed: Feed }) {
  const from = [feed.entries.from, feed.search.from].join();
  if (from !== "rxjs,forms") throw new Error(from);
  return <p>Feed</p>;
}
`,
        },
        "pass",
      ],
    },
    "Vue with JSX and options": {
      hiddenVue: [
        {
          ...VUE,
          "node_modules/.pnpm/node_modules/vue/package.json": '{ "version": "3.5.0" }',
          // Says who compiled; the Vue above the root would leave the template as it is.
          "node_modules/.pnpm/node_modules/vue/compiler-sfc.js": `const vue = require(${JSON.stringify(createRequire(import.meta.url).resolve("vue/compiler-sfc"))}); module.exports = { ...vue, parse: (source, options) => vue.parse(source.replace("by the root", "by the project"), options) };`,
          "src/Card.vue": vueCard(`document.querySelector("p").textContent`, "compiled by the project"),
        },
        "pass",
      ],
      vueJsx: [
        {
          ...VUE,
          "vite.config.js": `export default { plugins: [{ name: "vite:vue-jsx",
  config: () => ({ esbuild: { include: /\\.ts$/ } }),
  transform: (code) => (code.includes("<p />") ? 'import { h } from "vue"; export default () => h("p", "by the Vue plugin");' : null) }] };`,
          "src/Card.jsx": "export default () => <p />;",
        },
        "pass",
      ],
      vueOptions: [
        {
          ...VUE,
          ...installed("charts", 'throw new Error("loaded for another export");', {
            type: "module",
            exports: "./index.js",
            sideEffects: false,
          }),
          "src/Card.js": `import * as charts from "charts";
import { h, onMounted } from "vue";
export const Chart = () => h(charts.Chart);
export default {
  props: { title: { type: String, required: true } },
  setup: (props) => onMounted(() => { if (!props.title) throw new Error("no title"); }),
  render() { return h("p", this.title); },
};
`,
        },
        "pass",
      ],
      noVueJsx: [
        {
          "package.json": manifest({ vue: "*" }, { packageManager: "yarn@4.9.1" }),
          "src/Card.jsx": "export default () => <p />;",
        },
        "error",
        expect.stringMatching(
          /^@vitejs\/plugin-vue-jsx is not installed; Vue needs it to compile Card\.jsx\. → Run in noVueJsx: yarn add @vitejs\/plugin-vue-jsx/,
        ),
      ],
    },
    "what a framework or an extension adds": {
      hotReload: [{ ...react(), "src/Card.jsx": `if (module.hot) module.hot.accept();\n${PLAIN}` }, "pass"],
      // React would take the page's own body for this one, and never stop.
      layout: [
        {
          ...react(),
          "src/Card.jsx": `export default () => <html lang="en"><body><input defaultValue="x" /></body></html>;\n`,
        },
        "pass",
      ],
      inlineScript: [
        {
          ...react(),
          "src/Card.jsx": `import { useEffect } from "react";
export default function Card() {
  useEffect(() => window.setTheme("dark"), []);
  return <><script dangerouslySetInnerHTML={{ __html: "window.setTheme = () => {};" }} /><p>Card</p></>;
}
`,
        },
        "pass",
      ],
      wxt: [
        {
          "package.json": manifest({ react: "*" }, { devDependencies: { wxt: "*" } }),
          ...installed("wxt", "export const storage = { key: 'local' };", {
            type: "module",
            exports: { "./utils/storage": "./index.js" },
          }),
          "src/utils/label.ts": "export const label = (key: string) => key.length;\n",
          "src/Card.tsx": `export default function Card() {
  const [width] = useState(label(storage.key));
  return <p>{width}</p>;
}
`,
        },
        "pass",
      ],
      plasmo: [
        {
          "package.json": manifest({ react: "*", plasmo: "*" }),
          "assets/icon.txt": "icon",
          "src/card.css": "p { color: red }\n",
          "src/Card.tsx": card(
            "[icon, text, css.trim().slice(0, 1)]",
            ["data:image/png;base64,aWNvbg==", "icon", "p"],
            `// @ts-nocheck
import icon from "data-base64:~assets/icon.txt";
import text from "data-text:../assets/icon.txt";
import css from "data-text:./card.css";`,
          ),
        },
        "pass",
      ],
    },
    "JSX in .js, images, YAML, macros and a React of its own": {
      jsxInJs: [
        {
          ...react(),
          "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "preserve", allowJs: true }, include: ["src"] }),
          "src/Card.js": PLAIN,
        },
        "pass",
      ],
      astroImage: [
        {
          ...react({ astro: "*" }),
          "src/a.png": "png",
          "src/Card.jsx": card("typeof a.src", "string", `import a from "./a.png";`),
        },
        "pass",
      ],
      yaml: [
        {
          ...react(),
          "src/data.yaml": "title: Hello\n",
          "src/Card.jsx": `import data from "./data.yaml"; export default () => <p>{data}</p>;`,
        },
        "error",
        expect.stringContaining("No plugin of this build reads src/data.yaml."),
      ],
      ofNext: [
        {
          "package.json": manifest({ next: "*", react: "*" }),
          "src/rows.graphql": "query Rows { rows }\n",
          "src/Card.jsx": `import data from "./rows.graphql"; export default () => <p>{data}</p>;`,
        },
        "error",
        expect.stringContaining("reads src/rows.graphql. Measure a component without it."),
      ],
      native: [
        {
          ...react(),
          "src/[id].js": `import { View } from "react-native"; export default View;`,
          "src/Card.jsx": `export { default } from "./[id]";`,
        },
        "skip",
        expect.stringMatching(/^\[id\]\.js uses React Native.* → To measure it .*, install react-native-web/),
      ],
      nowhere: [
        {
          ...react(),
          "vite.config.js": `export default { plugins: [{ name: "stops", enforce: "pre", transform(code, id) { if (id.endsWith("Card.jsx")) throw new Error("boom"); } }] };`,
          "src/Card.jsx": PLAIN,
        },
        "error",
        expect.stringMatching(
          /^Build failed in the plugin stops on src\/Card\.jsx: boom.* → Run the own build of .+: if that works, report this to 120fps\./,
        ),
      ],
      syntax: [
        { ...react({}, { babel: { plugins: ["macros"] } }), "Card.jsx": "export default () => <p>{</p>;\n" },
        "error",
        expect.stringMatching(/ at syntax\/Card\.jsx:1 → /),
        "Built without the Babel plugins macros of package.json.",
      ],
      macro: [
        {
          ...react({ "node.macro": "*" }, { babel: { plugins: ["macros"] } }),
          "node_modules/node.macro/package.json": "{}",
          "node_modules/node.macro/index.js": `module.exports = () => { throw new Error("no node version"); };`,
          "Card.jsx": `import version from "node.macro";\nexport default () => <p>{version()}</p>;\n`,
        },
        "error",
        expect.stringContaining('→ "node.macro" is a Babel macro'),
        "Built without the Babel plugins macros of package.json.",
      ],
      ranMacro: [
        {
          ...react(),
          ...installed("babel-plugin-macros", ""),
          ...installed(
            "@babel/core",
            `export const transformAsync = async (code, { plugins }) => plugins[0].endsWith("babel-plugin-macros") && { code: code.replace(/import up.*/, "").replace('up("a")', '"A"') };`,
          ),
          "up.macro.js": "throw new Error('only for Babel');",
          "src/Card.jsx": card('up("a")', "A", `import up from "../up.macro";`),
        },
        "pass",
      ],
      unreadMacro: [
        {
          ...react(),
          ...installed("babel-plugin-macros", ""),
          ...installed(
            "@babel/core",
            `export const transformAsync = async () => { throw Object.assign(new Error("decorators"), { code: "BABEL_PARSE_ERROR" }); };`,
          ),
          "up.macro.js": "export default (text) => text.toUpperCase();",
          "src/Card.jsx": card('up("a")', "A", `import up from "../up.macro";`),
        },
        "pass",
      ],
      ownReactDom: [
        {
          "package.json": "{}",
          ...at("node_modules/react-dom", {
            ...versioned("18.0.0"),
            "index.js": "",
            "client.js": "throw new Error('the one of the other app');",
          }),
          ...at("apps/web/node_modules/react", versioned("19.0.0")),
          ...at("apps/web/node_modules/react-dom", {
            ...versioned("19.0.0"),
            "index.js": "export const flushSync = 1;",
            "client.js": `export const createRoot = () => { throw new Error("the one that fits"); };`,
          }),
          "packages/ui/package.json": manifest({ react: "*" }),
          ...at("packages/ui/node_modules/react", {
            ...versioned("19.0.0"),
            "index.js": "export const createElement = 1;",
            "jsx-runtime.js": "export const jsx = 1;",
          }),
          "packages/ui/Card.jsx": PLAIN,
        },
        "error",
        expect.stringContaining("the one that fits"),
      ],
    },
  });

  const mapping = { version: 3, sources: ["../src/money.ts"], names: [], mappings: "AAEA" + ",CAAC".repeat(40) };
  const missing = (specifier: string) => `import a from "${specifier}"; export default () => <p>{a}</p>;`;

  describeAppsIn(linkedRepository, "finds the code of a repository, and says what to run for what is missing", {
    "packages of a workspace and code that is linked": {
      workspace: [
        {
          "package.json": "{}",
          "120fps.setup.tsx": "export default ({ children }) => <i>{children}</i>;\n",
          // A config of its own, but no package.json.
          "apps/shop/vite.config.ts": `export default { define: { __SHOP__: '"shop"' } };\n`,
          "apps/shop/src/Card.jsx": card("__SHOP__", "shop"),
        },
        "pass",
        "Wrapped in providers from ../../120fps.setup.tsx.",
      ],
      vueByFile: [{ ...react(), "src/Card.vue": vueCard("1", 1) }, "pass"],
      reactByDependency: [
        {
          ...react(),
          "node_modules/svelte/package.json": '{ "type": "module", "exports": { "./store": "./store.js" } }',
          "node_modules/svelte/store.js": "export const get = (value) => value;\n",
          "src/Card.jsx": `// Taken from "lit".
import { get } from "svelte/store";
const code = 'import { ref } from "vue";';
export default () => <p>{get(code)}</p>;
`,
        },
        "pass",
      ],
      reactInNuxt: [
        {
          ...react({ vue: "*", nuxt: "*" }),
          "nuxt.config.ts": 'export default defineNuxtConfig({ css: ["~/assets/main.css"] });\n',
          "src/assets/main.css": ".card { color: rgb(1, 2, 3) }",
          "src/Card.jsx": card(styled("color"), "rgb(1, 2, 3)"),
        },
        "pass",
      ],
      folders: [
        {
          ...react(),
          "public/pdf.js/LICENSE": "",
          "src/main.js/LICENSE": "",
          "src/index.jsx": `import pdf from "../public/pdf.js"; import "./index.css";`,
          "src/index.css": ".card { color: rgb(1, 2, 3) }",
          "src/Card.jsx": card(styled("color"), "rgb(1, 2, 3)"),
        },
        "pass",
      ],
      siblingSource: [
        {
          ...react({ "@acme/ui": "*" }),
          "node_modules/@acme/ui/package.json": JSON.stringify({ exports: { "./*": "./dist/*" } }),
          "node_modules/@acme/ui/src/name.ts": `export const name = "from source";`,
          "node_modules/@acme/ui/src/styles.scss": ".card { color: rgb(1, 2, 3) }",
          "src/Card.jsx": card(
            `[name, ${styled("color")}]`,
            ["from source", "rgb(1, 2, 3)"],
            `import "@acme/ui/dist/styles.css"; import { name } from "@acme/ui/dist/name.mjs";`,
          ),
        },
        "pass",
      ],
    },
    "built code and its maps": {
      builtCode: [
        {
          ...react(),
          "utils/dist/index.js":
            "export const total = () => { throw new Error('built') };\n//# sourceMappingURL=index.js.map\n",
          "utils/dist/index.js.map": JSON.stringify(mapping),
          "utils/src/money.ts": "",
          "src/Card.jsx": `import { total } from "../utils/dist/index.js"; export default () => <p>{total()}</p>;`,
        },
        "error",
        expect.stringContaining('"built" at builtCode/utils/src/money.ts:3 → '),
      ],
      builtInline: [
        {
          ...react(),
          "utils/dist/index.js": `export const total = () => { throw new Error('built') };\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${btoa(JSON.stringify(mapping))}\n`,
          "utils/src/money.ts": "",
          "src/Card.jsx": `import { total } from "../utils/dist/index.js"; export default () => <p>{total()}</p>;`,
        },
        "error",
        expect.stringContaining('"built" at builtInline/utils/src/money.ts:3 → '),
      ],
      lostMap: [
        {
          ...react(),
          "utils/index.js": "export const total = 4;\n//# sourceMappingURL=index.js.map\n",
          "utils/index.js.map": "version https://git-lfs.github.com/spec/v1\n",
          "src/Card.jsx": card("total", 4, `import { total } from "../utils/index.js";`),
        },
        "pass",
      ],
    },
    "what is not built, not listed or not there": {
      ungenerated: [
        {
          ...react(),
          ".gitignore": "*.log\n/src/routes\nsrc/gen/\n",
          "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
          "src/enums.js": `import { Kind } from "./gen/role.js"; export const kind = Kind.NOT_NEW;`,
          "src/Card.jsx": card(
            "[`${home()}`, posts.map(({ title }) => title).length, typeof Page.edit.form(), kind, new Client.Prisma() instanceof Object]",
            ["home 1", 20, "object", "NOT_NEW", true],
            `import Page, { home, rows as posts } from "@/routes/web"; import * as Client from ".prisma/client"; import { kind } from "./enums";`,
          ),
        },
        "pass",
        expect.stringMatching(/^Not generated yet, so .*: Prisma's client\. Run: npx prisma generate$/),
        expect.stringMatching(/^Not generated yet, so .*: (src\/(routes\/web|gen\/role\.js)(, |\. )){2}Run the script/),
      ],
      typoInGenerated: [
        {
          ...react(),
          ".gitignore": "/src/gen\n",
          "src/gen/client.jsx": "export const Client = 1;",
          "src/Card.jsx": `import { Client } from "./gen/cleint";\nexport default () => <p>{Client}</p>;\n`,
        },
        "error",
        expect.stringContaining("→ src/gen has no such file, but client.jsx."),
      ],
      ungeneratedAndMissing: [
        {
          ...react(),
          ".gitignore": "/src/gen\n",
          "src/Card.jsx": `import { Role } from "./gen/users";\nimport format from "date-fnz";\nexport default () => <p>{format(Role.ADMIN)}</p>;\n`,
        },
        "error",
        expect.stringMatching(/^"date-fnz" does not resolve.* → (?!Run the script)/),
        expect.stringMatching(/^Not generated yet, .*: src\/gen\/users\./),
      ],
      unbuilt: [
        {
          ...react({ "@acme/ui": "*" }),
          "packages/ui/package.json": JSON.stringify({
            exports: { "./*": "./dist/*.js" },
            scripts: { build: "tsc" },
          }),
          "packages/ui/src/button/button.jsx": "",
          "src/Card.jsx": missing("@acme/ui/button"),
        },
        "error",
        expect.stringContaining("→ Build that package first, in unbuilt/packages/ui: npm run build"),
      ],
      unbuiltSheet: [
        {
          ...MISSING,
          "packages/ui/package.json": JSON.stringify({ scripts: { build: "sass" } }),
          "src/main.jsx": `import "@acme/ui/theme.css";`,
          "src/Card.jsx": PLAIN,
        },
        "pass",
        "Measured without @acme/ui/theme.css, which does not resolve. Build that package first, in unbuiltSheet/packages/ui: pnpm run build",
      ],
      unbuiltScript: [
        {
          ...MISSING,
          "packages/lib/package.json": JSON.stringify({ scripts: { "build:lib": "tsc" } }),
          "Card.jsx": missing("@acme/lib"),
        },
        "error",
        expect.stringContaining("→ Build that package first, in unbuiltScript/packages/lib: pnpm run build:lib"),
      ],
      alias: [
        {
          ...react(),
          "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./nowhere/*"] } } }),
          "src/Card.jsx": missing("@/x"),
        },
        "error",
        expect.stringContaining("→ tsconfig.json maps it to nowhere/x, which does not exist."),
      ],
      ofSibling: [
        {
          ...MISSING,
          "packages/ui/package.json": "{}",
          "packages/ui/date.js": `import { format } from "date-fns";\nexport const day = format;\n`,
          "Card.jsx": `import { day } from "./packages/ui/date";\nexport default () => <p>{day()}</p>;\n`,
        },
        "error",
        expect.stringContaining("→ Run in ofSibling/packages/ui: pnpm add date-fns"),
      ],
      unlisted: [
        { ...MISSING, "Card.jsx": missing("date-fns/format") },
        "error",
        expect.stringContaining("→ Run in unlisted: pnpm add date-fns"),
      ],
      dynamic: [
        {
          ...MISSING,
          "Card.jsx": `import { lazy } from "react";\nconst Chart = lazy(() => import("date-fns/format"));\nexport default () => <Chart />;\n`,
        },
        "error",
        expect.stringContaining("→ Run in dynamic: pnpm add date-fns"),
      ],
      listed: [
        { ...MISSING, "Card.jsx": missing("@acme/listed/x") },
        "error",
        expect.stringContaining("→ Run: pnpm install"),
      ],
      unlinked: [
        {
          ...MISSING,
          "packages/new/package.json": JSON.stringify({ name: "@acme/new" }),
          "Card.jsx": missing("@acme/new"),
        },
        "error",
        expect.stringContaining("→ List unlinked/packages/new in unlinked/package.json, then run: pnpm install"),
      ],
      movedAway: [
        { ...MISSING, "Card.jsx": missing("@acme/moved") },
        "error",
        expect.stringContaining("→ Restore movedAway/packages/moved, its folder."),
      ],
    },
    "files that cannot be read": {
      folderImport: [
        {
          ...MISSING,
          "app/utils/a.js": `export const name = "a";\n`,
          "Card.jsx": card("name", "a", `import { name } from "utils/a";`),
        },
        "pass",
      ],
      loader: [
        { ...MISSING, "Card.jsx": missing("raw-loader!./a.txt") },
        "error",
        expect.stringContaining("→ Loaders of webpack do not run here."),
      ],
      brokenJson: [
        { ...MISSING, "data.json": `{\n  "a": 1,\n  "b" 2\n}\n`, "Card.jsx": missing("./data.json") },
        "error",
        expect.stringMatching(/^Syntax error: .* at brokenJson\/data\.json:3 /),
      ],
      brokenManifest: [
        { "package.json": `{\n  "dependencies": { "react": "*" }\n  "a": 1\n}\n`, "Card.jsx": PLAIN },
        "error",
        expect.stringMatching(/^Syntax error: .* at brokenManifest\/package\.json:3 /),
      ],
      otherFile: [
        { ...MISSING, "utilities.js": "", "Card.jsx": missing("./utils") },
        "error",
        expect.stringMatching(/ at otherFile\/Card\.jsx:1 → The project folder has no such file, but utilities\.js\. /),
      ],
      folderFile: [
        { ...MISSING, "app/utils/a.js": "", "Card.jsx": missing("utils/b") },
        "error",
        expect.stringContaining("→ app/utils has no such file. Correct the import"),
      ],
    },
  });
});
