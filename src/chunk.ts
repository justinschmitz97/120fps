import { SourceMap } from "node:module";

interface Entry {
  originalSource?: string;
  originalLine: number;
  generatedColumn: number;
}

/** After these a line may end anywhere, so what follows can move to a line of its own. */
const BREAKABLE = /[([{,:?=>&|.]\s*(?=[\w$"'`([{!])/g;

/** The profiler counts by line, but the bundler joins lines: here each has code of only one line of the source. */
export class Chunk {
  readonly code: string;
  private readonly lines: string[];
  private readonly map: SourceMap;
  /** Where the lines of `code` begin in what the bundler wrote. */
  private readonly starts: [line: number, column: number][] = [];

  constructor(code: string, map: object) {
    this.map = new SourceMap(JSON.parse(JSON.stringify(map)));
    this.lines = code.split("\n").flatMap((text, line) => {
      const columns = [0, ...this.breaksIn(text, line)];
      this.starts.push(...columns.map((column): [number, number] => [line, column]));
      return columns.map((column, index) => text.slice(column, columns[index + 1]));
    });
    this.code = this.lines.join("\n");
  }

  /** Without a column: what the line begins with. */
  locate(line: number, column = this.lines[line]?.search(/\S/) ?? 0): Entry | undefined {
    const [[from, start] = [line, 0], next] = this.starts.slice(line, line + 2);
    return this.find(from, Math.min(start + column, next?.[0] === from ? next[1] - 1 : Infinity));
  }

  private breaksIn(text: string, line: number): number[] {
    // The brackets at the end of a line may come from nowhere.
    const [first, last] = [text.search(/\S/), Infinity].map((column) => this.find(line, column));
    if ((last?.originalSource ?? first?.originalSource)?.includes("node_modules/") !== false) return [];
    let current = first?.originalLine;
    return [...text.matchAll(BREAKABLE)].flatMap(({ index, 0: before }) => {
      const column = index + before.length;
      const entry = this.find(line, column);
      if (entry?.generatedColumn !== column || entry.originalLine === current) return [];
      current = entry.originalLine;
      return [column];
    });
  }

  private find(line: number, column: number): Entry | undefined {
    return this.map.findEntry(line, column) as Entry | undefined;
  }
}
