import ts = require("typescript");
import { captured } from "./files.js";
import { PROPS } from "./frameworks/facts.js";
import { nodesIn } from "./syntax.js";

const SCRIPT = /<script((?:\s+[\w:-]+(?:=(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*>([^]*?)<\/script>/g;
const SNIPPET = `import("svelte").Snippet`;

/** What a component takes as one prop: `name: local = value`. */
interface Prop {
  name: string;
  local: string;
  value?: string;
  /** The source of a TypeScript type. */
  type?: string;
}

/** The scripts of a `.svelte` file as one TypeScript module with a component `PROPS` that takes its props. */
export function virtualScript(source: string): string {
  const scripts = [...source.matchAll(SCRIPT)].map(([, attributes = "", code = ""]) => ({ attributes, code }));
  const code = scripts.map((script) => script.code).join("\n");
  const markup = source.replace(SCRIPT, "");
  const tree = ts.createSourceFile("props.ts", code, ts.ScriptTarget.ESNext, true);
  const { pattern, type } = runes(tree, markup) ?? legacy(tree, markup);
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
    // What the code does with an untyped prop says what it is, and it is read as text.
    `export function ${PROPS}(${pattern}: ${type}) { /* ${readable(source)} */ }`,
  ].join("\n");
}

/** `{#each rows as row}` goes through a list like `rows.map(` does. */
const readable = (source: string) =>
  source.replace(/\{#each\s+([\w$.]+)/g, "$& $1.map").replaceAll("*/", "* /");

/** `let { size = "md" }: Props = $props()`. */
function runes(tree: ts.SourceFile, markup: string) {
  const declared = nodesIn(tree, ts.isVariableDeclaration).find(({ initializer }) =>
    /^\$props(<[^]*>)?\(\)$/.test(initializer?.getText() ?? ""),
  );
  if (!declared) return;
  const { name } = declared;
  const typed = declared.type?.getText() ?? jsDocType(declared);
  if (!ts.isObjectBindingPattern(name)) return { pattern: name.getText(), type: typed ?? "any" };
  const props = name.elements.flatMap((one): Prop[] => {
    if (one.dotDotDotToken) return [];
    const local = one.name.getText();
    return [{ name: (one.propertyName ?? one.name).getText(), local, value: defaultOf(one.initializer) }];
  });
  return { pattern: patternOf(props), type: typed ?? typeOf(props, markup) };
}

/** `export let size = "md"`, and the slots. */
function legacy(tree: ts.SourceFile, markup: string) {
  const isExported = ({ modifiers }: ts.VariableStatement) =>
    modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword);
  const lets = tree.statements
    .filter(ts.isVariableStatement)
    .filter((one) => isExported(one) && one.declarationList.flags & ts.NodeFlags.Let);
  const props = lets.flatMap(({ declarationList }) =>
    declarationList.declarations.map((one): Prop => {
      const name = one.name.getText();
      return { name, local: name, value: defaultOf(one.initializer), type: one.type?.getText() ?? jsDocType(one) };
    }),
  );
  // Slots that show nothing unless they are filled; what the others show by default is known to work.
  const slots = [...markup.matchAll(/<slot\b([^>]*?)(?:\/>|>\s*<\/slot>)/g)].map(
    ([, attributes = ""]) => attributes.match(/\bname=["']?([\w-]+)/)?.[1] ?? "children",
  );
  const named = [...new Set(slots)].filter((name) => name !== "children");
  const own = tree.statements.some(
    (one) => (ts.isInterfaceDeclaration(one) || ts.isTypeAliasDeclaration(one)) && one.name.text === "$$Props",
  );
  const types = [
    own ? "$$Props" : typeOf(props, markup),
    ...(slots.includes("children") ? [`{ children?: ${SNIPPET} }`] : []),
    ...(named.length ? [`{ $$slots?: { ${named.map((name) => `"${name}": ${SNIPPET};`).join(" ")} } }`] : []),
  ];
  return { pattern: patternOf(props), type: types.join(" & ") };
}

const patternOf = (props: Prop[]) =>
  `{ ${props.map(({ name, local, value }) => `${name === local ? name : `${name}: ${local}`}${value ? ` = ${value}` : ""}`).join(", ")} }`;

/** For props without any: a snippet when the markup renders it, else that of the default. */
function typeOf(props: Prop[], markup: string): string {
  const fields = props.map(({ name, local, value, type }) => {
    const isRendered = new RegExp(`\\{@render\\s+${local.replace("$", "\\$")}\\b`).test(markup);
    const known = type ?? (isRendered ? SNIPPET : value && /^(\[|["'\`]|-?\d|true\b|false\b)/.test(value) ? widened(value) : "any");
    return `${name}${value !== undefined || isRendered ? "?" : ""}: ${known};`;
  });
  return `{ ${fields.join(" ")} }`;
}

/** `"md"` is any text, and `[]` a list of nobody knows what. */
const widened = (value: string) =>
  value[0] === "[" ? "any[]" : /^["'`]/.test(value) ? "string" : /^-?\d/.test(value) ? "number" : "boolean";

/** Undefined without one. `$bindable("")` has it as its argument. */
function defaultOf(node: ts.Expression | undefined): string | undefined {
  if (node && ts.isCallExpression(node) && node.expression.getText() === "$bindable") return defaultOf(node.arguments[0]);
  return node?.getText();
}

function jsDocType(node: ts.VariableDeclaration): string | undefined {
  return ts.getJSDocType(node)?.getText();
}

/** `@typedef {Object} Props` with its `@property` lines, as `sv migrate` writes them. */
function typedefs(code: string): string[] {
  const comments = captured(code, /\/\*\*([^]*?)\*\//g).filter((text) => text.includes("@typedef"));
  return comments.map((text) => {
    const [, type = "Object", name] = text.match(/@typedef\s+\{([^]*?)\}\s+(\w+)/) ?? [];
    const fields = [...text.matchAll(/@property\s+\{(.*)\}\s+(\[?)([\w$]+)/g)].map(
      ([, type, isOptional, field]) => `${field}${isOptional && "?"}: ${type};`,
    );
    return name ? `type ${name} = ${/^object$/i.test(type) ? `{ ${fields.join(" ")} }` : type};` : "";
  });
}
