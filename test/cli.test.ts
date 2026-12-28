import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { CLI, FIXTURES, manifest, measure, OUTSIDE, preload, run, shown, tempDir, write } from "./files.js";

const SHOP = path.join(FIXTURES, "cli/shop");
const VERSION = JSON.parse(readFileSync(path.join(import.meta.dirname, "../package.json"), "utf8")).version;
const COMPONENT = "export default () => <p />;\n";
const slashed = (text: string) => text.replaceAll("\\", "/");

describe.concurrent("the command line", { timeout: 600_000 }, () => {
  it("answers --help and --version", async () => {
    const flags = ["--help", "--version", "-h", "-v"];
    const [help, version, h, v] = await Promise.all(flags.map((flag) => run(SHOP, [flag])));
    expect([h!.stdout, v!.stdout]).toEqual([help!.stdout, version!.stdout]);
    expect(help!.stdout).toMatch(/Exit code: 0 fine, 1 too slow.*2 could not measure/);
    expect(version!.stdout, version!.output).toBe(`${VERSION}\n`);
    expect([help!.code, version!.code], help!.output).toEqual([0, 0]);
  });

  it.each([
    ["pnpm-lock.yaml", "{}", true, "pnpm 120fps"],
    ["yarn.lock", "{}", true, "yarn 120fps"],
    ["bun.lock", "{}", true, "bunx 120fps"],
    ["package-lock.json", '{ "packageManager": "pnpm@10.0.0" }', true, "pnpm 120fps"],
    ["pnpm-lock.yaml", "{}", false, "npx 120fps"],
    ["package-lock.json", "{}", true, "npx 120fps"],
  ])("names the command that starts in a project with %s", async (lock, manifest, isInstalled, command) => {
    const root = tempDir({ [lock]: "", "package.json": manifest, "app/package.json": "{}" });
    if (isInstalled) write(root, { "node_modules/120fps/package.json": "{}" });
    expect((await run(path.join(root, "app"), ["--help"])).stdout).toContain(`\n  ${command} src/Table.tsx `);
  });

  it.each([
    ["an unknown budget", ["--budget", "paint=5"], 'interaction=<ms>, not "paint=5"'],
    ["a bad budget before a good one", ["--budget", "paint=5", "--budget", "mount=5"], 'not "paint=5"'],
    ["a budget without a number", ["--budget", "mount=fast"], 'interaction=<ms>, not "mount=fast"'],
    ["a budget with two values", ["--budget", "mount=5=6"], 'not "mount=5=6"'],
    ["a budget that every object has", ["--budget", "constructor=5"], 'not "constructor=5"'],
    ["--vs without a ref", ["--vs"], "For example: --vs HEAD"],
    ["--init next to another option", ["ui", "--init", "--json"], "Leave out the other options."],
    ["an empty ref", ["--vs="], "--vs needs a git ref"],
    ["a glob without a component", ["src/*.ts"], "No component in src/*.ts."],
    ["an export of a glob", ["src/*.tsx#Row"], "#Row names an export of one file."],
    ["a misspelled folder", ["iu"], "Did you mean ui?"],
    ["a folder without a component", ["../../../../specs"], "Name a component: npx 120fps ui/"],
  ])("refuses %s with exit code 2 and says what is wrong", async (_, args, message) => {
    const { code, stderr, output } = await run(SHOP, args);
    expect(stderr, output).toContain(message);
    expect(code, output).toBe(2);
  });

  it.each([
    ["a misspelled file", ["ui/Prcie.tsx"], "ui/Prcie.tsx", "Did you mean ui/Price.tsx?"],
    ["a misspelled option", ["ui/Price.tsx", "--bugdet", "mount=9"], "", "Did you mean --budget?"],
  ])("corrects %s, in JSON too", async (_, args, file, fix) => {
    const { code, reports, output } = await measure(SHOP, ...args);
    expect(reports, output).toMatchObject([{ verdict: "error", file, metrics: [], error: { kind: "usage", fix } }]);
    expect(code, output).toBe(2);
  });

  it("suggests no file for a name that is another word", async () => {
    const { code, stderr, output } = await run(SHOP, ["ui/Prizz.tsx"]);
    expect(stderr, output).toContain("Prizz");
    expect(stderr, output).not.toContain("Did you mean");
    expect(code, output).toBe(2);
  });

  it("ends with exit code 2 for a folder in which nothing is a component", async () => {
    const files = { "lib/format.tsx": "export const format = 1;\n", "lib/format.test.tsx": "" };
    const root = tempDir({ "package.json": manifest({ react: "*" }), ...files });
    const { code, reports, output } = await measure(root, "lib");
    const notes = [expect.stringMatching(/component/), "Not measured: 1 tests, stories and 120fps files."];
    expect(reports.map(shown), output).toEqual([["lib/format.tsx skip", ...notes]]);
    expect(code, output).toBe(2);
  });

  it("names a user that can be measured, not what only starts the app or runs on the server", async () => {
    const use = `import { format } from "../lib/format";\n`;
    const root = tempDir({
      "package.json": manifest({ react: "*" }),
      "lib/format.tsx": "export const format = 1;\n",
      "0/Link.tsx": `export default () => <a href="/lib/format">format</a>;\n`,
      "0/Package.tsx": `// ${use}import format from "lodash/format";\nexport default () => <p>{format}</p>;\n`,
      "a/main.tsx": `${use}createRoot(document.body).render(format);\n`,
      "b/Server.tsx": `${use}export default async function Server() {\n  return <p>{format}</p>;\n}\n`,
      "b/Header.tsx": `${use}export async function Header() {\n  return <p>{format}</p>;\n}\n`,
      "c/Price.tsx": `${use}export default () => <p>{format}</p>;\n`,
    });
    const { reports, output } = await measure(root, "lib/format.tsx");
    expect(reports[0]?.error?.fix, output).toBe("Measure a component that uses it: npx 120fps c/Price.tsx");
  });

  it("names the nearest component that surely shows something for one that runs on the server", async () => {
    const root = tempDir({
      "package.json": manifest({ react: "*", next: "*" }),
      "ui/a/Feed.tsx": `export default async function Feed() {\n  return <p>{await load()}</p>;\n}\n`,
      "ui/a/Frame.tsx": "export default ({ children }) => <p>{children}</p>;\n",
      "ui/a/Set.tsx": "export const Set = () => <p>Set</p>;\nexport const SetItem = () => <p>Item</p>;\n",
      "ui/a/User.tsx": "export default () => <p>{useUser().name}</p>;\n",
      "ui/a/Config.tsx": "export const Config = { icon: <svg /> };\n",
      "ui/a/columns.tsx": "export const columns = [{ cell: () => <span /> }];\n",
      "ui/Far.tsx": "export default () => <p>Far</p>;\n",
      "ui/a/Near.tsx": "export default () => <p>Near</p>;\n",
    });
    const { reports, output } = await measure(root, "ui/a/Feed.tsx");
    expect(reports[0]?.error?.fix, output).toBe("Measure another one: npx 120fps ui/a/Near.tsx");
  });

  it("names a client component that fetches, when no other shows something by itself", async () => {
    const fetching = `"use client";
export const Latest = () => <p>{useSuspenseQuery().name}</p>;
`;
    const root = tempDir({
      "package.json": manifest({ react: "*", next: "*" }),
      "app/page.tsx": `import { Latest } from "./latest";
export default async function Page() {
  return <Latest />;
}
`,
      "app/latest.tsx": fetching,
      "app/api.tsx": `export default async function api() {\n  return <p>{await load()}</p>;\n}\n`,
    });
    const [page, api] = await Promise.all([measure(root, "app/page.tsx"), measure(root, "app/api.tsx")]);
    expect(page.reports[0]!.error!.message, page.output).toContain("npx 120fps app/latest.tsx");
    expect(api.reports[0]!.error, api.output).toMatchObject({
      message: expect.not.stringContaining("Measure the client components"),
      fix: "Measure another one: npx 120fps app/latest.tsx",
    });
  });

  it("says that there is no other component, in place of naming one that uses it", async () => {
    const root = tempDir({ "package.json": manifest({ react: "*" }), "App.tsx": "export default () => <div />;\n" });
    const { reports, output } = await measure(root, "App.tsx");
    expect(reports[0]!.error!.message, output).toBe(
      "It renders nothing on its own. There is no other component here to measure.",
    );
  });

  it("says which files of a named folder it left out as build output", async () => {
    const root = tempDir({
      "package.json": manifest({ react: "*" }),
      "x/A.tsx": "export default () => <p>A</p>;\n",
      "x/build/B.tsx": COMPONENT,
    });
    const { code, reports, output } = await measure(root, "x");
    expect(
      reports.map(({ file, verdict }) => `${file} ${verdict}`),
      output,
    ).toEqual(["x/build/B.tsx skip", "x/A.tsx pass"]);
    expect(code, output).toBe(0);
  });

  it("names every file a path could mean", async () => {
    const root = tempDir({ "apps/admin/src/Card.tsx": "", "apps/shop/src/Card.tsx": "" });
    const { stderr } = await run(root, ["src/Card.tsx"]);
    const card = String.raw`apps/\w+/src/Card\.tsx`;
    expect(slashed(stderr)).toMatch(new RegExp(`Did you mean ${card} or ${card}\\?`));
  });

  it("takes for a component in a folder what is no test, no build output and no script", async () => {
    const taken = ["components/chart/dist/Bar.tsx", "side/Legacy.js", "src/build/Gen.tsx"];
    const others = ["build/Gen.tsx", "coverage/Report.jsx", "src/Table.test.tsx", "src/__mocks__/Table.tsx"];
    const built = ["components/table/dist/Row.jsx", "app/tools/dist/Gen.tsx"];
    const root = tempDir({
      ...Object.fromEntries([...taken, ...others, ...built].map((name) => [name, COMPONENT])),
      ...{ "components/table/package.json": "{}", "side/constants.js": "export const LIMIT = 1;\n" },
      "package.json": "{}",
      // The name of the git top does not make its folders sources.
      "app/.git": "",
    });
    const { stdout } = await run(root, [".", "--init"]);
    const written = [...slashed(stdout).matchAll(/^Wrote .* then: npx 120fps (.+)$/gm)].map(([, file]) => file);
    expect(written.sort()).toEqual(taken);
  });

  it.each([
    ["a file below a Next.js folder with brackets", "app/[id]/Page.tsx", "app/[id]/Page", 0],
    ["a glob below such a folder", "app/[id]/*.tsx", "app/[id]/Page", 0],
    ["a # in a folder's name for what it is", "#a/side-item.tsx", "#a/side-item", 0],
    ["a folder in which one file has no component", "ui", "ui/Price", 2],
  ])("writes the sidecar for %s", async (_, target, written, expected) => {
    const files = { "package.json": "{}", "app/[id]/Page.tsx": COMPONENT, "#a/side-item.tsx": COMPONENT };
    const root = tempDir({ ...files, "ui/Price.tsx": COMPONENT, "ui/Aaa.tsx": "export const LIMIT = 1;\n" });
    const { code, stdout, stderr, output } = await run(root, [target, "--init"]);
    expect(stdout, output).toContain(`Wrote ${written}.120fps.tsx.`);
    const name = path.basename(written) === "side-item" ? "SideItem" : path.basename(written);
    expect(readFileSync(path.join(root, `${written}.120fps.tsx`), "utf8")).toContain(`<${name}>…</${name}>`);
    expect(stderr.includes("ui/Aaa.tsx: "), output).toBe(target === "ui");
    expect(code, output).toBe(expected);
  });

  it("never overwrites a sidecar", async () => {
    const root = tempDir({ "package.json": "{}", "Card.tsx": COMPONENT, "Card.120fps.tsx": "export default {};\n" });
    const { code, stderr, output } = await run(root, ["Card.tsx", "--init"]);
    expect(stderr, output).toContain("Card.120fps.tsx already exists.");
    expect([code, readFileSync(path.join(root, "Card.120fps.tsx"), "utf8")]).toEqual([2, "export default {};\n"]);
  });

  it("says what a project lacks before it builds anything", async () => {
    // Below the repository, its packages would be found.
    const outside = tempDir({ "package.json": "{}", "pnpm-lock.yaml": "", "Card.vue": "<template />" }, OUTSIDE);
    const root = tempDir({
      "old/package.json": "{}",
      ...{ "old/node_modules/vue/package.json": `{ "version": "2.7.16" }`, "old/Card.vue": "<template />" },
      "docs/package.json": manifest({ react: "*", "@docusaurus/core": "3" }),
      "docs/Go.tsx": COMPONENT,
      "docs/pnpm-lock.yaml": "",
      "both/package.json": manifest({ react: "*", preact: "*" }),
      "both/Hook.tsx": `import { useState } from "preact/hooks";\n${COMPONENT}`,
      "both/Pragma.tsx": `/** @jsxImportSource preact */\n${COMPONENT}`,
      "small/package.json": "{}",
      "small/app/package.json": manifest({ preact: "*" }),
      "small/app/Alias.tsx": `import { useState } from "react";\n${COMPONENT}`,
    });
    const forPreact = ["both/Hook.tsx", "both/Pragma.tsx"];
    const [without, archived, { reports, output }] = await Promise.all([
      measure(outside, "Card.vue"),
      measure(tempDir({ "package.json": "{}", ".pnp.cjs": "", "Card.vue": "" }, OUTSIDE), "Card.vue"),
      measure(root, "old/Card.vue", "docs/Go.tsx", ...forPreact, "small/app/Alias.tsx"),
    ]);
    const said = [without, archived].map(({ reports: [report] }) => report!.error!.message);
    expect(said).toEqual([expect.stringMatching("vue is not installed"), expect.stringMatching("Yarn Plug'n'Play")]);
    expect(reports, output).toMatchObject([
      { error: { message: expect.stringContaining("has Vue 2.7.16") } },
      { error: { kind: "setup", message: "@docusaurus/core is not installed in this project." } },
      ...forPreact.map((file) => ({ file, error: { message: "preact is not installed in this project." } })),
      { error: { message: "preact is not installed in app." } },
    ]);
    expect(reports[1]!.error!.fix).toMatch(/^Run: pnpm install\nThis is about this machine/);
  });

  it("finds packages the way Yarn Plug'n'Play has set it up", () => {
    // The API that Yarn puts into every process it starts.
    const api = `exports.resolveToUnqualified = (name, from) => { if (name !== "react") throw new Error("not listed"); return from + "react.zip"; };`;
    const root = tempDir({ "pnpapi.cjs": api });
    const code = `import module from "node:module"; process.versions.pnp = "3"; const { _resolveFilename } = module;
module._resolveFilename = (id, ...rest) => (id === "pnpapi" ? ${JSON.stringify(path.join(root, "pnpapi.cjs"))} : _resolveFilename(id, ...rest));
const { packageDirectory } = await import(new URL("packages.js", ${JSON.stringify(pathToFileURL(CLI))}));
console.log(packageDirectory("react", "app"), packageDirectory("vue", "app"));`;
    const found = execFileSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
    expect(found.trim()).toBe("app/react.zip undefined");
  });

  it("ends with exit code 130 on Ctrl+C", async () => {
    // Windows cannot send a signal to a child, so the child raises it itself, before a browser brings its own handler.
    const interrupt = `const write = process.stderr.write; process.stderr.write = function (...args) { process.emit("SIGINT"); return write.apply(this, args); };`;
    const { code, stdout, output } = await run(SHOP, ["ui/Price.tsx"], preload(interrupt));
    expect([code, stdout], output).toEqual([130, ""]);
  });

  // Elsewhere it is found at a fixed path.
  it.runIf(process.platform === "win32")(
    "says in one short error that no browser can be had, and a way out",
    async () => {
      const root = tempDir({ "package.json": "{}", "Card.jsx": COMPONENT });
      // Windows sets PROGRAMFILES anew from PROGRAMW6432 for every process.
      const programs = ["PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432"];
      const places = ["HOMEDRIVE", "LOCALAPPDATA", "PLAYWRIGHT_BROWSERS_PATH", ...programs];
      // Apart from the project, since the browser driver writes there while the project is built.
      const empty = tempDir({});
      const env = { ...Object.fromEntries(places.map((name) => [name, empty])), HTTPS_PROXY: "http://127.0.0.1:9" };
      const { code, stdout, stderr } = await run(root, ["Card.jsx"], { ...env, CHROME_PATH: "C:/none.exe" });
      const said = `${stdout}${stderr}`.replace(/^(Card\.jsx(: [\w ]+)?|No Chromium, Chrome or Edge found.*)…\n/gm, "");
      expect(said.replace(/(?<=start )\(.+?\)(?=\. connect)|\(120fps .*\)/g, "(…)")).toBe(
        "Could not start a browser: CHROME_PATH C:/none.exe did not start (…). connect ECONNREFUSED 127.0.0.1:9\n→ Set CHROME_PATH to a Chrome or Chromium you have, or HTTPS_PROXY to download one through your proxy.\nThis is about this machine or installation, not your component. If 120fps is wrong, report it: https://github.com/justinschmitz97/120fps/issues (…)\n",
      );
      expect(code).toBe(2);
    },
  );
});
