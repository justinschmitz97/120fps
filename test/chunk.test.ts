import { build } from "vite";
import { expect, it } from "vitest";
import { Chunk } from "../src/chunk.js";
import { tempDir } from "./files.js";

const SOURCE = `const rows = [{ id: 1, price: 2 }, { id: 2, price: 3 }];
export function prices(shift?: { by: number }) {
  return rows.map((row) => ({
    id: row.id,
    label: "a, b, (c)",
    price: new Intl.NumberFormat("de").format(row.price + (shift?.by ?? 0)),
    text: rows
      .filter((other) => other.id !== row.id)
      .map((other) => \`(\${other.id}, \${row.id})\`).join(","),
  }));
}
`;

it("gives every line of the source lines of its own, without changing what the code does", async () => {
  const root = tempDir({ "a.ts": SOURCE });
  const output = await build({
    root,
    logLevel: "silent",
    configFile: false,
    build: { write: false, minify: false, sourcemap: true, lib: { entry: "a.ts", formats: ["es"] } },
  });
  const { code, map } = (output as any)[0].output[0];
  const chunk = new Chunk(code, map);
  const lineOf = (text: string) => {
    const line = chunk.code.split("\n").findIndex((line) => line.includes(text));
    return chunk.locate(line)!.originalLine + 1;
  };
  expect([lineOf("new Intl"), lineOf("filter("), lineOf("join(")]).toEqual([6, 8, 9]);
  const run = async (code: string) =>
    (await import(`data:text/javascript,${encodeURIComponent(code.replace(/\/\/# source.*/, ""))}`)).prices({ by: 1 });
  expect(await run(chunk.code)).toEqual(await run(code));
});

it("splits a line that ends in brackets from nowhere", () => {
  // The second argument is from line 2 of the source, the bracket after it from none.
  const chunk = new Chunk("f(a, b)", { version: 3, sources: ["a.vue"], names: [], mappings: "AAAA,EAAE,GACF,C" });
  expect(chunk.code).toBe("f(a, \nb)");
});
