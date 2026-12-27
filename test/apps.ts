import { expect } from "vitest";
import type { Report } from "../src/types.js";
import { at, manifest, measure, shown, tempDir, write, type Files } from "./files.js";

/** A component that throws what it sees, unless that is what the test expects. */
export const card = (seen: string, expected: unknown, imports = "") => `import { useEffect } from "react";
${imports}
export default function Card() {
  useEffect(() => {
    const seen = JSON.stringify(${seen});
    if (seen !== ${JSON.stringify(JSON.stringify(expected))}) throw new Error(seen);
  }, []);
  return <p className="card">Card</p>;
}
`;
export const vueCard = (seen: string, expected: unknown, rest = "") => `<script setup>
import { onMounted } from "vue";
onMounted(() => {
  const seen = JSON.stringify(${seen});
  if (seen !== ${JSON.stringify(JSON.stringify(expected))}) throw new Error(seen);
});
</script>
<template><p class="card">compiled by the root</p></template>
${rest}`;
export const PLAIN = "export default () => <p>Card</p>;\n";
/** What the browser makes of the styles of an element. */
export const styled = (property: string, selector = ".card") =>
  `getComputedStyle(document.querySelector("${selector}")).getPropertyValue("${property}")`;
export const attributes = (selector: string) =>
  `Object.fromEntries(Array.from(document.querySelector("${selector}").attributes, ({ name, value }) => [name, value]))`;
export const react = (dependencies: Files = {}, rest = {}) => ({
  "package.json": manifest({ react: "*", ...dependencies }, rest),
});
export const VUE = { "package.json": manifest({ vue: "*" }) };

/** Several runs side by side, so that a long list does not hold up the end of the suite. */
async function measureAll(root: string, files: string[], size: number, ...options: string[]): Promise<Report[]> {
  const parts = Array.from({ length: Math.ceil(files.length / size) }, (_, part) =>
    files.slice(part * size, (part + 1) * size),
  );
  const runs = await Promise.all(parts.map((part) => measure(root, ...part, ...options)));
  return runs.flatMap(({ reports }) => reports);
}

/** The project, then what is said about its `Card`: first the verdict. */
type App = [files: Files, verdict: string, ...said: unknown[]];

/** One run over the `Card` of each project. */
export async function expectAll(apps: Record<string, App>, root = tempDir({})): Promise<void> {
  const files = Object.entries(apps).map(([name, [files]]) => {
    write(root, at(name, { ".git/HEAD": "", ...files }));
    return `${name}/${Object.keys(files).find((file) => /(^|\/)Card\.\w+$/.test(file))}`;
  });
  const reports = await measureAll(root, files, 8);
  const said = reports.map((report) => {
    const [first, ...rest] = shown(report) as string[];
    return [first!.replace(/\/.* /, " "), ...rest];
  });
  const expected = Object.entries(apps).map(([name, [, verdict, ...rest]]) => [`${name} ${verdict}`, ...rest]);
  // What could not be measured comes first in the report.
  const sorted = (rows: unknown[][]) => rows.toSorted(([a], [b]) => String(a).localeCompare(String(b)));
  expect(sorted(said)).toEqual(sorted(expected));
}

/** What is expected of a finding: its id, a text at its place ("" for none, "file | text" in another file), and what it says. */
type Cause = [id: string, text: string, says?: RegExp];
/** The source, the causes it has, and those it must not get. */
export type Case = [source: string, causes: Cause[], wrong?: (string | Cause)[]];

/** One run over all of them, by default with budgets so small that every cause counts. */
export async function expectCauses(
  shared: Files,
  cases: Record<string, Case>,
  budgets = "mount=1,update=1,interaction=1",
): Promise<void> {
  const extension = "vue" in JSON.parse(String(shared["package.json"])).dependencies ? "vue" : "tsx";
  const files = Object.keys(cases).map((name) => `${name}.${extension}`);
  const sources: Files = {
    ...shared,
    ...Object.fromEntries(files.map((file, index) => [file, Object.values(cases)[index]![0]])),
  };
  const reports = await measureAll(tempDir(sources), files, 4, "--budget", budgets);
  const problems = Object.entries(cases).flatMap(([name, [, causes, wrong = []]]) => {
    const { findings, error, file: own } = reports.find(({ file }) => file === `${name}.${extension}`)!;
    const said = findings.map(({ id, at, title, fix }) => `${id} ${at?.file}:${at?.line} ${title} → ${fix}`);
    const isSaid = (cause: string | Cause) => {
      if (typeof cause === "string") return said.some((one) => one.startsWith(cause));
      const [id, where, says = /./] = cause;
      const [text = "", file = own] = where.split(" | ").reverse();
      const source = String(sources[file]);
      if (!source.includes(text)) throw new Error(`${file} does not contain ${text}`);
      const place = `${file}:${source.slice(0, source.indexOf(text)).split("\n").length}`;
      const start = `${id} ${text ? place : ""}`;
      return said.some((one) => one.startsWith(start) && says.test(one.replace(/^\S+ \S+ /, "")));
    };
    const missing = causes.filter((cause) => !isSaid(cause));
    const unwanted = wrong.filter(isSaid);
    return missing.length || unwanted.length ? [{ name, missing, unwanted, said, error }] : [];
  });
  expect(problems).toEqual([]);
}
