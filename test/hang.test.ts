import { describe, expect, it } from "vitest";
import { isHung } from "../src/hang.js";
import { PLAIN, react } from "./apps.js";
import { driving, measure, reportsOf, run, tempDir } from "./files.js";

/** In seconds, on a machine with 8 processors. */
const spent = (passed: number, used: number, idle: number) => ({
  ...{ passed: passed * 1000, used: used * 1000 },
  ...{ idle: idle * 1000, all: passed * 8000 },
});

it.each([
  ["computes all the time", true, spent(15, 14, 60)],
  ["computes, but not for so long yet", false, spent(14, 14, 60)],
  ["waits, although there are free processors", true, spent(15, 0.2, 90)],
  ["gets none of a busy machine", false, spent(15, 0.2, 2)],
  ["gets half of one", false, spent(20, 10, 30)],
  ["has computed for as long in the end", true, spent(28, 14, 2)],
  ["gets none for a minute", true, spent(60, 0.2, 2)],
])("a page that %s hangs: %s", (_, expected, seconds) => expect(isHung(seconds)).toBe(expected));

describe.concurrent(
  "on a machine without a free processor, whose clock runs ten times as fast",
  { timeout: 600_000 },
  () => {
    // From the first page on, since the browser has a limit of its own for its start.
    const HURRY = `if (!globalThis.isFast) { globalThis.isFast = true; const now = performance.now.bind(performance), later = setTimeout;
  performance.now = () => now() * 10; globalThis.setTimeout = (run, ms, ...rest) => later(run, ms / 10, ...rest);
  const os = process.getBuiltinModule("os"); os.cpus = () => []; process.getBuiltinModule("module").syncBuiltinESMExports(); }`;
    const busy = (ms: number) => `for (const end = Date.now() + ${ms}; Date.now() < end; );\n`;

    it.each([
      [
        "only takes its time",
        `export default () => {\n  if (!globalThis.wasSlow) ${busy(2500)}  globalThis.wasSlow = true;\n  return <p>Card</p>;\n};\n`,
        "pass",
        null,
      ],
      ["takes its time to load", `${busy(3500)}export default () => <p>Card</p>;\n`, "pass", null],
      ["never ends", "export default () => {\n  for (;;) Math.sqrt(2);\n};\n", "error", "hang"],
    ])("tells what %s", async (_, code, verdict, kind) => {
      const root = tempDir({ ...react(), "Card.jsx": code });
      const { reports, output } = reportsOf(await run(root, ["Card.jsx", "--json"], driving(HURRY)));
      expect([reports[0]!.verdict, reports[0]!.error?.kind ?? null], output).toEqual([verdict, kind]);
    });
  },
);

it("goes on after a click that waits for a request without an answer", { timeout: 600_000 }, async () => {
  const ask = `export default () => {
  const ask = () => {
    const request = new XMLHttpRequest();
    request.open("GET", "https://example.org/a", false);
    request.send();
  };
  return <button onClick={ask}>Ask</button>;
};
`;
  const root = tempDir({ ...react(), "Ask.jsx": ask, "Card.jsx": PLAIN });
  const { reports, output } = await measure(root, "Ask.jsx", "Card.jsx");
  const said = reports.map(({ file, verdict, findings }) => [file, verdict, ...findings.map(({ id }) => id)]);
  expect(said, output).toEqual([
    ["Ask.jsx", "fail", "hang"],
    ["Card.jsx", "pass"],
  ]);
});

it("names the component whose effect sets state after every render", { timeout: 600_000 }, async () => {
  const over = `import { useEffect, useState } from "react";

export default function Over() {
  const [n, set] = useState(0);
  useEffect(() => set(n + 1));
  return <p>{n}</p>;
}
`;
  const root = tempDir({ ...react(), "Over.jsx": over });
  const { reports, output } = await measure(root, "Over.jsx");
  const { kind, at, fix } = reports[0]!.error!;
  // Which line of the component was running is up to chance.
  expect([kind, at?.file, over.split("\n")[at!.line - 1]], output).toEqual([
    "hang",
    "Over.jsx",
    expect.stringMatching(/Over|useState|set\(|<p>/),
  ]);
  expect(fix).toContain("an effect that sets state after every render");
});
