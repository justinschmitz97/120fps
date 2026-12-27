import { readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  byName,
  commitAll,
  git,
  manifest,
  measure,
  OUTSIDE,
  preload,
  run,
  reportsOf,
  tempDir,
  write,
  type Files,
} from "./files.js";

const view = (text: string) => `export default function View() { return <p>${text}</p>; }\n`;

/** As if the run had taken five minutes already: everything that changed is listed, and nothing is measured. */
const LATE = preload("const now = performance.now.bind(performance); performance.now = () => now() + 300_000;");
const REASONS = {
  changed: /^Changed, but no component is started after 4 minutes/,
  user: /^Uses code that changed.* none is started after 60 s/,
  unused: /^Changed, but no component is known to use it/,
  frame: /^Changed, but only the frame around the pages uses it/,
  shared: /^Changed, and every page gets it/,
  output: /^Changed, but left out as build output/,
  packages: /^Cannot be compared/,
};

/** What the run lists, and why. */
async function listed(cwd: string, ...args: string[]) {
  const { code, reports, output } = reportsOf(await run(cwd, [...args, "--json"], LATE));
  expect(code, output).toBe(0);
  return byName(reports).map(({ file, error }) => {
    const [reason] = Object.entries(REASONS).find(([, message]) => message.test(error!.message)) ?? [error!.message];
    return `${file} ${reason}`;
  });
}

interface Example {
  files: Files;
  /** Gets another line at its end. */
  edited?: string[];
  added?: Files;
  config?: string[];
  expected: string[];
}

describe.concurrent("without a file, 120fps lists what a change affects", { timeout: 600_000 }, () => {
  const examples: Record<string, Example> = {
    "changed and new components and the users of what changed, but no tests": {
      files: {
        "Changed.tsx": view("old"),
        "Deleted.tsx": view("gone"),
        "Same.tsx": view("same"),
        "Changed.test.tsx": view("old"),
        "Old.svelte": "old",
        "e2e/shop.spec.ts": "old",
        "format.ts": "export const format = () => 1;\n",
        "useTotal.ts": `import { format } from "./format";\nexport const useTotal = format;\n`,
        "Total.tsx": `import { useTotal } from "./useTotal";\n${view("total")}`,
        "pnpm-lock.yaml": "",
        "vite.config.ts": "",
      },
      edited: ["Changed.tsx", "Changed.test.tsx", "Old.svelte", "e2e/shop.spec.ts", "format.ts"],
      added: {
        "Untracked.tsx": view("untracked"),
        "Legacy.js": view("jsx in js"),
        "constants.js": "export const LIMIT = 1;\n",
        "pnpm-lock.yaml": "new",
        "vite.config.ts": "new",
        // Nothing in .gitignore names it.
        "node_modules/dep/index.js": "old",
      },
      expected: [
        "Changed.tsx changed",
        "constants.js unused",
        "Legacy.js changed",
        "Old.svelte changed",
        "pnpm-lock.yaml packages",
        "Total.tsx user",
        "Untracked.tsx changed",
        "vite.config.ts packages",
      ],
    },
    "users in other packages, behind barrels and auto-imports": {
      files: {
        "packages/utils/package.json": `{ "name": "@acme/utils", "main": "dist/index.js" }`,
        "packages/utils/src/index.ts": `export * from "./money";\n`,
        "packages/utils/src/money.ts": "export const price = 1;\n",
        "packages/ui/package.json": `{ "name": "@acme/ui", "exports": { "./button": "./dist/PushButton.js" } }`,
        "packages/ui/src/PushButton.tsx": view("button"),
        "packages/ui/src/theme.css": "a { color: red }\n",
        "templates/{{name}}.ts": "export {};\n",
        "apps/shop/Toolbar.tsx": `import { PushButton } from "@acme/ui/button";\n${view("toolbar")}`,
        "apps/shop/Cart.tsx": `import { price } from "@acme/utils";\n${view("cart")}`,
        "apps/shop/App.tsx": `import "@acme/ui/src/theme.css";\n${view("app")}`,
        "apps/nuxt/package.json": manifest({ nuxt: "*" }),
        "apps/nuxt/composables/useTotal.ts": "export const useTotal = () => 1;\n",
        "apps/nuxt/Total.vue": "<template>{{ useTotal() }}</template>\n",
        "apps/nuxt/Other.vue": "<template>{{ useTotals() }}</template>\n",
      },
      edited: [
        ...["packages/utils/src/money.ts", "packages/ui/src/PushButton.tsx", "packages/ui/src/theme.css"],
        ...["templates/{{name}}.ts", "apps/nuxt/composables/useTotal.ts"],
      ],
      expected: [
        "apps/nuxt/Total.vue user",
        "apps/shop/App.tsx user",
        "apps/shop/Cart.tsx user",
        "apps/shop/Toolbar.tsx user",
        "packages/ui/src/PushButton.tsx changed",
        "templates/{{name}}.ts unused",
      ],
    },
    "users through components, composables and the app's entry": {
      files: {
        "shop/Price.tsx": view("price"),
        "shop/Card.tsx": `import Price from "./Price";\n${view("card")}`,
        "shop/Grid.tsx": `const Card = lazy(() => import("./Card"));\n${view("grid")}`,
        // Its own Price, not the changed one.
        "other/Tile.tsx": `import Price from "./Price";\n${view("tile")}`,
        "other/Price.tsx": view("other"),
        "vue/Badge.vue": "<template>a</template>\n",
        "vue/Row.vue": `<script setup>import Badge from "./Badge.vue";</script>\n`,
        "web/package.json": "{}",
        "web/index.html": `<script type="module" src="/src/main.tsx"></script>\n`,
        "web/src/main.tsx": `import App from "./App";\nimport "./main.css";\ncreateRoot(root).render(<App />);\n`,
        "web/src/App.tsx": view("app"),
        "web/src/main.css": "a { color: red }\n",
        "nuxt/package.json": manifest({ nuxt: "*" }),
        "nuxt/composables/use-money.ts": "export default () => 1;\n",
        "nuxt/composables/price.ts": "const usePrice = () => useMoney();\nexport { usePrice };\n",
        "nuxt/pages/Shop.vue": "<template>{{ usePrice() }}</template>\n",
        "nuxt/components/base/Tag.vue": "<template>a</template>\n",
        "nuxt/pages/About.vue": "<template><LazyBaseTag /></template>\n",
      },
      edited: [
        ...["shop/Price.tsx", "vue/Badge.vue", "web/src/main.css"],
        ...["nuxt/composables/use-money.ts", "nuxt/components/base/Tag.vue"],
      ],
      expected: [
        "nuxt/components/base/Tag.vue changed",
        "nuxt/pages/About.vue user",
        "nuxt/pages/Shop.vue user",
        "shop/Card.tsx user",
        "shop/Grid.tsx user",
        "shop/Price.tsx changed",
        "vue/Badge.vue changed",
        "vue/Row.vue user",
        "web/src/App.tsx user",
        "web/src/main.css shared",
      ],
    },
    "the pages for a stylesheet of the whole app, and never the files around them": {
      files: {
        "web/package.json": manifest({ next: "*" }),
        "web/app/layout.tsx": `import "./globals.css";\nimport { Header } from "../components/Header";\n${view("layout")}`,
        "web/app/globals.css": "a { color: red }\n",
        "web/app/about/page.tsx": view("about"),
        "web/app/page.tsx": view("start"),
        "web/components/Header.tsx": view("header"),
        "old/package.json": manifest({ next: "*" }),
        "old/pages/_app.tsx": `import "../site.css";\nimport { nav } from "../nav";\n${view("app")}`,
        "old/pages/_document.tsx": `import { nav } from "../nav";\n${view("document")}`,
        "old/pages/about.tsx": view("about"),
        "old/pages/index.tsx": view("start"),
        "old/pages/api/icon.tsx": view("icon"),
        "old/site.css": "a { color: red }\n",
        "old/nav.ts": "export const nav = 1;\n",
        "old/unused.ts": "export {};\n",
      },
      edited: ["web/app/globals.css", "old/site.css", "old/nav.ts", "old/unused.ts"],
      expected: [
        "old/nav.ts frame",
        "old/pages/about.tsx user",
        "old/pages/index.tsx user",
        "old/site.css shared",
        "old/unused.ts unused",
        "web/app/about/page.tsx user",
        "web/app/globals.css shared",
        "web/app/page.tsx user",
        "web/components/Header.tsx user",
      ],
    },
    "users that import it in any way, whatever git is set to": {
      files: {
        "esm/hooks/index.ts": `export * from "./size.js";\n`,
        "esm/hooks/size.ts": "export const size = 1;\n",
        "esm/hooks/Inside.tsx": `import { size } from ".";\n${view("inside")}`,
        "esm/Outside.tsx": `import { size } from "./hooks/index.js";\n${view("outside")}`,
        "sass/_vars.scss": "$gap: 1px;\n",
        "sass/card.scss": `@use "./vars";\n`,
        "sass/Card.tsx": `import "./card.scss";\n${view("card")}`,
        "sass/vars.ts": "",
        "sass/Other.tsx": `import "./vars";\n${view("other")}`,
        "css/base.css": "a { color: red }\n",
        "css/page.css": `@import "base.css";\n`,
        "css/Page.tsx": `import "./page.css";\n${view("page")}`,
        "data/rows.json": "[]",
        "data/List.tsx": `import rows from "./rows.json";\n${view("list")}`,
        "data/README.md": "Rows",
        "map/zoom.ts": "export const zoom = 1;\n",
        "map/Marker.tsx": `import { zoom } from "./zoom";\ncreateRoot(pin).render(<b />);\n${view("marker")}`,
        "map/Map.tsx": `import Marker from "./Marker";\n${view("map")}`,
        "package.json": manifest({ nuxt: "*" }),
        "nuxt/components/(a/c++.vue": "<template>a</template>\n",
        "nuxt/components/Chart.client.vue": "<template>a</template>\n",
        "nuxt/pages/Stats.vue": "<template><Chart /></template>\n",
      },
      config: ["color.ui", "grep.lineNumber"],
      edited: [
        ...["esm/hooks/size.ts", "sass/_vars.scss", "css/base.css", "data/rows.json", "data/README.md", "map/zoom.ts"],
        ...["nuxt/components/(a/c++.vue", "nuxt/components/Chart.client.vue"],
      ],
      expected: [
        "css/Page.tsx user",
        "data/List.tsx user",
        "esm/hooks/Inside.tsx user",
        "esm/Outside.tsx user",
        "map/Map.tsx user",
        "map/Marker.tsx user",
        "nuxt/components/(a/c++.vue changed",
        "nuxt/components/Chart.client.vue changed",
        "nuxt/pages/Stats.vue user",
        "sass/Card.tsx user",
      ],
    },
  };

  it.each(Object.entries(examples))("%s", async (_, { files, edited = [], added = {}, config = [], expected }) => {
    const root = commitAll(tempDir(files));
    for (const setting of config) git(root, "config", setting, "true");
    write(root, { ...Object.fromEntries(edited.map((name) => [name, `${files[name]}\n`])), ...added });
    if (files["Deleted.tsx"]) rmSync(path.join(root, "Deleted.tsx"));
    expect(await listed(root)).toEqual(expected);
  });

  it("the components that a changed rule of a global sheet is for, after the page", async () => {
    const rules = ".card li b { color: red }\n@layer components { .btn { @apply px-2 } }\n.other { color: blue }\n";
    const root = commitAll(
      tempDir({
        "package.json": manifest({ react: "*" }),
        "src/main.jsx": `import "./index.css";\nimport App from "./App";\ncreateRoot(root).render(<App />);\n`,
        "src/index.css": `/* old */\n${rules}`,
        "src/App.jsx": "export default () => <main />;\n",
        "src/Btn.jsx": `export default () => <button className="btn">a</button>;\n`,
        "src/Card.jsx": `export default () => <ul className="wide card"><li><b>a</b></li></ul>;\n`,
        "src/List.jsx": "export default () => <ul><li><b>a</b></li></ul>;\n",
        "src/Other.jsx": `export default () => <p className="other">a</p>;\n`,
      }),
    );
    const changed = rules
      .replace("red", "tan")
      .replace("px-2", "px-4")
      .replace(".other { color: blue }", ".other{\n  color:blue\n}");
    write(root, { "src/index.css": changed });
    expect(await listed(root)).toEqual([
      ...["src/App.jsx user", "src/Btn.jsx user", "src/Card.jsx user"],
      "src/index.css shared",
    ]);
  });

  it("build output of a branch by its name only, the same from a subfolder and without a local main", async () => {
    const names = ["src/components/build/Status.tsx", "features/build/Feat.tsx", "features/build/Feat.test.tsx"];
    const files = Object.fromEntries(names.map((name) => [name, view("old")]));
    const root = commitAll(tempDir({ ...files, "src/components/Main.tsx": view("main") }));
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(root, "checkout", "-qb", "feature");
    git(root, "branch", "-qD", "main");
    write(root, Object.fromEntries(names.map((name) => [name, view("new")])));
    git(root, "commit", "-qam", "change");
    const cwd = path.join(root, "src/components");
    expect(await listed(cwd, "--vs", "main")).toEqual([
      "../../features/build/Feat.tsx output",
      "build/Status.tsx changed",
    ]);
  });

  it("the users in a large repository without reading its files once for each of them", async () => {
    const tags = Array.from({ length: 300 }, (_, at) => [
      `components/Box${at}.vue`,
      `<template><Box${at - 1} /></template>\n`,
    ]);
    const files: Files = { "package.json": manifest({ nuxt: "*" }), ...Object.fromEntries(tags) };
    const root = commitAll(tempDir(files));
    write(root, { "components/Box0.vue": `${files["components/Box0.vue"]}\n` });
    const count = `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
      const { readFileSync } = fs; let reads = 0;
      fs.readFileSync = (file, ...rest) => { if (String(file).endsWith("Box7.vue")) reads++; return readFileSync(file, ...rest); };
      syncBuiltinESMExports(); process.on("exit", () => fs.writeSync(2, "reads: " + reads));`;
    const { NODE_OPTIONS } = LATE;
    const { stdout, stderr } = await run(root, [], { NODE_OPTIONS: `${NODE_OPTIONS} ${preload(count).NODE_OPTIONS}` });
    expect(stdout).toContain("No component to measure compared with the last commit; 300 skipped");
    expect(Number(/reads: (\d+)/.exec(stderr)![1])).toBeLessThan(5);
  });

  it("what no component uses, without a browser, and clears the temp folder of what it and a dead run left", async () => {
    const temp = tempDir({ "120f999999999-dead/leftover": "", "other/kept": "" }, OUTSIDE);
    const root = commitAll(tempDir({ "theme.css": "a { color: red }\n" }));
    const nothing = await measure(root);
    expect(nothing, nothing.output).toMatchObject({
      code: 0,
      reports: [{ verdict: "skip", error: { message: "No component changed since the last commit." } }],
    });
    write(root, { "theme.css": "a { color: blue }\n" });
    const { stdout, output } = await run(root, [], { TEMP: temp, TMP: temp, TMPDIR: temp });
    expect(stdout, output).toContain("SKIP  theme.css  Changed, but no component is known to use it.");
    expect(readdirSync(temp).filter((name) => name !== "120fps-compile-cache")).toEqual(["other"]);
  });

  it("nothing outside of a repository, or for a ref that git does not know", async () => {
    const empty = await run(tempDir({ "notes.txt": "" }, OUTSIDE), []);
    expect(empty.stderr, empty.output).toMatch(
      /nothing to measure here\.\s+→ Run 120fps in the folder of your project/,
    );
    const root = tempDir({ "View.tsx": view("old") }, OUTSIDE);
    const without = await run(root, []);
    expect(without.stderr, without.output).toMatch(
      /needs git and a repository[^]*without comparing: .*120fps View\.tsx/,
    );
    commitAll(root);
    const unknown = await run(root, ["--vs", "mian"]);
    expect(unknown.stderr, unknown.output).toContain('no common commit with "mian"');
    expect([without.code, unknown.code]).toEqual([2, 2]);
  });
});
