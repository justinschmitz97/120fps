export function columnsOf(rows: string[]): string[] {
  return [...rows[0]]
    .map((_, x) => rows.map((row, y) => (row[x] === "#" ? `M${x + 0.5} ${y + 0.5}h0` : "")).join(""))
    .filter(Boolean);
}

export const pathOf = (rows: string[]) => columnsOf(rows).join("");

export const glyphs = {
  arrow: columnsOf(["..#..", "...#.", "#####", "...#.", "..#.."]),
  copy: columnsOf(["####.", "#....", "#.###", "#.###", "..###"]),
  core: columnsOf([".....", ".###.", ".###.", ".###.", "....."]),
  cross: columnsOf(["#...#", ".#.#.", "..#..", ".#.#.", "#...#"]),
  dash: columnsOf([".....", ".....", "#####", ".....", "....."]),
  play: columnsOf([".#...", ".##..", ".###.", ".##..", ".#..."]),
  tick: columnsOf([".....", "....#", "...#.", "#.#..", ".#..."]),
};

export type Glyph = keyof typeof glyphs;
