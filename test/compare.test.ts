import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Sample } from "../src/browser.js";
import { changesSince, compareSamples, isComponent, looksSlower } from "../src/compare.js";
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
    ["less than 2 ms more", "same", around(2.5), around(1)],
    ["less than 10 % more", "same", around(215), around(200)],
    ["a jump with one stray round", "slower", samples(44, 45, 43, 44, 46), samples(2, 2, 50, 2, 2)],
    ["a jump seen in only three rounds", "slower", samples(200, 201, 202), samples(100, 101, 102)],
  ])("reports %s as %s", (_, change, after, before) => {
    expect(compareSamples(after, before).change).toBe(change);
  });

  it("reports the median of the old version", () => {
    expect(compareSamples(samples(1), samples(30, 10, 20)).before).toBe(20);
  });

  it("asks for a closer look before it is certain, but not on two samples", () => {
    const [after, before] = [samples(13, 14, 15), samples(10, 11, 12)];
    expect(compareSamples(after, before).change).toBe("same");
    expect(looksSlower(after, before)).toBe(true);
    expect(looksSlower(samples(40, 41), samples(10, 11))).toBe(false);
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

    const { components, users, overlay } = changesSince("HEAD");
    const names = (files: string[]) => files.map((file) => path.relative(root, file)).sort();
    expect(names(components)).toEqual(["Changed.tsx", "Legacy.js", "Staged.tsx", "Untracked.tsx"]);
    expect(names(users)).toEqual(["Total.tsx"]);
    expect(overlay.get(path.join(root, "Changed.tsx"))).toBe(view("old"));
    expect(overlay.get(path.join(root, "Untracked.tsx"))).toBeNull();
    expect(overlay.get(path.join(root, "Same.tsx"))).toBeUndefined();
  });

  it("follows changes through packages, barrels and auto-imports, and names what no component uses", () => {
    const files = {
      "packages/utils/package.json": `{ "name": "@acme/utils", "main": "dist/index.js" }`,
      "packages/utils/src/index.ts": `export * from "./money";\n`,
      "packages/utils/src/money.ts": "export const price = 1;\n",
      "packages/ui/src/theme.css": "a { color: red }\n",
      "templates/{{name}}.ts": "export {};\n",
      "apps/shop/Cart.tsx": `import { price } from "@acme/utils";\n${view("cart")}`,
      "apps/shop/App.tsx": `import "@acme/ui/src/theme.css";\n${view("app")}`,
      "apps/nuxt/composables/useTotal.ts": "export const useTotal = () => 1;\n",
      "apps/nuxt/Total.vue": "<template>{{ useTotal() }}</template>\n",
      "apps/nuxt/Other.vue": "<template>{{ useTotals() }}</template>\n",
    };
    const root = repository(files);
    for (const name of [
      "packages/utils/src/money.ts",
      "packages/ui/src/theme.css",
      "templates/{{name}}.ts",
      "apps/nuxt/composables/useTotal.ts",
    ])
      write(root, { [name]: `${files[name as keyof typeof files]}\n` });
    const { users, unused } = changesSince("HEAD");
    const names = (list: string[]) => list.map((file) => path.relative(root, file).replaceAll("\\", "/")).sort();
    expect(names(users)).toEqual(["apps/nuxt/Total.vue", "apps/shop/Cart.tsx"]);
    expect(names(unused)).toEqual(["packages/ui/src/theme.css", "templates/{{name}}.ts"]);
  });

  it("sets apart what it cannot compare, lists Svelte files and passes over tests", () => {
    const names = ["pnpm-lock.yaml", "vite.config.ts", "Old.svelte", "e2e/shop.spec.ts"];
    const root = repository(Object.fromEntries(names.map((name) => [name, "old"])));
    write(root, Object.fromEntries(names.map((name) => [name, "new"])));

    const { components, unused, uncomparable } = changesSince("HEAD");
    const short = (files: string[]) => files.map((file) => path.relative(root, file)).sort();
    expect([short(components), unused, short(uncomparable)]).toEqual([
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
    expect(() => changesSince("HEAD")).toThrow(/needs a git repository/);
    process.chdir(start);
    rmSync(root, { recursive: true });
  });
});
