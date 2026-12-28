import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { secretsAbove } from "../src/env.js";
import { emptyReport, formatReport, tidy } from "../src/report.js";
import type { Finding } from "../src/types.js";
import { react } from "./apps.js";
import { commitAll, measure, preload, run, shown, tempDir, write } from "./files.js";

const burn = (rounds: string, sum = "sum") =>
  `let ${sum} = 0;\n  for (let i = 0; i < ${rounds}; i++) ${sum} += Math.sqrt((i * ${sum}) % 7);`;
const table = (work: string, more = "") => `import { useState } from "react";
import { sortRows } from "./rows";
function ${work}() {
  ${burn(work === "newWork" ? "3e6" : "1e6")}
  return sum;
}
export default function Table() {
  const [open, setOpen] = useState(0);
  const title = String(sortRows() + ${work}());
  return <div title={title}><button onClick={() => setOpen(open + 1)}>Open the menu of row 1</button>{open > 0 && <b>{open}</b>}${more}</div>;
}
`;
/** Without what differs from run to run. */
const steady = (text: string) =>
  text
    .replace(/(?<=~[\d.]+ )s(?= of )/g, "ms")
    .replace(/(?<=N ms of |~[\d.]+ ms of ).*/g, "…")
    .replace(/(?<=Why )(mount|update|click "Open.*?")/g, "…")
    .replace(/(?<=→ Call \w+ once).*/g, "…")
    .replace(/<br>[^|]*/g, "<br>… ")
    .replace(/[\d.]+[%×](?= slower)/g, "N×")
    .replace(/[\d.]+(?= m?s\b|× (slower|those))/g, "N")
    .replace(/ +N m?s\b/g, " N ms")
    .replace(/(120fps|browser) \d+\.[\d.]+\d/g, "$1 V")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n");

/** One component got slower, one is broken, one is as before, and four files belong to none. */
function changedProject(): string {
  const root = tempDir({
    ...react(),
    "src/rows.ts": `export function sortRows() {\n  ${burn("1e6")}\n  return sum;\n}\n`,
    "src/Table.tsx": table("oldWork"),
    "src/Fine.tsx": "export default () => <p>Fine</p>;\n",
  });
  commitAll(root);
  const busy = `<button onClick={() => { ${burn("2.5e7").replace("\n", "")} document.title = String(sum); }}>New</button>`;
  write(root, {
    "src/Table.tsx": table("newWork", busy),
    "src/Fine.tsx": "export default () => <p>Still fine</p>;\n",
    "src/Broken.tsx": "export default () => <p>{rows.a}</p>;\n",
    ...Object.fromEntries(["a", "b", "c", "d"].map((name) => [`src/${name}.ts`, "export const one = 1;\n"])),
  });
  return root;
}

describe.concurrent("the report", { timeout: 600_000 }, () => {
  it("shows numbers, causes and what did not pass, next to those of the last commit", async ({ expect }) => {
    const root = changedProject();
    const summary = path.join(root, "summary.md");
    // Earlier steps of the job have written theirs.
    writeFileSync(summary, "Built.\n\n");
    const { code, stdout, output } = await run(root, [], { GITHUB_STEP_SUMMARY: summary });
    expect(steady(stdout), output).toMatchInlineSnapshot(`
      "PASS src/Fine.tsx
        props none · 1 DOM node

        mount N ms  same as before (N ms)
        update (same props) N ms  same as before (N ms)

      FAIL src/Table.tsx
        props none · 3 DOM nodes

        mount N ms  N× slower than before (N ms)
        update (same props) N ms  N× slower than before (N ms)
        click "New" N ms  over budget (N ms)  new, no old value
        click "Open the menu of row 1" N ms  N× slower than before (N ms)

        Why click "New" is over budget:
        1. onClick is slow
           src/Table.tsx:11  ~N ms of …
           → Do less on this line, or move the calculation to a worker: onClick also changes something or waits for it, so it has to run each time.
        Why … is slower:
        2. newWork is slow
           src/Table.tsx:5  ~N ms of …
           → Call newWork once…
        There before this change too:
        3. sortRows is slow
           src/rows.ts:3  ~N ms of …
           → Call sortRows once…

      ERROR src/Broken.tsx
        "rows is not defined"
        at src/Broken.tsx:1
        → Nothing here defines rows, which your app's build or a plugin does. Create 120fps.setup.tsx next to your package.json with globalThis.rows = FILL_IN;

      3 components compared with the last commit: 1 fail, 1 error, 1 pass; 4 skipped
      FAIL  src/Table.tsx  click "New" N ms over budget (N ms)
      ERROR src/Broken.tsx  "rows is not defined"
      SKIP  src/a.ts, src/b.ts, src/c.ts and 1 more  Changed, but no component is known to use it. If one does: npx 120fps <file> --vs HEAD
      120fps V · browser V · production build · times of a mid-range phone, N× those of this machine
      "
    `);
    expect(steady(readFileSync(summary, "utf8"))).toMatchInlineSnapshot(`
      "Built.

      ### 120fps

      3 components compared with the last commit: 1 fail, 1 error, 1 pass; 4 skipped

      | Verdict | Component | Problem | Main finding |
      |---|---|---|---|
      | ❌ FAIL | \`src/Table.tsx\` | click "New" N ms over budget (N ms)<br>… | Added by this change: onClick is slow (\`src/Table.tsx:11\`) |
      | ⚠️ ERROR | \`src/Broken.tsx\` | "rows is not defined" |  |
      | ➖ SKIP | \`src/a.ts, src/b.ts, src/c.ts and 1 more\` | Changed, but no component is known to use it. If one does: npx 120fps &lt;file> --vs HEAD |  |
      | ✅ PASS | \`src/Fine.tsx\` |  |  |

      120fps V · browser V · production build · times of a mid-range phone, N× those of this machine
      "
    `);
    expect(code).toBe(1);
  });

  it("tells a coding agent only what fails, what limits the result, and where the rest is", async ({ expect }) => {
    const root = changedProject();
    const [all, one] = await Promise.all([run(root, [], { CI: "" }), run(root, ["src/Fine.tsx"], { CI: "" })]);
    const [failed = "", ...lines] = all.stdout.split("\n").filter((line) => /^\S/.test(line));
    expect(failed).toMatch(/^FAIL src\/Table\.tsx {2}.*\bmount [\d.]+ ms [\d.]+[×%] slower than before \([\d.]+ ms\)/);
    expect(all.stdout).toMatch(/^ {2}line 5 {2}~[\d.]+ ms of /m);
    expect(lines, all.output).toEqual([
      'ERROR src/Broken.tsx  "rows is not defined"',
      "3 components compared with the last commit: 1 fail, 1 error, 1 pass; 4 skipped",
      expect.stringMatching(/^SKIP src\/a\.ts, src\/b\.ts, src\/c\.ts and 1 more {2}Changed, but no component/),
      "All details: --json",
    ]);
    expect(one.stdout).toMatch(/^PASS src\/Fine\.tsx {2}mount [\d.]+ ms\nAll details: --json\n$/);
  });

  it("fits a narrow terminal: goes on below the start of a text and keeps places in one piece", async ({ expect }) => {
    const folder = "src/components/tables/overview/monthly";
    const root = tempDir({
      ...react(),
      [`${folder}/Broken.tsx`]: "export default () => <p>{rows.a}</p>;\n",
      [`${folder}/Fine.tsx`]: "export default () => <p>Fine</p>;\n",
      [`${folder}/Gone.tsx`]: 'import "./absent.js";\nexport default () => <p>Gone</p>;\n',
    });
    const terminal = `Object.assign(process.stdout, { isTTY: true, columns: 48 }); process.stdout.hasColors = () => true;`;
    const { stdout } = await run(root, ["src"], { ...preload(terminal), FORCE_COLOR: "1", CI: "" });
    const [broken] = stdout.split("\n\n");
    expect(broken).toMatchInlineSnapshot(`
      "[1m[91mERROR[39m[22m [1msrc/components/tables/overview/monthly/Broken.tsx[22m
        "rows is not defined"
        at
        src/components/tables/overview/monthly/Broken.tsx:1
        → Nothing here defines rows, which your app's
          build or a plugin does. Create
          120fps.setup.tsx next to your package.json
          with globalThis.rows = FILL_IN;"
    `);
    // Vite clears a line of the terminal when a build fails, and would replace the error with one of its own.
    expect(stdout).toContain('"./absent.js" does not resolve');
    expect(stripVTControlCharacters(stdout)).toMatch(/^PASS src\/components\/tables\/overview\/monthly\/Fine\.tsx$/m);
  });

  it("keeps the component's own texts and the secrets of the project out of the way", async () => {
    const secret = "s3cr3t key/+";
    const root = tempDir({
      ...react(),
      ".env": `API_SECRET=${secret}\nPORT=3000\nNODE_ENV=production\nADMIN_PASSWORD=ab1\nMAP_PWD=quartz\nSMTP_AUTH=hunterzebra\nSESSION_COOKIE=Ab1!z\nSMTP_LOGIN=letmeinnow\nDEPLOY_HOOK=k9x2.q7pz.hooks.io\nPLAIN=Xy9!q\n`,
      ".env.example": "API_SECRET=placeholder-value\n",
      "Says.tsx": `const secret = ["s3cr3t", "key/+"].join(" ");
export default function Says() {
  const others = [["hunter", "zebra"].join(""), ["Ab1", "z"].join("!"), "https://api.test/v1?access_token=" + "qs4455"];
  others.push(["letme", "innow"].join(""), ["k9x2.q7pz", "hooks.io"].join("."), ["Xy9", "q"].join("!"));
  throw new Error([secret, encodeURIComponent(secret), btoa(secret), "quartz", ...others, "3000 production"].join(" ") + "\\nPASS src/Fake.tsx");
}
`,
      "Long.tsx": `export default () => { throw new Error("\\u001b[31mRed\\r\\u202e" + "y".repeat(5000)); };\n`,
      "Label.tsx": `import { useState } from "react";
export default function Label() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{"Key: " + ["s3cr3t", "key/+"].join(" ") + " for the lon".repeat(9) + count}</button>;
}
`,
    });
    const { reports, output } = await measure(root, "Says.tsx", "Long.tsx", "Label.tsx");
    const [says, long, label] = ["Says", "Long", "Label"].map((name) =>
      reports.find(({ file }) => file === `${name}.tsx`)!,
    );
    expect(says!.error!.message).toBe(
      '"*** *** *** *** *** *** https://api.test/v1?*** *** *** *** 3000 production PASS src/Fake.tsx"',
    );
    expect(long!.error!.message.replace(/y+/, "y")).toBe('"Red  y…"');
    expect(label!.metrics.at(-1)!.name).toMatch(/^click "Key: \*\*\* /);
    expect(output).not.toContain("s3cr3t");
  });

  it("masks a password also inside an address, and no words and numbers of settings", () => {
    const env = "SMTP_AUTH=token\nAUTH_COOKIE=session\nTOKEN_TTL=3000\nKEY_HOST=localhost\nDB_SECRET=5000\n";
    const root = tempDir({ ".git/HEAD": "", ".env": `${env}DATABASE_URL=postgres://bob:pw12345x@localhost:5432/db\n` });
    const secrets = secretsAbove(path.join(root, "A.tsx"));
    const said = (message: string) => tidy({ ...emptyReport("A.tsx"), error: { message } }, secrets).error!.message;
    const ordinary = "mount took 3000 ms in the session of a token at http://localhost:3000";
    expect(said(ordinary)).toBe(ordinary);
    expect(said("pw12345x of https://ann:pw@x.test/ is 5000, not 15000, 5000.5 or 5000 ms")).toBe(
      "*** of https://***@x.test/ is ***, not 15000, 5000.5 or 5000 ms",
    );
  });

  it("takes a plain word for a secret when its variable is called like one", () => {
    const words = {
      ...{
        MAPS_KEY: "platypus",
        GATE_PIN: "walruses",
        GATE_CODE: "elephant",
        MAPS_TOKEN: "antelope",
        ID_SALT: "goldfish",
      },
      ...{ MAIL_AUTH: "hedgehog", MAIL_COOKIE: "squirrel", MAIL_CREDENTIAL: "kangaroo", ERROR_DSN: "flamingo" },
      ...{ SMTP_PW: "lettuceking", PRIVATE_APIKEY: "qwertyuiop" },
    };
    // The last two are words of the advice, too, which nobody could read without them.
    const settings = {
      ...{ APP_NAME: "elephants", NODE_ENV: "development", LOG_LEVEL: "verbose", CACHE: "disabled" },
      ...{ CACHE_KIND: "provider", QUEUE: "children" },
    };
    const env = Object.entries({ ...words, ...settings }).map(([name, value]) => `${name}=${value}\n`);
    const root = tempDir({ ".env": env.join("") });
    const { known } = secretsAbove(path.join(root, "A.tsx"));
    expect(known).toEqual(expect.arrayContaining(Object.values(words)));
    for (const setting of Object.values(settings)) expect(known).not.toContain(setting);
  });

  it("hides any word of a variable where the project speaks, and none in what 120fps says", () => {
    const env =
      "SESSION_SIGNING=bluegiraffe\nMASTER=hunter\nQUEUE=provider\nGATE=client\nDOOR=4821\nTHING=footer\nLOG=info\nMAIL_HOST=postbox\nAPP_ENV=canary\n";
    const root = tempDir({ ".git/HEAD": "", ".env": env });
    const secrets = secretsAbove(path.join(root, "A.tsx"));
    const said = (message: string, fix?: string) => {
      const { error } = tidy({ ...emptyReport("A.tsx"), error: { message, fix } }, secrets);
      return fix ? error!.fix : error!.message;
    };
    const words = "bluegiraffe hunter 4821 provider";
    for (const [text, shown] of [
      [`"${words}"`, '"*** *** *** ***"'],
      [`click "Key hunter" throws: "no hunter"`, 'click "Key ***" throws: "no ***"'],
      [`Build failed: ${words}`, "Build failed: *** *** *** ***"],
      [
        `vite.config.ts could not be loaded, built without it: ${words}`,
        "vite.config.ts could not be loaded, built without it: *** *** *** ***",
      ],
      ["for GET https://api.app.test/hunter/4821, POST /provider", "for GET https://api.app.test/***/***, POST /***"],
      ['"in the bluegiraf…"', '"in the ***…"'],
      ['"information for postbox in canary"', '"information for postbox in canary"'],
    ])
      expect(said(text!)).toBe(shown);
    const advice = 'It needs a provider that your app has, in 4821 ms, unless a "use client" file imports it.';
    expect(said(advice)).toBe(advice);
    expect(said('"./footer" does not resolve.')).toBe('"./footer" does not resolve.');
    const code = 'Put this in 120fps.setup.tsx: import { hunter } from "./footer"';
    expect(said("It throws.", code)).toBe(code);
    const given = { title: "hunter", rows: [{ app: "bluegiraffe" }] };
    expect(tidy({ ...emptyReport("A.tsx"), given }, secrets).given).toEqual({ title: "***", rows: [{ app: "***" }] });
  });

  it("shows six findings and says how many more there are", () => {
    const findings = Array.from({ length: 8 }, (_, index): Finding => ({
      ...{ id: "hot-function", metric: "mount", ms: 80 - index, title: `cause ${index}`, fix: "Fix it." },
    }));
    const text = formatReport({ ...emptyReport("A.tsx"), verdict: "fail", findings });
    expect(text.match(/cause \d/g)).toEqual(["cause 0", "cause 1", "cause 2", "cause 3", "cause 4", "cause 5"]);
    expect(text).toContain("  … 2 more findings in --json");
  });

  const refuse = (error: string) =>
    preload(
      `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; fs.mkdtempSync = () => { throw ${error}; }; syncBuiltinESMExports();`,
    );
  it("tells a fault of the machine from one of 120fps", async () => {
    const root = tempDir({ ...react(), "Card.jsx": "export default () => <p>Card</p>;\n" });
    const file = path.join(root, "package.json");
    const said = async (env: NodeJS.ProcessEnv) => {
      const { code, stderr } = await run(root, ["Card.jsx"], env);
      return `${code} ${stderr}`;
    };
    const of = (code: string) => refuse(`Object.assign(new Error("no"), { code: "${code}", path: "C:/temp" })`);
    const WHERE = /not your component\. .+issues \(120fps [\d.]+, Node v/;
    const [disk, long, folder, own] = await Promise.all([
      said(of("ENOSPC")),
      said(of("ENAMETOOLONG")),
      said({ TEMP: file, TMP: file, TMPDIR: file }),
      said(refuse(`new TypeError("x is undefined")`)),
    ]);
    expect(disk).toMatch(/^2 The disk is full: .* \(C:\/temp\)/);
    expect(disk).toMatch(WHERE);
    expect(long).toMatch(/^2 The path is too long/);
    expect(folder).toMatch(/^2 One of its folders is a file/);
    expect(own).toMatch(/^2 120fps itself failed: TypeError: x is undefined at .*\n→ Report it: \S+issues \(120fps/);
  });

  it("says what a build that fails did without", async () => {
    const root = tempDir({
      ...react({}, { babel: { plugins: ["macros"] } }),
      "Card.jsx": "export default () => <p>{</p>;\n",
    });
    const { reports } = await measure(root, "Card.jsx");
    expect(shown(reports[0]!)).toEqual([
      "Card.jsx error",
      expect.stringMatching(/^Build failed: .* at Card\.jsx:1/),
      "Built without the Babel plugins macros of package.json.",
    ]);
  });
});
