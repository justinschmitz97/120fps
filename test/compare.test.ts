import { rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Sample } from "../src/types.js";
import { compareSamples, looksChanged, withStatus } from "../src/compare.js";
import { changesSince } from "../src/changes.js";
import { isComponent } from "../src/component-files.js";
import { toMetric } from "../src/verdict.js";
import type { Finding } from "../src/types.js";
import { tempDir, write } from "./files.js";
import { commitAll, git } from "./git.js";

const samples = (...totals: number[]): Sample[] =>
  totals.map((total) => ({ total, script: total, layout: 0, layouts: 0 }));
const around = (center: number) =>
  samples(...[0, 1, -1, 2, -2, 1, 0, -1, 2, 0, 1, -2].map((offset) => center + offset * center * 0.01));

it.each([
  ["build/Gen.tsx", false],
  ["coverage/Report.jsx", false],
  ["src/build/Gen.tsx", true],
  ["src/Table.test.tsx", false],
  ["src/__mocks__/Table.tsx", false],
])("takes %s for a component: %s", (file, expected) => {
  expect(isComponent(path.resolve(file), path.resolve("."))).toBe(expected);
});

it("knows the build output of a package below a folder of sources", () => {
  const root = tempDir({ "components/table/package.json": "{}", "components/chart/dist/Bar.tsx": "", "app/.git": "" });
  const start = process.cwd();
  process.chdir(root);
  // The name of the git top does not make its folders sources.
  const files = ["components/table/dist/Row.jsx", "components/chart/dist/Bar.tsx", "app/tools/dist/Gen.tsx"];
  const taken = files.map((file) => isComponent(path.join(root, file), root));
  process.chdir(start);
  expect(taken).toEqual([false, true, false]);
});

describe("comparing timings", () => {
  it.each([
    ["the same numbers", "same", around(20), around(20)],
    ["clearly slower", "slower", around(40), around(20)],
    ["clearly faster", "faster", around(20), around(40)],
    [
      "noise that mixes both sides",
      "same",
      samples(10, 30, 14, 26, 18, 22, 34, 12),
      samples(32, 12, 28, 16, 24, 20, 10, 30),
    ],
    ["one outlier", "same", samples(20, 21, 19, 20, 500, 20), samples(20, 21, 19, 20, 20, 21)],
    ["1 ms more in a tiny component", "same", around(2.1), around(1.1)],
    ["over 2 ms more in a tiny component", "slower", around(2.9), around(0.4)],
    ["less than 1 ms more", "same", around(3.2), around(2.3)],
    ["half as much again, but less than 2 ms", "same", around(3.9), around(2.6)],
    ["less than 2 ms more", "same", around(11.8), around(10)],
    ["less than 10 % more", "same", around(215), around(200)],
    ["a jump with one stray round", "slower", samples(44, 45, 43, 44, 46), samples(2, 2, 50, 2, 2)],
    ["a jump seen in only three rounds", "slower", samples(200, 201, 202), samples(100, 101, 102)],
  ])("reports %s as %s", (_, change, after, before) => {
    expect(compareSamples(after, before).change).toBe(change);
  });

  it.each([
    ["a little over the budget", false, around(54), []],
    ["clearly over it", true, around(57), []],
    ["clearly over it, though its rounds differ by more", true, samples(40, 50, 70, 80, 90), []],
    ["a little over it and no slower than before", false, around(54), around(54)],
    ["clearly over it and no slower than before", true, around(57), around(57)],
  ])("judges a metric %s", (_, fails, after, before) => {
    expect(toMetric({ name: "mount", kind: "mount", after, before } as never, { mount: 50 }).fails).toBe(fails);
  });

  it("asks for a closer look before it is certain, but not on two samples", () => {
    const [after, before] = [samples(13, 14, 15), samples(10, 11, 12)];
    expect(compareSamples(after, before)).toEqual({ before: 11, change: "same" });
    expect(looksChanged(after, before)).toBe(true);
    expect(looksChanged(samples(40, 41), samples(10, 11))).toBe(false);
  });
});

describe("the status of a cause", () => {
  const cause = (id: Finding["id"], title: string, ms = 40, file = "Table.tsx"): Finding => {
    return { id, title, ms, metric: "", fix: "", at: { file, line: 1 } };
  };
  const leak = (kind: string, file?: string) => cause("leak", `Every mount leaves a ${kind} behind`, 0, file);
  const nested = (name: string) => cause("superlinear", `Cost grows faster than \`rows\`: 4× the …, mostly in ${name}`);
  const unnamed = {
    ...cause("superlinear", "Cost grows faster than `rows`: 4× the items take 6× as long"),
    at: undefined,
  };
  const heavy = (name: string, size = 400) => cause("heavy-import", `Pulls in ${size} kB of ${name} (unminified)`);
  const wasted = (name: string, times = 400) => cause("wasted-renders", `${name} re-renders ${times}× with nothing …`);

  it.each([
    ["the same function", "remaining", nested("findRow"), nested("findRow")],
    ["another function", "new", nested("sortRows"), nested("findRow")],
    ["one that was not seen before", "remaining", nested("findRow"), unnamed],
    ["one that is not seen now", "remaining", unnamed, nested("findRow")],
    ["the same one at twice its cost", "new", { ...nested("findRow"), ms: 90 }, nested("findRow")],
    ["the same one on a slower page", "remaining", { ...nested("findRow"), ms: 76 }, nested("findRow")],
    ["another component in the same file", "new", wasted("Cell"), wasted("Row")],
    ["another part of the same .vue file", "new", nested("The setup of A.vue"), nested("The template of A.vue")],
    ["a component that renders less often", "remaining", wasted("Row", 80), wasted("Row")],
    ["another kind of leak in the same file", "new", leak("setInterval"), leak('"resize" listener')],
    ["another package behind the same file", "new", heavy("chart.js"), heavy("moment")],
    ["a package that became smaller", "remaining", heavy("moment", 310), heavy("moment")],
    [
      "a leak in a file that has moved",
      "remaining",
      leak("setInterval", "new/size.ts"),
      leak("setInterval", "size.ts"),
    ],
    ["the same leak in another file", "new", leak("setInterval", "Row.tsx"), leak("setInterval", "size.ts")],
  ])("of %s is %s", (_, status, now, before) => {
    const origin = (file: string) => (file === "new/size.ts" ? "size.ts" : file);
    const found = withStatus([now], [before], origin).map(({ status, title }) => [status, title]);
    expect(found).toEqual([
      [status, now.title],
      ...(status === "new" && now.ms === before.ms ? [["fixed", before.title]] : []),
    ]);
  });
});

describe("what changed since a ref", () => {
  const start = process.cwd();
  afterEach(() => process.chdir(start));

  const view = (text: string) => `export default function View() { return <p>${text}</p>; }\n`;

  function repository(files: Record<string, string>): string {
    const root = tempDir(files);
    commitAll(root);
    process.chdir(root);
    return root;
  }

  it("lists changed and new components, their users, and keeps the old contents", () => {
    const root = repository({
      "Changed.tsx": view("old"),
      "Deleted.tsx": view("gone"),
      "Same.tsx": view("same"),
      "Changed.test.tsx": view("old"),
      "format.ts": "export const format = () => 1;\n",
      "useTotal.ts": `import { format } from "./format";\nexport const useTotal = format;\n`,
      "Total.tsx": `import { useTotal } from "./useTotal";\n${view("total")}`,
    });
    rmSync(path.join(root, "Deleted.tsx"));
    write(root, {
      "Changed.tsx": view("new"),
      "Changed.test.tsx": view("new"),
      "format.ts": "export const format = () => 2;\n",
      "Staged.tsx": view("staged"),
      "Untracked.tsx": view("untracked"),
      "Legacy.js": view("jsx in js"),
      "constants.js": "export const LIMIT = 1;\n",
    });
    git(root, "add", "Staged.tsx");

    const { components, affected, overlay } = changesSince("HEAD");
    const names = (files: string[]) => files.map((file) => path.relative(root, file)).sort();
    expect(names(components)).toEqual(["Changed.tsx", "Legacy.js", "Staged.tsx", "Untracked.tsx"]);
    expect(names(affected().users)).toEqual(["Total.tsx"]);
    expect(overlay.get(path.join(root, "Changed.tsx"))).toBe(view("old"));
    expect(overlay.get(path.join(root, "Untracked.tsx"))).toBeNull();
    expect(overlay.get(path.join(root, "Same.tsx"))).toBeUndefined();
    write(root, { "Changed.tsx": `// Zero.\n${view("old")}\n// One.\n// Two.\n` });
    expect(overlay.editedLine(path.join(root, "Changed.tsx"))).toBe(3);
  });

  it("follows changes through packages, barrels and auto-imports, and names what no component uses", () => {
    const files = {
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
      "apps/nuxt/package.json": `{ "dependencies": { "nuxt": "*" } }`,
      "apps/nuxt/composables/useTotal.ts": "export const useTotal = () => 1;\n",
      "apps/nuxt/Total.vue": "<template>{{ useTotal() }}</template>\n",
      "apps/nuxt/Other.vue": "<template>{{ useTotals() }}</template>\n",
    };
    const root = repository(files);
    for (const name of [
      "packages/utils/src/money.ts",
      "packages/ui/src/PushButton.tsx",
      "packages/ui/src/theme.css",
      "templates/{{name}}.ts",
      "apps/nuxt/composables/useTotal.ts",
    ])
      write(root, { [name]: `${files[name as keyof typeof files]}\n` });
    const { users, unused } = changesSince("HEAD").affected();
    const names = (list: string[]) => list.map((file) => path.relative(root, file).replaceAll("\\", "/")).sort();
    expect(names(users)).toEqual([
      "apps/nuxt/Total.vue",
      "apps/shop/App.tsx",
      "apps/shop/Cart.tsx",
      "apps/shop/Toolbar.tsx",
    ]);
    expect(names(unused)).toEqual(["templates/{{name}}.ts"]);
  });

  it("lists every component a change reaches, through components, composables and the app's entry", () => {
    const files = {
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
      "nuxt/package.json": `{ "dependencies": { "nuxt": "*" } }`,
      "nuxt/composables/use-money.ts": "export default () => 1;\n",
      "nuxt/composables/price.ts": "const usePrice = () => useMoney();\nexport { usePrice };\n",
      "nuxt/pages/Shop.vue": "<template>{{ usePrice() }}</template>\n",
      "nuxt/components/base/Tag.vue": "<template>a</template>\n",
      "nuxt/pages/About.vue": "<template><LazyBaseTag /></template>\n",
    };
    const root = repository(files);
    const changed = ["shop/Price.tsx", "vue/Badge.vue", "web/src/main.css"];
    for (const name of [...changed, "nuxt/composables/use-money.ts", "nuxt/components/base/Tag.vue"])
      write(root, { [name]: `${files[name as keyof typeof files]}\n` });

    const { users } = changesSince("HEAD").affected();
    expect(users.map((file) => path.relative(root, file).replaceAll("\\", "/")).sort()).toEqual([
      "nuxt/pages/About.vue",
      "nuxt/pages/Shop.vue",
      "shop/Card.tsx",
      "shop/Grid.tsx",
      "vue/Row.vue",
      "web/src/App.tsx",
    ]);
  });

  /** What a change of some of these files affects, by its short name. */
  function affectedBy(files: Record<string, string>, changed: string[], config: string[] = []) {
    const root = repository(files);
    for (const setting of config) git(root, "config", setting, "true");
    for (const name of changed) write(root, { [name]: `${files[name]}\n` });
    const { users, unused, framing } = changesSince("HEAD").affected();
    const short = (list: string[]) => list.map((file) => path.relative(root, file).replaceAll("\\", "/"));
    return { users: short(users), unused: short(unused), framing: short(framing) };
  }

  it("takes the pages for a stylesheet of the whole app, and never the files around them", () => {
    const files = {
      "web/package.json": `{ "dependencies": { "next": "*" } }`,
      "web/app/layout.tsx": `import "./globals.css";\nimport { Header } from "../components/Header";\n${view("layout")}`,
      "web/app/globals.css": "a { color: red }\n",
      "web/app/about/page.tsx": view("about"),
      "web/app/page.tsx": view("start"),
      "web/components/Header.tsx": view("header"),
      "old/package.json": `{ "dependencies": { "next": "*" } }`,
      "old/pages/_app.tsx": `import "../site.css";\nimport { nav } from "../nav";\n${view("app")}`,
      "old/pages/_document.tsx": `import { nav } from "../nav";\n${view("document")}`,
      "old/pages/about.tsx": view("about"),
      "old/pages/index.tsx": view("start"),
      "old/pages/api/icon.tsx": view("icon"),
      "old/site.css": "a { color: red }\n",
      "old/nav.ts": "export const nav = 1;\n",
      "old/unused.ts": "export {};\n",
    };
    const changed = ["web/app/globals.css", "old/site.css", "old/nav.ts", "old/unused.ts"];
    const { users, unused, framing } = affectedBy(files, changed);
    expect(users.filter((file) => file.startsWith("web"))).toEqual([
      "web/app/page.tsx",
      "web/app/about/page.tsx",
      "web/components/Header.tsx",
    ]);
    expect(users.filter((file) => file.startsWith("old"))).toEqual(["old/pages/index.tsx", "old/pages/about.tsx"]);
    expect([unused, framing]).toEqual([["old/nav.ts", "old/unused.ts"], ["old/nav.ts"]]);
  });

  it("knows the ways to write an import, whatever git is set to", () => {
    const files = {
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
      "package.json": `{ "dependencies": { "nuxt": "*" } }`,
      "nuxt/components/(a/c++.vue": "<template>a</template>\n",
      "nuxt/components/Chart.client.vue": "<template>a</template>\n",
      "nuxt/pages/Stats.vue": "<template><Chart /></template>\n",
    };
    const data = ["data/rows.json", "data/README.md", "map/zoom.ts"];
    const changed = ["esm/hooks/size.ts", "sass/_vars.scss", "css/base.css", ...data];
    const names = ["nuxt/components/(a/c++.vue", "nuxt/components/Chart.client.vue"];
    const { users, unused } = affectedBy(files, [...changed, ...names], ["color.ui", "grep.lineNumber"]);
    expect(users.sort()).toEqual([
      "css/Page.tsx",
      "data/List.tsx",
      "esm/Outside.tsx",
      "esm/hooks/Inside.tsx",
      "map/Map.tsx",
      "map/Marker.tsx",
      "nuxt/pages/Stats.vue",
      "sass/Card.tsx",
    ]);
    expect(unused).toEqual([]);
  });

  it("reads a large repository once, not once for each file that a change reaches", () => {
    const names = Array.from({ length: 300 }, (_, index) => `Box${index}`);
    const tags = names.map((name, index) => [`components/${name}.vue`, `<template><Box${index - 1} /></template>\n`]);
    const files = { "package.json": `{ "dependencies": { "nuxt": "*" } }`, ...Object.fromEntries(tags) };
    const started = Date.now();
    expect(affectedBy(files, ["components/Box0.vue"]).users).toHaveLength(299);
    // One search each took over 20 seconds.
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("sets apart what it cannot compare, lists Svelte files and passes over tests", () => {
    const names = ["pnpm-lock.yaml", "vite.config.ts", "Old.svelte", "e2e/shop.spec.ts"];
    const root = repository(Object.fromEntries(names.map((name) => [name, "old"])));
    write(root, Object.fromEntries(names.map((name) => [name, "new"])));
    // Nothing in .gitignore names it.
    write(root, { "node_modules/dep/package.json": "{}", "node_modules/dep/index.js": "old" });

    const { components, affected, uncomparable } = changesSince("HEAD");
    const short = (files: string[]) => files.map((file) => path.relative(root, file)).sort();
    expect([short(components), affected().unused, short(uncomparable)]).toEqual([
      ["Old.svelte"],
      [],
      ["pnpm-lock.yaml", "vite.config.ts"],
    ]);
  });

  it("judges build folders the same from a subfolder and names the changed files it leaves out", () => {
    const names = ["src/components/build/Status.tsx", "features/build/Feat.tsx", "features/build/Feat.test.tsx"];
    const root = repository(Object.fromEntries(names.map((name) => [name, view("old")])));
    write(root, Object.fromEntries(names.map((name) => [name, view("new")])));
    process.chdir(path.join(root, "src/components"));

    const { components, leftOut } = changesSince("HEAD");
    expect(components).toEqual([path.join(root, "src/components/build/Status.tsx")]);
    expect(leftOut).toEqual([path.join(root, "features/build/Feat.tsx")]);
  });

  it("knows where a moved file was", () => {
    const root = repository({ "Card.tsx": view("card") });
    write(root, { "cards/Card.tsx": view("card") });
    git(root, "add", "-A");
    rmSync(path.join(root, "Card.tsx"));
    const { overlay } = changesSince("HEAD");
    const moved = path.join(root, "cards/Card.tsx");
    expect([overlay.origin(moved), overlay.get(moved)]).toEqual([path.join(root, "Card.tsx"), view("card")]);
  });

  it("finds the old version of a project that is open through a link", () => {
    const root = repository({ "View.tsx": view("old") });
    write(root, { "View.tsx": view("new") });
    const link = path.join(tempDir({}), "link");
    symlinkSync(root, link, "junction");
    expect(changesSince("HEAD").overlay.get(path.join(link, "View.tsx"))).toBe(view("old"));
  });

  it("counts commits on the branch and falls back to origin/<ref> when there is no local branch", () => {
    const root = repository({ "View.tsx": view("old") });
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(root, "checkout", "-qb", "feature");
    git(root, "branch", "-qD", "main");
    write(root, { "View.tsx": view("new") });
    git(root, "commit", "-qam", "change");

    expect(changesSince("main").components).toEqual([path.join(root, "View.tsx")]);
  });

  it("names a ref it cannot find", () => {
    repository({ "View.tsx": view("old") });
    expect(() => changesSince("mian")).toThrow(/no common commit with "mian"/);
  });

  it("says that comparing needs git outside a repository", () => {
    const root = tempDir({}, tmpdir());
    process.chdir(root);
    expect(() => changesSince("HEAD")).toThrow(/needs git and a repository/);
    process.chdir(start);
    rmSync(root, { recursive: true });
  });
});
