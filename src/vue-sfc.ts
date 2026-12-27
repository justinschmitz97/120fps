import { createRequire } from "node:module";
import ts = require("typescript");
import { captured } from "./files.js";
import { PROPS } from "./frameworks/index.js";
import { packageDirectory } from "./packages.js";
import { UserError } from "./types.js";

type Text = { content: string };

interface TemplateNode {
  tag?: string;
  /** Without a value: `<slot v-if="…">` or `<slot :name="…">`, which say `arg` and `exp` instead. */
  props?: { name: string; value?: Text; arg?: Text; exp?: Text; loc: { source: string } }[];
  children?: TemplateNode[];
}

/** The script blocks of a `.vue` file's `source`, or a module that exports plain options, as one TypeScript module with a component `PROPS` that takes its props. */
export function virtualScript(file: string, source: string, root: string): string {
  const { code, template } = file.endsWith(".vue") ? parse(source, root) : { code: source };
  const { types, defaults } = propsOf(code);
  // A render function calls them: `this.$slots.default()`.
  const names = template ? emptySlots(template) : captured(code, /\bslots\.(\w+)/g);
  const slots = [...new Set(names)].map((name) => `"${name}": () => string;`);
  if (slots.length) types.push(`{ "v-slots"?: { ${slots.join(" ")} } }`);
  return `${code}\nexport function ${PROPS}({ ${defaults.join(", ")} }: ${types.join(" & ") || "{}"}) {}`;
}

/** What `<el-config-provider namespace="ep">` and the like around an app's root come to, as a component of its own. */
export function vueWrapper(source: string, root: string): string | undefined {
  const { code, template } = parse(source, root);
  const imports = code.match(/^import\s[^;]*?\bfrom\s*["'][^"']+["']/gm) ?? [];
  const importOf = (name: string) => imports.find((line) => new RegExp(`\\b${name}\\b(?=.*from)`, "s").test(line));
  const nameOf = (tag = "") => tag.replace(/(?:^|-)(\w)/g, (_, letter: string) => letter.toUpperCase());
  // One that the app registers under a name of its own stays unknown here.
  const isKnown = (name: string) => !!importOf(name) || !new RegExp(`\\b${name}\\b`).test(code);
  const chain = wrappersIn(template).filter(({ tag }) => isKnown(nameOf(tag)));
  if (!chain.length) return;
  const namesIn = (text = "") =>
    text
      .replace(/"[^"]*"|'[^']*'/g, "")
      .match(/(?<![.\w$])(?!(?:true|false|null|undefined)\b)[A-Za-z_$][\w$]*(?![\w$]|\s*:)/g) ?? [];
  const used = new Set<string>();
  const use = (name: string) => {
    const line = importOf(name);
    if (line) used.add(line);
  };
  const opening = chain.map(({ tag = "", props = [] }) => {
    // What the app's own state decides stays at its default.
    const kept = props.filter(({ value, arg, exp }) => value || (arg && exp && namesIn(exp.content).every(importOf)));
    for (const { exp } of kept) namesIn(exp?.content).forEach(use);
    use(nameOf(tag));
    return `<${[tag, ...kept.map(({ loc }) => loc.source)].join(" ")}>`;
  });
  const closing = chain.map(({ tag }) => `</${tag}>`).reverse();
  return `<script setup lang="ts">\n${[...used].join("\n")}\n</script>\n<template>${opening.join("")}<slot />${closing.join("")}</template>`;
}

function wrappersIn(node: TemplateNode | undefined): TemplateNode[] {
  const { tag = "", children = [] } = node ?? {};
  const inner = children.map(wrappersIn).find((chain) => chain.length) ?? [];
  return node && /provider$|^[uv]-?app$/i.test(tag) ? [node, ...inner] : inner;
}

/** Of the project's Vue, also the one that pnpm keeps out of sight because only Nuxt depends on it. */
export function compilerSfc(root: string) {
  try {
    return createRequire(import.meta.url)(`${packageDirectory("vue", root)}/compiler-sfc`);
  } catch {
    throw new UserError("Vue 3 is not installed in this project. Install its dependencies first.");
  }
}

function parse(source: string, root: string): { code: string; template?: TemplateNode } {
  type Block = { content: string; ast?: TemplateNode } | null;
  const compiler: { parse(source: string): { descriptor: Record<"script" | "scriptSetup" | "template", Block> } } =
    compilerSfc(root);
  const { script, scriptSetup, template } = compiler.parse(source).descriptor;
  return { code: [script?.content, scriptSetup?.content].filter(Boolean).join("\n"), template: template?.ast };
}

/** Slots that show nothing unless they are filled; what the others show by default is known to work. */
function emptySlots(node: TemplateNode | undefined): string[] {
  const { tag, props = [], children = [] } = node ?? {};
  if (tag !== "slot" || children.length) return children.flatMap(emptySlots);
  if (props.some(({ arg }) => arg?.content === "name")) return [];
  return [props.find(({ name }) => name === "name")?.value?.content ?? "default"];
}

/** The props a component declares, in any of Vue's ways, as the sources of TypeScript types and of `name: _ = default`. */
function propsOf(code: string) {
  const types: string[] = [];
  const defaults: string[] = [];
  const visit = (node: ts.Node) => {
    const known = defaultOf(node);
    if (known) defaults.push(`${known.name}: _ = ${known.value.getText()}`);
    if (ts.isPropertyAssignment(node) && node.name.getText() === "props") types.push(runtimeProps(node.initializer));
    if (ts.isCallExpression(node)) {
      const called = node.expression.getText();
      const typed = node.typeArguments?.[0]?.getText();
      const [argument] = node.arguments;
      if (called === "defineProps") types.push(typed ?? (argument ? runtimeProps(argument) : "{}"));
      if (called === "defineModel") {
        const options = node.arguments.find(ts.isObjectLiteralExpression);
        const type = typed ?? (options ? runtimeType(optionOf(options, "type")) : "string");
        const name = argument && ts.isStringLiteral(argument) ? argument.text : "modelValue";
        types.push(`{ ${name}${optionOf(options, "default") ? "?" : ""}: ${type} }`);
      }
    }
    node.forEachChild(visit);
  };
  visit(ts.createSourceFile("props.ts", code, ts.ScriptTarget.ESNext, true));
  return { types, defaults };
}

/** From `withDefaults(…, { size: "lg" })`, `const { size = "lg" } = defineProps(…)` and `size: { default: "lg" }`. */
function defaultOf(node: ts.Node): { name: string; value: ts.Expression } | undefined {
  if (
    ts.isBindingElement(node) &&
    node.initializer &&
    /^defineProps\b/.test(node.parent.parent.initializer?.getText() ?? "")
  )
    return { name: (node.propertyName ?? node.name).getText(), value: node.initializer };
  if (!ts.isPropertyAssignment(node)) return;
  const name = node.name.getText();
  if ((node.parent.parent as ts.CallExpression).expression?.getText() === "withDefaults")
    return { name, value: node.initializer };
  const value = optionOf(node.initializer, "default");
  return value && { name, value };
}

const RUNTIME_TYPES: Record<string, string> = {
  String: "string",
  Number: "number",
  Boolean: "boolean",
  Function: "() => void",
  Date: "Date",
};

function runtimeProps(declared: ts.Expression): string {
  if (ts.isArrayLiteralExpression(declared))
    return `{ ${declared.elements.map((name) => `${name.getText()}: any;`).join(" ")} }`;
  if (!ts.isObjectLiteralExpression(declared)) return "{}";
  const fields = declared.properties.filter(ts.isPropertyAssignment).map(({ name, initializer }) => {
    const isRequired = optionOf(initializer, "required")?.getText() === "true";
    return `${name.getText()}${isRequired ? "" : "?"}: ${runtimeType(optionOf(initializer, "type") ?? initializer)};`;
  });
  return `{ ${fields.join(" ")} }`;
}

function optionOf(options: ts.Expression | undefined, key: string): ts.Expression | undefined {
  if (!options || !ts.isObjectLiteralExpression(options)) return;
  const fields = options.properties.filter(ts.isPropertyAssignment);
  return fields.find(({ name }) => name.getText() === key)?.initializer;
}

function runtimeType(type: ts.Expression | undefined): string {
  if (!type) return "any";
  if (ts.isAsExpression(type))
    return (
      (ts.isTypeReferenceNode(type.type) && type.type.typeArguments?.[0]?.getText()) ||
      (ts.isFunctionTypeNode(type.type) && type.type.type.getText()) ||
      "any"
    );
  if (ts.isArrayLiteralExpression(type)) return type.elements.map(runtimeType).join(" | ");
  return RUNTIME_TYPES[type.getText()] ?? "any";
}
