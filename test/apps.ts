import { beforeAll, describe, expect, it } from "vitest";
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
/** About so many milliseconds of work. A loop that waits for the clock gets less of it done, the busier the machine is. */
export const working = (ms: number) =>
  `{ let sum = 1; for (let i = 0; i < ${ms * 50_000}; i++) sum += Math.sqrt((i * sum) % 7); globalThis.sum = sum; }`;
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

type Apps = Record<string, App>;

/** One run over the `Card` of each project: per project its name, its verdict and what is said about it. */
async function saidOf(apps: Apps, root = tempDir({})): Promise<unknown[][]> {
  const files = Object.entries(apps).map(([name, [files]]) => {
    write(root, at(name, { ".git/HEAD": "", ...files }));
    return `${name}/${Object.keys(files).find((file) => /(^|\/)Card\.\w+$/.test(file))}`;
  });
  const reports = await measureAll(root, files, 8);
  return reports.map((report) => {
    const [first, ...rest] = shown(report) as string[];
    return [first!.replace(/\/.* /, " "), ...rest];
  });
}

function expectSaid(said: unknown[][], apps: Apps): void {
  const expected = Object.entries(apps).map(([name, [, verdict, ...rest]]) => [`${name} ${verdict}`, ...rest]);
  const own = said.filter(([first]) => String(first).split(" ")[0]! in apps);
  // What could not be measured comes first in the report.
  const sorted = (rows: unknown[][]) => rows.toSorted(([a], [b]) => String(a).localeCompare(String(b)));
  expect(sorted(own)).toEqual(sorted(expected));
}

export async function expectAll(apps: Apps): Promise<void> {
  expectSaid(await saidOf(apps), apps);
}

/** A test for each topic, and before them one run over everything that the topics have. */
export function describeTopics<Case, Result>(
  title: string,
  topics: Record<string, Record<string, Case>>,
  run: (cases: Record<string, Case>) => Promise<Result>,
  check: (result: Result, cases: Record<string, Case>) => void,
): void {
  describe(title, () => {
    let result: Result;
    // A hook, so that no test takes a place among the concurrent ones only to wait.
    beforeAll(async () => {
      result = await run(Object.assign({}, ...Object.values(topics)));
    }, 1_200_000);
    it.for(Object.entries(topics))("%s", async ([, cases], { task }) =>
      // A second try has to measure again, or it would only read the same report.
      check(task.result?.retryCount ? await run(cases) : result, cases),
    );
  });
}

export const describeApps = (title: string, topics: Record<string, Apps>) =>
  describeTopics(title, topics, (apps) => saidOf(apps), expectSaid);

export const describeAppsIn = (root: () => string, title: string, topics: Record<string, Apps>) =>
  describeTopics(title, topics, (apps) => saidOf(apps, root()), expectSaid);

/** Like `describeApps`, for components of any name: by "project/file", the files of the project and what is said. */
export const describePlaces = (title: string, topics: Record<string, Apps>) =>
  describeTopics(
    title,
    topics,
    (places) => {
      const files = Object.entries(places).map(([place, [own]]) => at(place.split("/")[0]!, own));
      return measure(tempDir(Object.assign({}, ...files)), ...Object.keys(places));
    },
    ({ reports, output }, places) => {
      for (const [place, [, verdict, ...said]] of Object.entries(places)) {
        const report = reports.find(({ file }) => file === place)!;
        expect(shown(report), output).toEqual([`${place} ${verdict}`, ...said]);
      }
    },
  );

/** What is expected of a finding: its id, a text at its place ("" for none, "file | text" in another file), and what it says. */
type Cause = [id: string, text: string, says?: RegExp];
/** The source, the causes it has, and those it must not get. */
export type Case = [source: string, causes: Cause[], wrong?: (string | Cause)[]];

/** With budgets so small that every cause counts. */
export const EVERY_CAUSE = "mount=1,update=1,interaction=1";

async function reportsOfCases(shared: Files, cases: Record<string, Case>, budgets: string, place = tempDir) {
  const { dependencies } = JSON.parse(String(shared["package.json"]));
  const extension = "vue" in dependencies ? "vue" : "lit" in dependencies ? "ts" : "tsx";
  const files = Object.keys(cases).map((name) => `${name}.${extension}`);
  const sources: Files = {
    ...shared,
    ...Object.fromEntries(files.map((file, index) => [file, Object.values(cases)[index]![0]])),
  };
  const reports = await measureAll(place(sources), files, 4, "--budget", budgets);
  return { reports, sources, extension };
}

function expectFound(
  { reports, sources, extension }: Awaited<ReturnType<typeof reportsOfCases>>,
  cases: Record<string, Case>,
): void {
  const problems = Object.entries(cases).flatMap(([name, [, causes, wrong = []]]) => {
    const { findings, error, notes, file: own } = reports.find(({ file }) => file === `${name}.${extension}`)!;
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
    return missing.length || unwanted.length ? [{ name, missing, unwanted, said, error, notes }] : [];
  });
  expect(problems).toEqual([]);
}

/** `place`: makes the folder, for a framework whose packages are not at hand everywhere. */
export async function expectCauses(
  shared: Files,
  cases: Record<string, Case>,
  budgets = EVERY_CAUSE,
  place = tempDir,
): Promise<void> {
  expectFound(await reportsOfCases(shared, cases, budgets, place), cases);
}

export const describeCauses = (
  shared: Files,
  budgets: string,
  title: string,
  topics: Record<string, Record<string, Case>>,
) => describeTopics(title, topics, (cases) => reportsOfCases(shared, cases, budgets), expectFound);
