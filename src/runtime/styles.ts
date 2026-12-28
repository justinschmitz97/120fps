const isStyle = (one: unknown) => one instanceof HTMLStyleElement || one instanceof CSSStyleSheet;
const WRITERS: [owner: object, names: string][] = [
  [CSSStyleSheet.prototype, "insertRule replaceSync"],
  [Node.prototype, "appendChild insertBefore textContent"],
  [Element.prototype, "append prepend innerHTML"],
];

export type StyleTimes = Record<string, { ms: number; longest: number }>;

/** Times what each line does to add style rules, until the function it returns is called. */
export function timeStyles(): () => StyleTimes {
  const spent: StyleTimes = {};
  const undo = WRITERS.flatMap(([owner, names]) =>
    names.split(" ").map((name) => {
      const known = Object.getOwnPropertyDescriptor(owner, name)!;
      const kind = known.set ? "set" : "value";
      const write = known[kind] as Function;
      const timed = function (this: unknown, ...given: unknown[]): unknown {
        if (![this, ...given].some(isStyle)) return write.apply(this, given);
        const start = performance.now();
        const result: unknown = write.apply(this, given);
        const ms = performance.now() - start;
        const caller = new Error().stack?.split("\n")[2] ?? "";
        const line = (spent[caller] ??= { ms: 0, longest: 0 });
        line.ms += ms;
        line.longest = Math.max(line.longest, ms);
        return result;
      };
      Object.defineProperty(owner, name, { ...known, [kind]: timed });
      return () => Object.defineProperty(owner, name, known);
    }),
  );
  return () => {
    for (const restore of undo) restore();
    return spent;
  };
}
