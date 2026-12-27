import ts = require("typescript");
import { captured } from "./files.js";

/** Values and names of a union member that show nothing, or only that something is still missing. */
export const BLANK = /^(|none|empty|loading|pending|idle|error|hidden|disabled|closed)$/i;
/** Props that change what a component is, or that only repeat another prop. */
export const SKIPPED =
  /^(ref|key|as|asChild|render|component|className|classNames|style|sx|css|slots?|slotProps|default[A-Z].*|data-.*|aria-.*|dangerouslySetInnerHTML|errors?|errorMessage|(?!on[A-Z]|show|with)\w+(Error|_error)(Message)?)$/;
export const ICON = `(p) => h("svg", { width: 16, height: 16, viewBox: "0 0 16 16", className: p.className }, h("circle", { cx: 8, cy: 8, r: 6 }))`;

export class PropCode {
  private readonly body: string;
  private readonly receiver: string;
  private readonly compared: string;
  /** Each prop that it destructures, with its default and the name it gets. */
  private readonly bound: Map<string, ts.BindingElement>;

  constructor(component: ts.Type, code?: ts.SignatureDeclaration) {
    const [parameter] = component.getCallSignatures()[0]?.getParameters() ?? [];
    const declared = code?.parameters[0] ?? parameter?.valueDeclaration;
    const name = declared && ts.isParameter(declared) ? declared.name : undefined;
    this.body = (name ? declared?.parent : component.symbol?.valueDeclaration)?.getText() ?? "";
    this.receiver = name && ts.isIdentifier(name) ? name.text : "props";
    this.compared = comparedLiterals(this.body, declared?.getSourceFile().text);
    const binding = name && ts.isObjectBindingPattern(name) ? name.elements : [];
    this.bound = new Map(binding.map((element) => [(element.propertyName ?? element.name).getText(), element]));
  }

  private localName = (name: string) => this.bound.get(name)?.name.getText() ?? name;

  /** `= []` stands for missing data; any other default is a value the component is known to work with. */
  hasDefault(name: string, isList: boolean): boolean {
    const fallback = this.bound.get(name)?.initializer?.getText() ?? "null";
    if (/^(\(\) => )?\(?(\[\]|\{\}|""|''|null|undefined)( as [^)]+)?\)?$/.test(fallback)) return false;
    // A list that code names elsewhere, like `= rows`, may well be empty.
    return !isList || /^(\(\) => )?\(?\[\s*[^\]\s]/.test(fallback);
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

  /** `rows[id].map(() => <Row />)` in Row itself: with entries that are made up it would find more of them for ever. */
  feedsItself(name: string): boolean {
    const [, own] = /(?:function|const)\s+(\w+)/.exec(this.body) ?? [];
    const isRead = new RegExp(`(?<![.\\w])(?:props\\.)?${this.localName(name)}(?:\\?\\.)?\\[`).test(this.body);
    return isRead && !!own && new RegExp(`<${own}\\b`).test(this.body);
  }

  /** Without a type, the name and what the code does with it are all there is. `index` is the one to count with. */
  untyped(name: string, index: string, depth = 0): string {
    const local = this.localName(name);
    const uses = (pattern: string) => !depth && new RegExp(pattern).test(this.body);
    if (uses(`(?<![.\\w])${local}\\(|\\bon\\w+=\\{${local}\\}`)) return "() => {}";
    if (uses(`<${local}\\b`) && /^[A-Z]/.test(local)) return ICON;
    if (!depth && this.feedsItself(name)) return "{}";
    // A proxy has no keys to list.
    if (uses(`\\bObject\\.(keys|values|entries)\\((?:\\w+\\??\\.)?${local}\\b`))
      return `Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["id-" + i, any("entry", i)]))`;
    const isList = uses(`\\b${local}\\??\\.(map|filter|reduce|forEach|some|every|find|length)\\b`);
    return this.any(name, index, isList || (uses(`\\b${local}\\??\\.\\w`) ? false : undefined));
  }

  any = (name: string, index: string, isList?: boolean, depth = 0) =>
    `any(${JSON.stringify(name)}, ${index}, ${isList}, ${depth}, ${this.compared})`;
}

const SHOPIFY_MONEY = ["price", "compareAtPrice", "subtotalAmount", "totalAmount", "amountPerQuantity", "amountUsed"];

/** `status === "open"` and `switch (kind) { case "a":` → what the code looks for, by the name it reads. */
export function comparedLiterals(body: string, file = body): string {
  // `roles.includes("admin")` looks for it too; only a plural, since `url.includes("youtube")` is no whole value.
  const looksFor = /(?<!typeof )(?<![\w.])(?:\w+\??\.)*(\w+)(?:\s*===?\s*|(?<=s)\??\.includes\()["']([^"'\n]*)["']/g;
  const found = [...body.matchAll(looksFor)].map(([, name = "", value = ""]) => ({ name, value }));
  for (const block of body.split(/\bswitch\s*\(/).slice(1)) {
    const [, name] = block.match(/^(?:\w+\??\.)*(\w+)\)/) ?? [];
    if (name) found.push(...captured(block, /\bcase\s+["']([^"'\n]*)["']/g).map((value) => ({ name, value })));
  }
  // What shows nothing stays out, and ids have to differ.
  const usable = found.filter(({ name, value }) => !/^(id|key|length)$/.test(name) && !BLANK.test(value));
  const byName = [...Map.groupBy(usable, ({ name }) => name)];
  // `price.amount`: money in one object, as Shopify's `<Money data={price} />` takes it.
  const read = captured(file, /(\w+)(?:\??\.(?:amount|currencyCode)\b|(?<=<Money\s+data=\{[\w?.]+)\})/g);
  // Hands it on to components in other files.
  const ofShopify = file.includes("@shopify/hydrogen") ? SHOPIFY_MONEY : [];
  const money = [...ofShopify, ...read].map((name): [string, string[]] => [name, []]);
  const literals = byName.map(([name, all]): [string, string[]] => [name, all.map(({ value }) => value)]);
  return JSON.stringify(Object.fromEntries([...money, ...literals]));
}
