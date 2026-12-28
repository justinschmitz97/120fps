import ts = require("typescript");
import { targetOf } from "./component.js";
import { captured } from "./files.js";
import { nodesIn } from "./syntax.js";

/** Values and names of a union member that show nothing, or only that something is still missing. */
export const BLANK = /^(|none|empty|loading|pending|idle|error|hidden|disabled|closed)$/i;
/** Props that change what a component is, or that only repeat another prop. */
export const SKIPPED =
  /^(ref|key|as|asChild|render|component|className|classNames|style|sx|css|slots?|slotProps|default[A-Z].*|data-.*|aria-.*|dangerouslySetInnerHTML|errors?|errorMessage|(?!on[A-Z]|show|with)\w+(Error|_error)(Message)?)$/;
export const ICON = `(p) => h("svg", { width: 16, height: 16, viewBox: "0 0 16 16", className: p.className }, h("circle", { cx: 8, cy: 8, r: 6 }))`;

/** A list with entries, or from a call that is told how many. */
const FILLED = /^(\(\) => )?\(?(\[\s*[^\]\s]|Array\.from\(\{|(new )?[\w.]+(<[^(]*>)?\((?!\[\])[^)]*\d)/;

export class PropCode {
  private readonly body: string;
  private readonly receiver: string;
  private readonly compared: string;
  private readonly comparedInOther: string;
  /** While the values of the scene `OTHER_VALUES` are written. */
  isOther = false;
  /** Each prop that it destructures, with its default and the name it gets. */
  private readonly bound: Map<string, ts.BindingElement>;

  constructor(component: ts.Type, code?: ts.SignatureDeclaration) {
    const [parameter] = component.getCallSignatures()[0]?.getParameters() ?? [];
    const declared = code?.parameters[0] ?? parameter?.valueDeclaration;
    const name = declared && ts.isParameter(declared) ? declared.name : undefined;
    const body = name ? declared?.parent : component.symbol?.valueDeclaration;
    this.body = body?.getText() ?? "";
    this.receiver = name && ts.isIdentifier(name) ? name.text : "props";
    this.compared = comparedLiterals(this.body, declared?.getSourceFile().text);
    this.comparedInOther = comparedLiterals(this.body, declared?.getSourceFile().text, true);
    const isProps = (node?: ts.Node) => node?.getText().replace(/^this\./, "") === this.receiver;
    const taken = body ? nodesIn(body, ts.isVariableDeclaration).filter(({ initializer }) => isProps(initializer)) : [];
    const patterns = [name, ...taken.map((one) => one.name)];
    const binding = patterns.flatMap((one) => (one && ts.isObjectBindingPattern(one) ? [...one.elements] : []));
    this.bound = new Map(binding.map((element) => [(element.propertyName ?? element.name).getText(), element]));
  }

  private localName = (name: string) => this.bound.get(name)?.name.getText() ?? name;

  /** `= []` stands for missing data; any other default is a value the component is known to work with. */
  hasDefault(name: string, isList: boolean, checker: ts.TypeChecker): boolean {
    const given = this.bound.get(name)?.initializer;
    const fallback = given?.getText() ?? "null";
    if (/^(\(\) => )?\(?(\[\]|\{\}|""|''|null|undefined)( as [^)]+)?\)?$/.test(fallback)) return false;
    // `= rows`, in Vue `() => rows`: what these are, their own declaration says.
    const named = given && ts.isArrowFunction(given) ? given.body : given;
    const symbol = named && ts.isIdentifier(named) ? checker.getSymbolAtLocation(named) : undefined;
    const declared = symbol && targetOf(symbol, checker).valueDeclaration;
    const list = declared && ts.isVariableDeclaration(declared) ? declared.initializer : (declared ?? given);
    return !isList || FILLED.test(list?.getText() ?? "");
  }

  /** `error ? <Alert /> : <Table />`, `if (notice) return <p>…`, `children ?? <Months />`: with it the component shows something else. */
  hidesTheRest(name: string): boolean {
    const local = `(?<![\\w.])(?:props\\.)?${this.localName(name)}`;
    return new RegExp(`\\bif \\(${local}\\)\\s*\\{?\\s*return\\b|${local} \\?\\??\\s*\\(?\\s*(html\`\\s*)?<`).test(
      this.body,
    );
  }

  /** The names a component without prop types reads: `props.title` and `const { title } = props`. */
  readNames(): string[] {
    const { body, receiver } = this;
    const read = captured(body, new RegExp(`\\b${receiver}\\??\\.(\\w+)`, "g"));
    const patterns = captured(body, new RegExp(`\\{([^{}]*)\\}\\s*=\\s*(?:this\\.)?${receiver}\\b`, "g"));
    const taken = patterns.flatMap((names) => names.split(",")).map((entry) => entry.replace(/[:=][^]*/, "").trim());
    // Behind memo() without its types, only the destructuring names them; what has a default keeps it.
    const plain = [...this.bound].flatMap(([name, { dotDotDotToken, initializer }]) =>
      dotDotDotToken || initializer || SKIPPED.test(name) ? [] : [name],
    );
    return [...new Set([...plain, ...read, ...taken])].filter((name) => /^\w+$/.test(name));
  }

  /** `createElement(tag)`, `<svelte:element this={tag}>`, `<component :is="tag">` */
  isTag(name: string): boolean {
    return new RegExp(`(\\bcreateElement\\(|\\bthis=\\{|:is=")${this.localName(name)}\\b(?![.(])`).test(this.body);
  }

  /** Without a type, the name and what the code does with it are all there is. `index` is the one to count with. */
  untyped(name: string, index: string, depth = 0): string {
    const local = this.localName(name);
    const uses = (pattern: string) => !depth && new RegExp(pattern).test(this.body);
    if (uses(`(?<![.\\w])${local}\\(|\\bon\\w+=\\{${local}\\}`)) return "() => {}";
    if (!depth && this.isTag(name)) return `"div"`;
    if (uses(`<${local}\\b`) && /^[A-Z]/.test(local)) return ICON;
    // A proxy has no keys to list.
    if (uses(`\\bObject\\.(keys|values|entries)\\((?:\\w+\\??\\.)?${local}\\b`))
      return `Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["id-" + i, any("entry", i)]))`;
    const isList = uses(`\\b${local}\\??\\.(map|filter|reduce|forEach|some|every|find|length)\\b`);
    return this.any(name, index, isList || (uses(`\\b${local}\\??\\.\\w`) ? false : undefined));
  }

  any = (name: string, index: string, isList?: boolean, depth = 0) =>
    `any(${JSON.stringify(name)}, ${index}, ${isList}, ${depth}, ${this.isOther ? this.comparedInOther : this.compared})`;
}

/** Prices of a cart from Shopify, also where a file only hands them on. */
const CART_MONEY = ["subtotalAmount", "totalAmount", "amountPerQuantity", "amountUsed"];

/** `status === "open"` and `switch (kind) { case "a":` → what the code looks for, by the name it reads. */
export function comparedLiterals(body: string, file = body, isOther = false): string {
  // `roles.includes("admin")` looks for it too; only a plural, since `url.includes("youtube")` is no whole value.
  const looksFor = (test: string) =>
    new RegExp(`(?<!typeof )(?<![\\w.])(?:\\w+\\??\\.)*(\\w+)(?:${test})["']([^"'\\n]*)["']`, "g");
  const valuesIn = (test: string) =>
    [...body.matchAll(looksFor(test))].map(([, name = "", value = ""]) => ({ name, value }));
  const found = valuesIn("\\s*===?\\s*|(?<=s)\\??\\.includes\\(");
  for (const block of body.split(/\bswitch\s*\(/).slice(1)) {
    const [, name] = block.match(/^(?:\w+\??\.)*(\w+)\)/) ?? [];
    if (name) found.push(...captured(block, /\bcase\s+["']([^"'\n]*)["']/g).map((value) => ({ name, value })));
  }
  // `if (status !== "ready") return` asks for it, `size !== "small" && <Table />` does not.
  if (isOther) found.push(...valuesIn("\\s*!==?\\s*").filter(({ name }) => !found.some((one) => one.name === name)));
  // What shows nothing stays out, and ids have to differ.
  const usable = found.filter(({ name, value }) => !/^(id|key|length)$/.test(name) && !BLANK.test(value));
  const byName = [...Map.groupBy(usable, ({ name }) => name)];
  // `<Money data={price} />` of Shopify takes nothing but its object, which is known by an empty list here.
  const handed = captured(file, /<Money\s+data=\{[\w?.]*?(\w+)\}/g);
  const money = file.includes("@shopify/hydrogen") ? [...CART_MONEY, ...handed] : [];
  const literals = byName.map(([name, all]): [string, string[]] => [name, all.map(({ value }) => value)]);
  return JSON.stringify(Object.fromEntries([...money.map((name) => [name, []]), ...literals]));
}
