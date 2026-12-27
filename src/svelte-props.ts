import path from "node:path";
import ts = require("typescript");
import { captured } from "./files.js";
import { PROPS } from "./frameworks/facts.js";
import { nodesIn } from "./syntax.js";

export const SCRIPT = /<script((?:\s+[\w:-]+(?:=(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*>([^]*?)<\/script>/g;
/** Without comments of the markup; those in a script stay. */
export const ownParts = (source: string) =>
  source.replace(/(<script\b[^]*?<\/script>)|<!--[^]*?-->/g, (_, script = "") => script);
const SNIPPET = `import("svelte").Snippet`;
const WITHOUT = "Without__";

/** What a component takes as one prop: `name: local = value`. */
interface Prop {
  name: string;
  local: string;
  value?: string;
  /** The source of a TypeScript type. */
  type?: string;
}

/** The scripts of a `.svelte` file as one TypeScript module with a component `PROPS` that takes its props. */
export function virtualScript(written: string, file: string): string {
  const source = ownParts(written);
  const scripts = [...source.matchAll(SCRIPT)].map(([, attributes = "", code = ""]) => ({ attributes, code }));
  const code = scripts.map((script) => script.code).join("\n");
  const markup = source.replace(SCRIPT, "");
  const tree = ts.createSourceFile("props.ts", code, ts.ScriptTarget.ESNext, true);
  const [, route] = path.basename(file).match(/^\+(page|layout)\b/) ?? [];
  const { pattern, type } = runes(tree, markup, route) ?? legacy(tree, markup, route);
  // As a type of the module, since the types in the script use it, too.
  const generics = scripts.flatMap(({ attributes }) => captured(attributes, /\bgenerics=(?:"([^"]*)"|'[^']*')/g));
  const parameters = generics.flatMap((text) => {
    const [declared] = ts.createSourceFile("g.ts", `type G<${text}> = 0`, ts.ScriptTarget.ESNext, true).statements;
    return (declared as ts.TypeAliasDeclaration).typeParameters?.map(
      ({ name, constraint }) => `type ${name.text} = ${constraint?.getText() ?? "any"};`,
    );
  });
  return [
    code,
    ...parameters,
    ...typedefs(code),
    `type ${WITHOUT}<T, Name> = { [Key in keyof T as Key extends Name ? never : Key]: T[Key] };`,
    // What the code does with an untyped prop says what it is, and it is read as text.
    `export function ${PROPS}(${pattern}: ${type}) { /* ${readable(source)} */ }`,
  ].join("\n");
}

/** `{#each rows as row}` goes through a list like `rows.map(` does, and `{#if notice}…{:else}` is `notice ? <p>`. */
const readable = (source: string) =>
  source
    .replace(/\{#each\s+([\w$.]+)/g, "$& $1.map")
    .replace(/\{#if ([\w.]+)\}(?=(?:(?!\{[#/]if)[^])*\{:else)/g, "$& $1 ? <")
    .replaceAll("*/", "* /");

/** What SvelteKit gives a page or layout without a type: its editor tools add that. */
const typeInRoute = (name: string, route?: string) =>
  route && name === "data" ? `import("./$types").${route === "page" ? "PageData" : "LayoutData"}` : undefined;

/** `let { size = "md" }: Props = $props()`. */
function runes(tree: ts.SourceFile, markup: string, route?: string) {
  const declared = nodesIn(tree, ts.isVariableDeclaration).find(({ initializer }) =>
    /^\$props(<[^]*>)?\(\)(\s+(as|satisfies)\s[^]*)?$/.test(initializer?.getText() ?? ""),
  );
  if (!declared) return;
  const { name, initializer } = declared;
  const cast = initializer && (ts.isAsExpression(initializer) || ts.isSatisfiesExpression(initializer)) && initializer;
  const typed = (declared.type ?? (cast || undefined)?.type)?.getText() ?? jsDocType(declared);
  if (!ts.isObjectBindingPattern(name)) {
    const whole = name.getText();
    const used = new Set(captured(tree.text + markup, new RegExp(`\\b${whole}\\.(\\w+)`, "g")));
    const props = [...used].map((one) => ({ name: one, local: `${whole}.${one}` }));
    return { pattern: whole, type: typed ?? typeOf(props, markup, route) };
  }
  const all = name.elements.flatMap((one): Prop[] => {
    if (one.dotDotDotToken) return [];
    const local = one.name.getText();
    return [{ name: (one.propertyName ?? one.name).getText(), local, value: defaultOf(one.initializer) }];
  });
  const props = all.filter((one) => isGiven(one, markup, route));
  const left = all.filter((one) => !props.includes(one)).map((one) => `"${one.name}"`);
  // `Omit` would lose the members of a union, and every name next to an index signature.
  const type = typed && left.length ? `${WITHOUT}<${typed}, ${left.join(" | ")}>` : typed;
  return { pattern: patternOf(props), type: type ?? typeOf(props, markup, route) };
}

/** `export let size = "md"`, and the slots. */
function legacy(tree: ts.SourceFile, markup: string, route?: string) {
  const isExported = ({ modifiers }: ts.VariableStatement) =>
    modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword);
  const lets = tree.statements
    .filter(ts.isVariableStatement)
    .filter((one) => isExported(one) && one.declarationList.flags & ts.NodeFlags.Let);
  const declared = lets.flatMap(({ declarationList }) => [...declarationList.declarations]);
  const all = declared.map((one): Prop => {
    const name = one.name.getText();
    return { name, local: name, value: defaultOf(one.initializer), type: one.type?.getText() ?? jsDocType(one) };
  });
  // An element that it can do without.
  const isElement = ({ value, type = "" }: Prop) => value === "null" && /\b(HTML|SVG)\w*Element\b/.test(type);
  const props = all.filter((one) => !isElement(one) && isGiven(one, markup, route));
  // Slots that show nothing unless they are filled; what the others show by default is known to work.
  const slots = [...markup.matchAll(/<slot\b([^>]*?)(?:\/>|>\s*<\/slot>)/g)].map(
    ([, attributes = ""]) => attributes.match(/\bname=["']?([\w-]+)/)?.[1] ?? "children",
  );
  const named = [...new Set(slots)].filter((name) => name !== "children");
  const own = tree.statements.some(
    (one) => (ts.isInterfaceDeclaration(one) || ts.isTypeAliasDeclaration(one)) && one.name.text === "$$Props",
  );
  const types = [
    own ? "$$Props" : typeOf(props, markup, route),
    ...(slots.includes("children") ? [`{ children?: ${SNIPPET} }`] : []),
    ...(named.length ? [`{ $$slots?: { ${named.map((name) => `"${name}": ${SNIPPET};`).join(" ")} } }`] : []),
  ];
  return { pattern: patternOf(props), type: types.join(" & ") };
}

/** Not the element that the component finds itself, and not what a sent form came to, which takes the place of the form. */
const isGiven = ({ name, local }: Prop, markup: string, route?: string) =>
  !markup.includes(`bind:this={${local}}`) && !(route && name === "form");

const patternOf = (props: Prop[]) =>
  `{ ${props.map(({ name, local, value }) => `${name === local ? name : `${name}: ${local}`}${value ? ` = ${value}` : ""}`).join(", ")} }`;

/** For props without any: a snippet when the markup renders it, else that of the default. */
function typeOf(props: Prop[], markup: string, route?: string): string {
  const fields = props.map(({ name, local, value, type }) => {
    const own = local.replace(/[$.]/g, "\\$&");
    const isRendered = name === "children" || new RegExp(`\\{@render\\s+${own}\\b`).test(markup);
    const isHandler = /^on[a-z]+$/.test(name) && new RegExp(`<\\w[^<>]*\\s(on\\w+=)?\\{${own}\\}`).test(markup);
    const known =
      type ??
      typeInRoute(name, route) ??
      (isHandler
        ? "(...args: any[]) => void"
        : isRendered
          ? SNIPPET
          : value && /^(\[|["'\`]|-?\d|true\b|false\b)/.test(value)
            ? widened(value)
            : "any");
    return `${name}${value !== undefined || isRendered ? "?" : ""}: ${known};`;
  });
  return `{ ${fields.join(" ")} }`;
}

/** `"md"` is any text, and `[]` a list of nobody knows what. */
const widened = (value: string) =>
  value[0] === "[" ? "any[]" : /^["'`]/.test(value) ? "string" : /^-?\d/.test(value) ? "number" : "boolean";

/** Undefined without one. `$bindable("")` has it as its argument. */
function defaultOf(node: ts.Expression | undefined): string | undefined {
  if (node && ts.isCallExpression(node) && node.expression.getText() === "$bindable")
    return defaultOf(node.arguments[0]);
  return node?.getText();
}

function jsDocType(node: ts.VariableDeclaration): string | undefined {
  const type = ts.getJSDocType(node)?.getText();
  return type && withoutStars(type);
}

const withoutStars = (comment: string) => comment.replace(/^[ \t]*\*(?!\/) ?/gm, "");

/** `@typedef {Object} Props` with its `@property` lines, as `sv migrate` writes them. */
function typedefs(code: string): string[] {
  const comments = captured(code, /\/\*\*([^]*?)\*\//g)
    .filter((text) => text.includes("@typedef"))
    .map(withoutStars);
  return comments.map((text) => {
    const [, type = "Object", name] = text.match(/@typedef\s+\{([^]*?)\}\s+(\w+)/) ?? [];
    const fields = [...text.matchAll(/@property\s+\{(.*)\}\s+(\[?)([\w$]+)/g)].map(
      ([, type, isOptional, field]) => `${field}${isOptional && "?"}: ${type};`,
    );
    return name ? `type ${name} = ${/^object$/i.test(type) ? `{ ${fields.join(" ")} }` : type};` : "";
  });
}
