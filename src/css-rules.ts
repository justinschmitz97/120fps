import { STYLES } from "./import-graph.js";

export interface Rule {
  /** Each with the ones around it, for a nested rule. */
  selectors: string[];
  /** The at-rules around it. */
  within: string[];
  body: string;
  index: number;
}

const blank = (text: string) => text.replace(/[^\n]/g, " ");
/** Without what a formatter may write in another way. */
export const tidy = (css: string) =>
  css
    .trim()
    .replace(/\s+/g, " ")
    .replaceAll("'", '"')
    .replace(/ ?([,>+~;]) ?|(?<=[:(]) | (?=\))/g, "$1");

/** The rules of a stylesheet or of the styles in a .vue file, and what stands outside of any. */
export function rulesIn(file: string, source: string): { rules: Rule[]; rest: string } {
  const styles = STYLES.test(file)
    ? source
    : source.replace(/^[^]*?<style[^>]*>|<\/style>[^]*?(<style[^>]*>|$)/g, blank);
  const plain = styles.replace(/\/\*[^]*?\*\//g, blank);
  const css = file.endsWith(".css") ? plain : plain.replace(/(?<![:"'(])\/\/.*/g, blank);
  const open: Rule[] = [];
  const rules: Rule[] = [];
  let [rest, start] = ["", 0];
  for (const { 0: token, index } of css.matchAll(/"[^"\n]*"|'[^'\n]*'|#\{[^}]*\}|[{};]/g)) {
    if (token.length > 1) continue;
    const text = css.slice(start, index);
    const around = open.at(-1);
    if (token === "{") {
      const isAt = /^\s*@/.test(text);
      // A comma in brackets is part of one selector.
      const own = isAt ? [] : text.split(/,(?![^()]*\))/).map(tidy);
      const nest = (parent: string) =>
        own.map((one) => (one.includes("&") ? one.replaceAll("&", parent) : `${parent} ${one}`));
      const rule = {
        selectors: around?.selectors.length ? (isAt ? around.selectors : around.selectors.flatMap(nest)) : own,
        within: [...(around?.within ?? []), ...(isAt ? [tidy(text)] : [])],
        body: "",
        index: start + text.search(/\S|$/),
      };
      open.push(rule);
      rules.push(rule);
    } else {
      const written = tidy(text) && `${tidy(text)};`;
      if (around) around.body += written;
      else rest += written;
      if (token === "}") open.pop();
    }
    start = index + 1;
  }
  return { rules: rules.filter(({ body }) => body), rest: rest + tidy(css.slice(start)) };
}

/** What only a preprocessor, a plugin or a scoped style makes sense of. */
const UNCLEAR = /[#$%@]|:(global|local|deep|slotted)\b|::v-|>>>/;

/** The selectors, with their media queries, of all rules that one side has and the other has not; nothing when not all of the change is in such rules. */
export function changedRules(file: string, now: string, old: string): Pick<Rule, "selectors" | "within">[] | undefined {
  const [after, before] = [now, old].map((source) => {
    const { rules, rest } = rulesIn(file, source);
    return { rest, rules: new Map(rules.map((rule) => [`${rule.within}|${rule.selectors}|${rule.body}`, rule])) };
  }) as [{ rest: string; rules: Map<string, Rule> }, { rest: string; rules: Map<string, Rule> }];
  const isMoved = [...after.rules.keys()].join() !== [...before.rules.keys()].join();
  const changed = [...after.rules, ...before.rules]
    .filter(([key]) => !(after.rules.has(key) && before.rules.has(key)))
    .map(([, rule]) => rule);
  const isClear = ({ selectors, within }: Rule) =>
    selectors.length > 0 &&
    !selectors.some((one) => UNCLEAR.test(one)) &&
    within.every((one) => /^@(media|layer|supports|container)\b/.test(one) && !UNCLEAR.test(one.slice(1)));
  return after.rest === before.rest && isMoved === changed.length > 0 && changed.every(isClear) ? changed : undefined;
}

/** Finds the element of `::before` and the like, which a page cannot be asked for. */
export const withoutPseudoElements = (selector: string) =>
  selector.replace(/(^|[\s>+~])?(?<!\\)(::[\w-]+(\([^)]*\))?|:(before|after)\b)/g, (_, start?: string) =>
    start === undefined ? "" : `${start}*`,
  );

/** The classes and tags that a selector asks for, whatever states of them it means. */
export const partsOf = (selector: string) =>
  selector.replace(/::?[\w-]+(\((?:[^()]|\([^()]*\))*\))?|\[[^\]]*\]/g, "").match(/\.?[a-z_][\w-]*/gi) ?? [];
