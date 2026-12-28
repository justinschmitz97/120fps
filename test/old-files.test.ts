import { rmSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { react, working } from "./apps.js";
import { commitAll, installed, measure, tempDir, write, type Files } from "./files.js";
import type { Report } from "../src/types.js";

/** Works for a while with each render, if this expression gives a text with "slow" in it. */
const reads = (text: string, imports: string) => `import { useLayoutEffect } from "react";
${imports}
const answerOf = (address: string) => {
  const request = new XMLHttpRequest();
  request.open("GET", address, false);
  request.send();
  return request.responseText;
};
const styled = () => getComputedStyle(document.querySelector(".card")!).getPropertyValue("--speed");
export default function Card() {
  useLayoutEffect(() => {
    if (${text}.includes("slow")) ${working(20)}
  });
  return <p className="card">Card</p>;
}
`;
const sheet = (speed: string) => `.card { --speed: ${speed} }\n`;

/** Reads what it imports through Vite, like the real one, and in a thread if Vite lets it. */
const LESS = `export default {
  FileManager: class {},
  async render(content, { plugins, filename }) {
    let files;
    plugins[0].install(null, { addFileManager: (manager) => (files = manager) });
    const [, name] = content.match(/@import "(.+)"/);
    const { contents, filename: found } = await files.loadFile(name, filename.replace(/[^/\\\\]+$/, ""), {}, null);
    return { css: contents, imports: [found] };
  },
};
`;

type Kind = [file: string, made: (speed: string) => string, component: string, rest?: Files];
/** By what is changed: that file, and who asks for it. */
const KINDS: Record<string, Kind> = {
  "a Sass partial": ["_rows.scss", sheet, reads("styled()", 'import "./a.scss";'), { "a.scss": '@use "./rows";\n' }],
  "a Less partial": [
    "rows.less",
    sheet,
    reads("styled()", 'import "./b.less";'),
    { "b.less": '@import "./rows.less";' },
  ],
  "a sheet that CSS imports": [
    "part.css",
    sheet,
    reads("styled()", 'import "./c.css";'),
    { "c.css": '@import "./part.css";\n' },
  ],
  "a sheet as text": ["inline.css", sheet, reads("css", 'import css from "./inline.css?inline";')],
  "a text": ["text.txt", String, reads("text", 'import text from "./text.txt?raw";')],
  "an image": ["dot.png", String, reads('atob(dot.split(",")[1]!)', 'import dot from "./dot.png";')],
  "a worker": [
    "job.ts",
    (speed) => `postMessage("${speed}");\n`,
    reads("answerOf(job)", 'import job from "./job.ts?worker&url";'),
  ],
  "a public file": ["public/speed.txt", String, reads('answerOf("/speed.txt")', "")],
};

describe("the old version gets as it was", { timeout: 600_000 }, () => {
  let said: Record<string, Report>;
  let output: string;
  beforeAll(async () => {
    const kinds = Object.values(KINDS);
    const changed = (speed: string) => Object.fromEntries(kinds.map(([file, made]) => [file, made(speed)]));
    const root = tempDir({
      ...react({ less: "*" }),
      ...installed("less", LESS),
      ...changed("fast"),
      ...Object.assign({}, ...kinds.map(([, , component, rest], at) => ({ [`Card${at}.tsx`]: component, ...rest }))),
    });
    commitAll(root);
    write(root, changed("slow"));
    const run = await measure(root, ...kinds.map((_, at) => `Card${at}.tsx`), "--vs", "HEAD");
    output = run.output;
    said = Object.fromEntries(run.reports.map((report) => [report.file, report]));
  }, 600_000);

  it.each(Object.keys(KINDS))("%s", (kind) => {
    const { verdict, metrics } = said[`Card${Object.keys(KINDS).indexOf(kind)}.tsx`]!;
    expect([verdict, metrics[0]!.change], output).toEqual(["fail", "slower"]);
  });

  it("and a sheet as text that has not changed", async () => {
    const card = 'import css from "./part.css?inline";\nexport default () => <p>{css.length}</p>;\n';
    const root = commitAll(tempDir({ ...react(), "Card.tsx": card, "part.css": sheet("fast") }));
    write(root, { "Card.tsx": card.replace("<p>", '<p title="new">') });
    const { reports, output } = await measure(root, "Card.tsx", "--vs", "HEAD");
    expect(reports[0]!.metrics[0]!.change, output).toBe("same");
  });

  it("sheets that have another name by now", async () => {
    const root = tempDir({
      ...react(),
      "Sass.tsx": reads("styled()", 'import "./a.scss";'),
      "Css.tsx": reads("styled()", 'import "./b.css";'),
      ...{ "a.scss": '@use "./rows";\n', "_rows.scss": sheet("fast") },
      ...{ "b.css": '@import "./part.css";\n', "part.css": sheet("fast") },
    });
    commitAll(root);
    for (const name of ["_rows.scss", "part.css"]) rmSync(path.join(root, name));
    write(root, {
      ...{ "a.scss": '@use "./lines";\n', "_lines.scss": sheet("slow") },
      ...{ "b.css": '@import "./piece.css";\n', "piece.css": sheet("slow") },
    });
    const { reports, output } = await measure(root, "Sass.tsx", "Css.tsx", "--vs", "HEAD");
    expect(
      reports.map(({ metrics }) => metrics[0]!.change),
      output,
    ).toEqual(["slower", "slower"]);
  });

  it("but both versions get today's props and scenes", async () => {
    const list = `export default ({ size }: { size: number }) => <ul>{Array.from({ length: size }, (_, id) => <li key={id}>{id}</li>)}</ul>;\n`;
    const props = (size: number) => `export default { size: ${size} };\n`;
    const story = (size: number) =>
      `import List from "./Told";\nexport default { component: List };\nexport const All = { args: { size: ${size} } };\n`;
    const files = (size: number) => ({ "Given.120fps.tsx": props(size), "Told.stories.tsx": story(size) });
    const root = commitAll(tempDir({ ...react(), "Given.tsx": list, "Told.tsx": list, ...files(20) }));
    write(root, {
      "Given.tsx": list.replace("<ul", '<ul title="all"'),
      "Told.tsx": list.replace("<ul", '<ul title="all"'),
      ...files(3000),
    });
    const { reports, output } = await measure(root, "Given.tsx", "Told.tsx", "--vs", "HEAD");
    expect(
      reports.map(({ metrics }) => metrics[0]!.change),
      output,
    ).toEqual(["same", "same"]);
  });

  it("nor does a sheet that is gone turn off the project's aliases", async () => {
    const root = tempDir({
      ...react(),
      "vite.config.js": 'export default { resolve: { alias: { kit: "/lib/kit" } } };\n',
      "lib/kit/label.js": 'export const label = "fast";\n',
      "Card.tsx": reads("label", '// @ts-expect-error\nimport { label } from "kit/label";'),
      "gone.css": sheet("fast"),
    });
    commitAll(root);
    rmSync(path.join(root, "gone.css"));
    write(root, { "lib/kit/label.js": 'export const label = "slow";\n' });
    const { reports, output } = await measure(root, "Card.tsx", "--vs", "HEAD");
    expect(reports[0]!.metrics[0]!.change, output).toBe("slower");
  });

  it("what a plugin reads, and the new version still gets today's from the same plugin", async () => {
    const plugin = `import { readFileSync } from "node:fs";
export default {
  name: "speed",
  resolveId: (id) => (id === "virtual:speed" ? "\\0speed" : null),
  load: (id) => (id === "\\0speed" ? \`export default "\${readFileSync(new URL("../../speed.yml", import.meta.url), "utf8")}"\` : null),
};
`;
    const card = reads("speed", '// @ts-expect-error\nimport speed from "virtual:speed";');
    const root = tempDir({
      ...react(),
      ...installed("speed-plugin", plugin),
      "vite.config.js": 'import speed from "speed-plugin";\nexport default { plugins: [speed] };\n',
      ...{ "speed.yml": "fast", "First.tsx": card, "Second.tsx": card },
    });
    commitAll(root);
    write(root, { "speed.yml": "slow" });
    const { reports, output } = await measure(root, "First.tsx", "Second.tsx", "--vs", "HEAD");
    expect(
      reports.map(({ metrics }) => metrics[0]!.change),
      output,
    ).toEqual(["slower", "slower"]);
  });

  it("or says which file it could only take as it is now", async () => {
    const card = 'import dot from "./dot.png";\nexport default () => <img src={dot} />;\n';
    // Git LFS keeps only this in the commit.
    const pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:12\nsize 3\n";
    const root = commitAll(tempDir({ ...react(), "Card.tsx": card, "dot.png": pointer }));
    write(root, { "dot.png": "new" });
    const { reports, output } = await measure(root, "Card.tsx", "--vs", "HEAD");
    expect(reports[0]!.notes, output).toContain(
      "The old version was built with today's dot.png, so what changed there does not show.",
    );
    expect(output).not.toContain("build to the same code");
  });
});
