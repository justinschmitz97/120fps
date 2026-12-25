import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { causes, lineOf, reportsOf, run, tempDir, write } from "./files.js";
import { commitAll, git } from "./git.js";

const FIXTURES = path.join(import.meta.dirname, "fixtures/cli");
const VERSION = JSON.parse(readFileSync(path.join(import.meta.dirname, "../package.json"), "utf8")).version;

/** For what writes into its project. */
function copyOf(project: string): string {
  const root = tempDir({});
  cpSync(path.join(FIXTURES, project), root, { recursive: true });
  return root;
}

describe.concurrent("the promises of README and --help", { timeout: 600_000 }, () => {
  it("answers --help and --version", async () => {
    const [help, version] = await Promise.all([run(FIXTURES, ["--help"]), run(FIXTURES, ["--version"])]);
    expect(help.stdout).toMatch(/Exit code: 0 fine, 1 too slow.*2 could not measure/);
    expect(version.stdout).toBe(`${VERSION}\n`);
    expect([help.code, version.code]).toEqual([0, 0]);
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
  ])("refuses %s with exit code 2 and says what is wrong", async (_, args, message) => {
    const { code, stderr } = await run(path.join(FIXTURES, "shop"), args);
    expect(stderr).toContain(message);
    expect(code).toBe(2);
  });

  it("names every file a path could mean", async () => {
    const root = tempDir({ "apps/admin/src/Card.tsx": "", "apps/shop/src/Card.tsx": "" });
    const { code, stderr } = await run(root, ["src/Card.tsx"]);
    const card = String.raw`apps/\w+/src/Card\.tsx`;
    expect(stderr.replaceAll("\\", "/")).toMatch(new RegExp(`Did you mean ${card} or ${card}\\?`));
    expect(code).toBe(2);
  });

  it("measures a folder against --budget, writes the job summary and ends with what did not pass", async () => {
    const summary = path.join(tempDir({}), "summary.md");
    const { code, stdout, stderr } = await run(path.join(FIXTURES, "shop"), ["ui", "--budget", "mount=20"], {
      env: { GITHUB_STEP_SUMMARY: summary },
    });
    const output = `${stdout}${stderr}`;
    // Without a terminal every component has its own line.
    expect(stderr, output).toContain("2 of 3 ui/Price.tsx…\n");
    expect(stdout, output).toMatch(/mount +[\d,]+ ms {2}over budget \(20 ms\)/);
    expect(stdout, output).toContain("note: Wrapped in providers from src/main.tsx.");
    expect(stdout, output).toMatch(
      /\n3 components: 1 fail, 1 error, 1 pass\nFAIL {2}ui\/Slow\.tsx .*over budget.*\nERROR ui\/Broken\.tsx {2}"price list is missing"\n120fps /,
    );
    const table = readFileSync(summary, "utf8");
    expect(table).toMatch(/\| ❌ FAIL \| `ui\/Slow\.tsx` \| .*mount [\d,]+ ms over budget \(20 ms\).*\| Slow is slow/);
    expect(table).toContain('| ⚠️ ERROR | `ui/Broken.tsx` | "price list is missing" |  |');
    expect(table).toContain("| ✅ PASS | `ui/Price.tsx` |  |  |");
    // Too slow counts more than the component that could not be measured.
    expect(code, output).toBe(1);
  });

  it("takes props and providers from the files beside a component and changes none of them", async () => {
    const root = copyOf("app");
    const sidecar = path.join(root, "lists/Table.120fps.tsx");
    expect((await run(root, ["lists/Table.tsx", "--init"])).code).toBe(0);
    expect(readFileSync(sidecar, "utf8")).toContain("rows: ");
    const edited = 'export default { rows: [1, 2, 3].map((id) => ({ id, name: "Ada" })) };\n';
    writeFileSync(sidecar, edited);
    const again = await run(root, ["lists/Table.tsx", "--init"]);
    expect([again.code, again.stderr]).toEqual([2, expect.stringContaining("Table.120fps.tsx already exists.")]);
    expect(readFileSync(sidecar, "utf8")).toBe(edited);

    commitAll(root);
    // The quoted glob leaves out the stories and the sidecar beside the components.
    const targets = ["lists/*.tsx", "Pair.tsx#Row", "vue/Hello.vue", "--json"];
    const { code, reports } = reportsOf(await run(root, targets));
    expect(
      reports.map(({ file, component, verdict, props, domNodes }) => [file, component, verdict, props, domNodes]),
      JSON.stringify(reports),
    ).toEqual([
      // A sidecar that renders the scene itself.
      ["lists/Badge.tsx", "Badge", "pass", "Badge.120fps.tsx", 2],
      ["lists/Listing.tsx", "Listing", "pass", "Listing.stories.tsx", 3],
      // Its names come from the fetch that 120fps.setup.tsx stubs.
      ["lists/Table.tsx", "Table", "pass", "Table.120fps.tsx", 4],
      ["lists/Themed.tsx", "Themed", "pass", "none", 3],
      ["Pair.tsx", "Row", "pass", "made up from its types", 1],
      ["vue/Hello.vue", "Hello", "pass", "none", 1],
    ]);
    expect(code).toBe(0);
    // The plugin of vite.config.ts overwrites tracked.txt and writes generated.d.ts.
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it.each([
    [
      "of renders",
      [
        ["Nested.tsx", "remount", "const Item ="],
        ["Keys.tsx", "remount", "<Item key="],
        ["Unkeyed.tsx", "remount", "<li>"],
        ["Cascade.tsx", "cascade", "useEffect(() =>"],
        ["Context.tsx", "wasted-renders", "value={{"],
      ],
    ],
    [
      "of the page",
      [
        ["Large.tsx", "large-dom", "function Large"],
        ["Thrash.tsx", "layout-thrash", "item.offsetWidth"],
        ["Styles.tsx", "style-injection", "insertRule"],
        ["Superlinear.tsx", "superlinear", "names.filter("],
        ["Idle.tsx", "idle-work", "setInterval"],
        ["Frames.tsx", "idle-work", "requestAnimationFrame(next)"],
      ],
    ],
  ])("names the causes %s at their lines", async (_, expected) => {
    const folder = path.join(FIXTURES, "ids");
    const files = expected.map(([file]) => file!);
    // Over every budget, so that the smallest cause counts.
    const { code, reports } = reportsOf(await run(folder, [...files, "--budget", "mount=1,update=1", "--json"]));
    expect(reports.flatMap(causes)).toEqual(
      expect.arrayContaining(
        expected.map(([file, id, text]) => `${id} ${text && `${file}:${lineOf(path.join(folder, file!), text)}`}`),
      ),
    );
    expect(code).toBe(1);
  });

  it("lists exceptions first, then what makes a metric fail, each by milliseconds", async () => {
    const folder = path.join(FIXTURES, "ids");
    // No click is over its budget.
    const args = ["Order.tsx", "--budget", "mount=1,update=1,interaction=100000", "--json"];
    const { reports } = reportsOf(await run(folder, args));
    const line = (text: string) => lineOf(path.join(folder, "Order.tsx"), text);
    const loopIn = (name: string) => `Order.tsx:${line(`function ${name}(`) + 2}`;
    // Of the four controls only the two slowest are searched, and the slow export counts less than a failing mount.
    expect(causes(reports[0]!), JSON.stringify(reports)).toEqual([
      `error Order.tsx:${line("throw new")}`,
      `hot-function ${loopIn("sumAll")}`,
      `hot-function ${loopIn("sumSome")}`,
      `hot-function ${loopIn("exportAll")}`,
      `hot-function ${loopIn("printAll")}`,
    ]);
  });

  it("lists hangs before what makes a metric fail, and leaks before the rest", async () => {
    const folder = path.join(FIXTURES, "ids");
    const args = ["Ranking.tsx", "--budget", "mount=1,update=1,interaction=100000", "--json"];
    const { reports } = reportsOf(await run(folder, args));
    const line = (text: string) => lineOf(path.join(folder, "Ranking.tsx"), text);
    expect(causes(reports[0]!), JSON.stringify(reports)).toEqual([
      `hang Ranking.tsx:${line("for (;;)")}`,
      `hot-function Ranking.tsx:${line("+ 80;") + 1}`,
      `leak Ranking.tsx:${line("addEventListener")}`,
      `hot-function Ranking.tsx:${line("+ 60;") + 1}`,
    ]);
  });

  it.each(["app/[id]/Page.tsx", "app/[id]/*.tsx"])("takes %s below a Next.js folder with brackets", async (target) => {
    const root = tempDir({ "package.json": "{}", "app/[id]/Page.tsx": "export default () => <p />;\n" });
    const { code, stdout, stderr } = await run(root, [target, "--init"]);
    expect(stdout, stderr).toContain("Wrote app/[id]/Page.120fps.tsx.");
    expect(code).toBe(0);
  });

  it("writes the other sidecars of a folder when one file has no component", async () => {
    const files = { "package.json": "{}", "ui/Aaa.tsx": "export const LIMIT = 1;\n" };
    const root = tempDir({ ...files, "ui/Price.tsx": "export default () => <p />;\n" });
    const { code, stdout, stderr } = await run(root, ["ui", "--init"]);
    expect(stderr).toContain("ui/Aaa.tsx: ");
    expect(stdout, stderr).toContain("Wrote ui/Price.120fps.tsx.");
    expect(code).toBe(2);
  });

  it("takes a # in a folder's name for what it is and names the component in the header", async () => {
    const root = tempDir({ "package.json": "{}", "#a/side-item.tsx": "export default () => <p />;\n" });
    const { code, stdout, stderr } = await run(root, ["#a/side-item.tsx", "--init"]);
    expect(stdout, stderr).toContain("Wrote #a/side-item.120fps.tsx.");
    expect(readFileSync(path.join(root, "#a/side-item.120fps.tsx"), "utf8")).toContain("<SideItem>…</SideItem>");
    expect(code).toBe(0);
  });

  it("says what a folder left out, names what to run instead and leaves no temp folder behind", async () => {
    const temp = tempDir({ "120f999999999-dead/leftover": "" });
    const root = tempDir({
      "package.json": '{ "private": true, "dependencies": { "react": "*", "react-dom": "*" } }',
      "ui/Price.tsx": "export default ({ label }: { label: string }) => <p>{label}</p>;\n",
      "ui/Price.test.tsx": "",
      "ui/Old.svelte": "<p />\n",
      "ui/[format-id].ts": "export const format = 1;\n",
      "ui/chart.js/README.md": "",
      ".env/pyvenv.cfg": "",
      "ui/Total.tsx": 'import { format } from "./[format-id]";\nexport default () => <p>{format}</p>;\n',
    });
    const options = { env: { TEMP: temp, TMP: temp, TMPDIR: temp } };
    const [folder, single, helper, typo] = await Promise.all([
      run(root, ["ui", "--json"], options),
      run(root, ["ui/Price.tsx"], options),
      run(root, ["ui/[format-id].ts", "--json"]),
      run(root, ["iu"]),
    ]);
    const { reports } = reportsOf(folder);
    expect(reports.map(({ file, verdict }) => [file, verdict]).sort()).toEqual([
      ["ui/Old.svelte", "skip"],
      ["ui/Price.tsx", "pass"],
      ["ui/Total.tsx", "pass"],
    ]);
    expect(folder.stdout).toContain("Not measured: 1 tests, stories and 120fps files.");
    expect(single.stdout).toContain("To measure with real ones: npx 120fps ui/Price.tsx --init");
    expect(helper.stdout).toContain("Measure a component that uses it: npx 120fps ui/Total.tsx");
    expect(typo.stderr).toContain("Did you mean ui?");
    expect(readdirSync(temp).filter((name) => name.startsWith("120f"))).toEqual([]);
  });

  it("names a component that exists for a folder without one", async () => {
    const root = tempDir({ "package.json": "{}", "ui/Price.tsx": "export default () => <p />;\n", "empty/a.md": "" });
    const { code, stderr } = await run(root, ["empty"]);
    expect(stderr).toContain("Name a component: npx 120fps ui/Price.tsx\n");
    expect(code).toBe(2);
  });

  it("ends with exit code 130 on Ctrl+C", async () => {
    // Windows cannot send a signal to a child, so the child raises it itself, before a browser brings its own handler.
    const interrupt = `const write = process.stderr.write; process.stderr.write = function (...args) { process.emit("SIGINT"); return write.apply(this, args); };`;
    const env = { NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(interrupt)}` };
    const { code, stdout } = await run(path.join(FIXTURES, "shop"), ["ui/Price.tsx"], { env });
    expect([code, stdout]).toEqual([130, ""]);
  });

  it("compares what changed when it is given no file", async () => {
    const root = copyOf("changes");
    const blob = "x".repeat(310_000);
    const users = [1, 2, 3, 4, 5, 6].map((number) => [
      `User${number}.tsx`,
      `import { label } from "./label";\nexport default () => <p>{label}</p>;\n`,
    ]);
    write(root, {
      ...Object.fromEntries(users),
      "label.ts": `export const label = "old";\n`,
      ".gitignore": "node_modules\n",
      "node_modules/heavy/package.json": `{ "name": "heavy", "type": "module", "main": "index.js" }`,
      "node_modules/heavy/index.js": `export const blob = "${blob}";\nconst end = performance.now() + 60;\nwhile (performance.now() < end);\n`,
    });
    commitAll(root);

    write(root, { "theme.css": "h2 {\n  color: blue;\n}\n", "label.ts": `export const label = "new";\n` });
    const helpers = await run(root, []);
    expect(helpers.stdout).toContain("note: Measured because it uses code that changed.");
    expect(helpers.stdout).toContain(
      "5 components compared with the last commit: 0 fail, 0 error, 5 pass; 2 not measured",
    );
    expect(helpers.stdout).toMatch(/SKIP {2}User\d\.tsx {2}Uses code that changed, but only the 5 nearest/);
    expect(helpers.stdout).toContain("SKIP  theme.css  Changed, but no component imports it by itself.");
    // None of the changed files is a component.
    expect(helpers.code).toBe(0);
    git(root, "commit", "-qam", "helpers");

    const card = `// A heading.\nimport { blob } from "heavy";\n\nexport default function Card() {\n  return <h2 title={blob.slice(0, 1)}>Card</h2>;\n}\n`;
    write(root, { "Card.tsx": card });
    const { code, reports } = reportsOf(await run(root, ["--json"]));
    expect(reports.map(({ file, verdict }) => [file, verdict])).toEqual([["Card.tsx", "fail"]]);
    // Nothing got slower: what the change added fails on its own.
    expect(reports[0]!.metrics.filter(({ fails }) => fails)).toEqual([]);
    expect(causes(reports[0]!)).toEqual(["heavy-import Card.tsx:2"]);
    expect(code).toBe(1);

    git(root, "commit", "-qam", "change");
    const nothing = reportsOf(await run(root, ["--json"]));
    expect(nothing.reports).toMatchObject([
      { verdict: "skip", base: "the last commit", error: { message: "No component changed since the last commit." } },
    ]);
    expect(nothing.code).toBe(0);
  });

  it("starts no further changed component after 4 minutes and lists them", async () => {
    const root = copyOf("changes");
    commitAll(root);
    write(root, { "Start.tsx": `// A change.\n${readFileSync(path.join(root, "Start.tsx"), "utf8")}` });
    // As if the run had already taken that long.
    const late = `const now = performance.now.bind(performance); performance.now = () => now() + 240_000;`;
    const env = { NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(late)}` };
    const { code, reports } = reportsOf(await run(root, ["--json"], { env }));
    expect(reports.map(({ file, verdict, error }) => [file, verdict, error?.message])).toEqual([
      ["Start.tsx", "skip", "No component is started after 4 minutes. Measure it with: npx 120fps <file> --vs HEAD"],
    ]);
    expect(code).toBe(0);
  });

  it("measures what a branch changed with --vs main, with only the budgets that are set", async () => {
    const root = copyOf("changes");
    commitAll(root);
    git(root, "checkout", "-qb", "feature");
    for (const name of ["Slow.tsx", "Start.tsx"])
      write(root, { [name]: `// Still the same.\n${readFileSync(path.join(root, name), "utf8")}` });
    git(root, "commit", "-qam", "comments");
    rmSync(path.join(root, "theme.css"));

    const { code, reports } = reportsOf(await run(root, ["--vs", "main", "--budget", "update=5", "--json"]));
    const failing = reports.map(({ file, verdict, metrics }) => [
      file,
      verdict,
      metrics.filter(({ fails }) => fails).map(({ name }) => name),
    ]);
    // Both mounts are far over the default budget, which does not count next to --vs.
    expect(failing, JSON.stringify(reports)).toEqual([
      ["Slow.tsx", "fail", ["update"]],
      ["Start.tsx", "pass", []],
    ]);
    // Its cause is named, so nobody is sent to measure again.
    expect(reports[1]!.notes).toContain("Not slower, but still over budget.");
    expect(reports[1]!.findings.map(({ status }) => status)).toContain("remaining");
    expect(code).toBe(1);
  });
});
