import path from "node:path";
import { describe, expect, it } from "vitest";
import { react } from "./apps.js";
import { causes, driving, measure, preload, reasons, reportsOf, run, shown, tempDir } from "./files.js";

const crash = (call: string) => `export default () => {\n  ${call};\n  return <p>Card</p>;\n};\n`;
const PLAIN = "export default () => <p>Card</p>;\n";

describe.concurrent("the browser", { timeout: 600_000 }, () => {
  it("goes on when a page dies, and blames the component only the second time", async () => {
    // Well over the limit, since macOS counts less of it as in use, and nothing it could compress. A busy machine takes its time to fill it.
    const GREED = `const kept = [];
const noise = new Uint8Array(655360);
for (let at = 0; at < noise.length; at += 65536) crypto.getRandomValues(noise.subarray(at, at + 65536));
`;
    const root = tempDir({
      ...react(),
      "Once.jsx": crash('end("Once", 1, 1)'),
      "Timed.jsx": crash('end("Timed", 9, 9)'),
      "Twice.jsx": crash('end("Twice", 1, 9)'),
      "Clicked.jsx": `export default () => <button onClick={() => { end("Clicked", 1, 99); for (const end = Date.now() + 1000; Date.now() < end; ); }}>Go</button>;\n`,
      "Greedy.jsx":
        crash(`for (const end = Date.now() + 14_000; Date.now() < end; )
    if (kept.length < 3800) kept.push(noise.slice())`) + GREED,
      "Garbage.jsx":
        "export default () => <p>{Array.from({ length: 12 }, () => new Array(1e6).fill(0.5)).length}</p>;\n",
    });
    const dies = `const { seen } = globalThis.ends ??= { seen: {} };
await context.exposeBinding("end", async ({ page }, name, from, to) => { const count = (seen[name] = (seen[name] ?? 0) + 1); if (count < from || count > to) return;
  await (await context.newCDPSession(page)).send("Page.crash"); });
if (options?.permissions && !globalThis.opened) {
  globalThis.opened = context.newPage.bind(context);
  context.newPage = async () => { context.newPage = globalThis.opened; throw new Error("browserContext.newPage: Target crashed"); };
}`;
    const result = await run(
      root,
      ["*.jsx", "--json", "--budget", "mount=9999,update=9999,interaction=9999"],
      driving(dies),
    );
    const { reports, output } = reportsOf(result);
    const said = reports.map((report) => shown(report)).sort();
    const CRASHED = expect.stringMatching(/^The page crashed twice\. Most likely the component needs more memory/);
    expect(said, output).toEqual([
      ["Clicked.jsx error", CRASHED],
      ["Garbage.jsx pass"],
      ["Greedy.jsx error", expect.stringMatching(/^It takes more than 1\.5 GB of memory\. → /)],
      ["Once.jsx pass"],
      ["Timed.jsx pass"],
      ["Twice.jsx error", CRASHED],
    ]);
  });

  /** Two minutes without progress take 12 s. */
  const IN_A_HURRY =
    "const every = setInterval; globalThis.setInterval = (run, ms, ...rest) => every(run, ms / 10, ...rest);";
  it("ends the run when nothing happens for two minutes, and never because something is slow", async () => {
    const chain = Object.fromEntries(
      [1, 2, 3, 4].map((n) => [
        `late${n}.js`,
        n < 4 ? `export * from "./late${n + 1}.js";\n` : "export const n = 4;\n",
      ]),
    );
    const root = tempDir({
      ...react(),
      ...chain,
      "vite.config.js": `const wait = (ms) => new Promise((done) => setTimeout(done, ms));
export default { plugins: [{ name: "slow", transform: (code, id) =>
  /Stuck/.test(id) ? new Promise((done) => (globalThis.kept = done)) : /late/.test(id) ? wait(4000).then(() => null) : null }] };
`,
      "Slow.jsx": 'import { n } from "./late1.js";\nexport default () => <p>{n}</p>;\n',
      "Stuck.jsx": PLAIN,
      "Later.jsx": PLAIN,
    });
    const [built, asked] = await Promise.all([
      run(root, ["Slow.jsx", "Stuck.jsx", "Later.jsx", "--json"], preload(IN_A_HURRY)),
      run(
        root,
        ["Later.jsx", "--json"],
        driving(
          `const newSession = context.newCDPSession; context.newCDPSession = async (page) => {
  const session = await newSession.call(context, page); const send = session.send.bind(session);
  session.send = (name, ...rest) => (name === "HeapProfiler.collectGarbage" ? new Promise(() => {}) : send(name, ...rest)); return session; };`,
          IN_A_HURRY,
        ),
      ),
    ]);
    const { reports, output } = reportsOf(built);
    expect(reports.map(shown).flat(), output).toEqual([
      "Stuck.jsx error",
      "Stopped while building: nothing happened for 120 s. → A plugin or a config here never finishes: see whether your own build does.",
      "Later.jsx skip",
      "Not measured, since the run stopped at Stuck.jsx. → Measure it by itself: npx 120fps Later.jsx",
      "Slow.jsx pass",
    ]);
    const { code, reports: alone, output: said } = reportsOf(asked);
    expect(shown(alone[0]!)[1], said).toMatch(
      /^Stopped while finding causes: nothing happened for 120 s\. → Run it again\./,
    );
    expect(code).toBe(2);
  });

  it("may take longer to start than anything else, and blames no plugin once the build is done", async () => {
    const root = tempDir({ ...react(), "Plain.jsx": PLAIN });
    const start = (change: string, first = "") =>
      run(root, ["Plain.jsx", "--json"], driving(change, IN_A_HURRY, first));
    const [slow, silent] = await Promise.all([
      start("", "await new Promise((done) => setTimeout(done, 16_000));"),
      start("await new Promise(() => {});"),
    ]);
    expect(reportsOf(slow).reports[0]!.verdict, slow.output).toBe("pass");
    expect(shown(reportsOf(silent).reports[0]!)[1], silent.output).toMatch(
      /^Stopped while opening the page: nothing happened for 120 s\. → Run it again\./,
    );
  });

  it("starts another one for the next component when it died", async () => {
    const root = tempDir({ ...react(), "Killer.jsx": PLAIN, "Next.jsx": PLAIN });
    // The first page of a browser is the one that takes the speed of the machine.
    const dies = `browser.pages = (browser.pages ?? 0) + 1;
if (browser.pages > 1 && !globalThis.isOver) { globalThis.isOver = true; await browser.close(); return newContext(options); }`;
    const { reports, output } = reportsOf(await run(root, ["Killer.jsx", "Next.jsx", "--json"], driving(dies)));
    expect(reports.map(shown).sort(), output).toEqual([
      ["Killer.jsx error", expect.stringMatching(/browser has been closed/)],
      ["Next.jsx pass"],
    ]);
  });

  it("opens no second page for a component that shows nothing and asks for nothing", async () => {
    const root = tempDir({
      ...react(),
      "Card.tsx": "export default ({ isOff = true }: { isOff?: boolean }) => (isOff ? null : <p>Card</p>);\n",
    });
    const opens = `process.getBuiltinModule("fs").writeSync(2, "page opened;");`;
    const { stderr } = await run(root, ["Card.tsx"], driving(opens));
    // The first one takes the speed of the machine.
    expect(stderr.match(/page opened;/g)).toHaveLength(2);
  });

  it("says when other programs take the processors and that matters, and blames no random data then", async () => {
    const root = tempDir({
      ...react(),
      "Card.jsx": `export default () => <p>{"x".repeat(1 + Math.random() * 9)}</p>;\n`,
    });
    // Nobody is ever idle here, and what this run uses itself is next to nothing of it.
    const busy = `const os = process.getBuiltinModule("os"); const times = () => ({ user: Date.now() * 1e4, nice: 0, sys: 0, idle: 0, irq: 0 });
os.cpus = () => [{ model: "", times: times() }]; process.getBuiltinModule("module").syncBuiltinESMExports();`;
    const measureWith = async (...options: string[]) =>
      reportsOf(await run(root, ["Card.jsx", "--json", ...options], driving("", busy)));
    const [{ reports, output }, fast] = await Promise.all([measureWith("--budget", "mount=0.1"), measureWith()]);
    expect(reports[0]!.notes, output).toContainEqual(
      expect.stringMatching(
        /^Other programs kept (99|100) % of the processors busy, so the numbers are rough: run it again later\.$/,
      ),
    );
    expect(reports[0]!.notes.filter((note) => /random data/.test(note))).toEqual([]);
    expect(
      fast.reports[0]!.notes.filter((note) => /Other programs|random data/.test(note)),
      fast.output,
    ).toEqual([]);
  });

  /** The work that stands for the speed of a machine; a mid-range phone takes 12.5 ms for it. */
  const LIST = `import { useLayoutEffect } from "react";
export default function List() {
  useLayoutEffect(() => {
    const list = document.createElement("div");
    for (let index = 0; index < 270; index++) {
      const row = document.createElement("p");
      const name = document.createElement("b");
      row.style.color = \`rgb(\${index % 255} 0 0)\`;
      name.textContent = \`row \${index}\`;
      row.append(name, \` value \${index * 1.7}\`);
      list.append(row);
    }
    document.body.append(list);
    list.getBoundingClientRect();
    list.remove();
  }, []);
  return <p>List</p>;
}
`;
  it("speaks the same language on every machine", async () => {
    const text = "[navigator.language, new Date(0).toLocaleDateString(), (1234.5).toLocaleString()].join()";
    const root = tempDir({ ...react(), "Lang.jsx": `export default () => { throw new Error(${text}); };\n` });
    // Chrome takes the one of the system, which is this very one in many places.
    const { output } = await measure(root, "Lang.jsx");
    expect(output).toContain("en-US,1/1/1970,1,234.5");
  });

  it("gives times of a mid-range phone, without those of the measuring", async () => {
    const root = tempDir({ ...react(), "List.jsx": LIST, "Plain.jsx": PLAIN });
    const { reports, output } = await measure(root, "List.jsx", "Plain.jsx");
    const [list, plain] = ["List", "Plain"].map(
      (name) => reports.find(({ component }) => component === name || component === "")!.metrics[0]!.total,
    );
    // 8 to 13 on all machines so far; half or twice the factor for a phone lies outside.
    expect(list! - plain!, output).toBeGreaterThan(7);
    expect(list! - plain!, output).toBeLessThan(15.5);
    expect(plain, output).toBeLessThan(4);
  });

  it("names no cause when it takes no samples, and does not wait for them for ever", async () => {
    const root = tempDir({
      ...react(),
      "Card.jsx": `function toRows() {\n  let sum = 0;\n  for (let i = 0; i < 5e6; i++) sum += Math.sqrt((i * sum) % 7);\n  return sum;\n}\nexport default () => <p>{toRows()}</p>;\n`,
    });
    const blind = `const open = context.newCDPSession.bind(context); context.newCDPSession = async (page) => { const session = await open(page); const send = session.send.bind(session);
session.send = async (method, ...rest) => { const answer = await send(method, ...rest); return method === "Profiler.stop" ? { profile: { nodes: [], timeDeltas: [], samples: [] } } : answer; }; return session; };`;
    const { reports, output } = reportsOf(
      // Far over it on every machine.
      await run(root, ["Card.jsx", "--json", "--budget", "mount=5"], driving(blind)),
    );
    expect(
      causes(reports[0]!).filter((cause) => cause.startsWith("hot-function")),
      output,
    ).toEqual([]);
    expect(reports[0]!.notes).toContainEqual(expect.stringMatching(/^No single cause for mount: \d+ ms JavaScript/));
  });

  it("is named when it is not the one that was asked for, and so are fallback fonts", async () => {
    const root = tempDir({
      ...react(),
      "Card.jsx": `Object.defineProperty(document.fonts, "ready", { get: () => new Promise(() => {}) });\n${PLAIN}`,
    });
    const { reports } = reportsOf(
      await run(root, ["Card.jsx", "--json"], { CHROME_PATH: path.join(root, "no-chrome") }),
    );
    expect(reports[0]!.environment, reasons(reports[0]!)).toMatchObject({
      browserVersion: expect.stringMatching(/^\d+\./),
      build: "production",
    });
    expect(shown(reports[0]!)).toEqual([
      "Card.jsx pass",
      expect.stringMatching(/^CHROME_PATH .*no-chrome did not start \(.+\), so [\w ]+ [\d.]+ measured\.$/),
    ]);
    expect(reports[0]!.notes).toContain(
      "Fonts did not load within 2 s, so the numbers were taken with fallback fonts.",
    );
  });

  // Elsewhere it is found at a fixed path.
  it.runIf(process.platform === "win32")("that cannot be had is one short error with a way out", async () => {
    const root = tempDir({ ...react(), "Card.jsx": PLAIN });
    // Windows sets PROGRAMFILES anew from PROGRAMW6432 for every process.
    const programs = ["PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432"];
    const places = ["HOMEDRIVE", "LOCALAPPDATA", "PLAYWRIGHT_BROWSERS_PATH", ...programs];
    const env = { ...Object.fromEntries(places.map((name) => [name, root])), HTTPS_PROXY: "http://127.0.0.1:9" };
    const { code, stdout, stderr } = await run(root, ["Card.jsx"], { ...env, CHROME_PATH: "C:/none.exe" });
    const said = `${stdout}${stderr}`.replace(/^(Card\.jsx(: [\w ]+)?|No Chromium, Chrome or Edge found.*)…\n/gm, "");
    expect(said.replace(/(?<=start )\(.+?\)(?=\. connect)|\(120fps .*\)/g, "(…)")).toBe(
      "Could not start a browser: CHROME_PATH C:/none.exe did not start (…). connect ECONNREFUSED 127.0.0.1:9\n→ Set CHROME_PATH to a Chrome or Chromium you have, or HTTPS_PROXY to download one through your proxy.\nThis is about this machine or installation, not your component. If 120fps is wrong, report it: https://github.com/justinschmitz97/120fps/issues (…)\n",
    );
    expect(code).toBe(2);
  });
});
