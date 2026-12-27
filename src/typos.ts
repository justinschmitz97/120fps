import path from "node:path";

/** The candidate with the fewest typos in its name and then in its folders, unless it is another word altogether. */
export function closest(name: string, candidates: string[]): string | undefined {
  const shareOfTypos = (text: string) =>
    typos(wordOf(text), wordOf(name)) / Math.max(wordOf(text).length, wordOf(name).length);
  const [best] = candidates.sort((a, b) => shareOfTypos(a) - shareOfTypos(b) || typos(a, name) - typos(b, name));
  return best && shareOfTypos(best) <= 0.5 ? best : undefined;
}

const wordOf = (file: string) => path.basename(file).replace(/\..*$/, "").toLowerCase();

/** Letters that only one of the two has. Swapped ones, the most common typo, do not count. */
function typos(a: string, b: string): number {
  const missing = (from: string, text: string) => [...from].reduce((rest, letter) => rest.replace(letter, ""), text);
  return missing(a, b).length + missing(b, a).length;
}
