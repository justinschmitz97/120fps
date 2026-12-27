import path from "node:path";
import ts = require("typescript");
import { isMarkup } from "./component-files.js";
import { createProgram } from "./program.js";
import { findProject } from "./find-project.js";
import { nodesIn, parse } from "./syntax.js";
import type { Overview } from "./runtime/lists.js";
import type { Bundle } from "./types.js";

/** What libraries call the props that have them draw only the rows in view, or nothing while it is closed. */
const VIRTUAL = /^virtual(ized|Scroll\w*)?$/;
const LAZY = /^lazyMount$/;
/** And those that draw it although it is closed. */
const KEPT = /^(keepMounted|forceRender)$/;

/** What an element of a library around this list offers against it. Another one in the same file has no part in that. */
export function findOwnOption(bundle: Bundle, file: string, around: Overview["around"], isClosed: boolean): string {
  const source = parse(bundle, file);
  const imports = nodesIn(source, ts.isImportDeclaration).filter(({ importClause }) => importClause);
  const names = imports.flatMap(({ importClause: { name, namedBindings } = {} }) => {
    const bound = namedBindings && (ts.isNamedImports(namedBindings) ? namedBindings.elements : [namedBindings]);
    return [name, ...(bound ?? []).map((one) => one.name)].flatMap((one) => one?.text ?? []);
  });
  const written = tagsIn(bundle, file, source).filter(({ tag }) => names.includes(tag.split(".")[0] ?? ""));
  const isWanted = isClosed ? LAZY : VIRTUAL;
  const found = around.flatMap((component) => {
    const [tag, another] = new Set(written.filter((one) => isElementOf(component, one)).map((one) => one.tag));
    // What is set already does not help, and of two that look alike nobody knows which one it is.
    return tag && !another && !component.given.some((prop) => isWanted.test(prop)) ? [{ tag, on: component.on }] : [];
  });
  for (const { tag, on } of isClosed ? found : []) {
    const kept = on.find((prop) => KEPT.test(prop));
    if (kept) return ` <${tag}> draws them only because of its prop ${kept}: leave it out.`;
  }
  const tags = [...new Set(found.map(({ tag }) => tag))];
  if (!tags.length) return "";
  // The types of what stands in the markup, asked for where its imports lead to the same packages.
  const entry = path.join(path.dirname(file), "120fps-options.ts");
  const code = [
    ...imports.map((one) => one.getText()),
    ...tags.map((tag, index) => `export declare const tag${index}: typeof ${tag};`),
  ].join("\n");
  const isEntry = (name: string) => path.normalize(name) === entry;
  const overlay = { get: (name: string) => (isEntry(name) ? code : undefined), origin: (name: string) => name };
  const program = createProgram(entry, findProject(file), { ...overlay, editedLine: () => 1 });
  const checker = program.getTypeChecker();
  const root = program.getSourceFile(entry);
  const symbol = root && checker.getSymbolAtLocation(root);
  const types = symbol ? checker.getExportsOfModule(symbol).map((one) => checker.getTypeOfSymbol(one)) : [];
  const options = types.flatMap((type, index) => {
    const prop = propsOf(type, checker).find((name) => isWanted.test(name));
    return prop ? ` <${tags[index]}> can do that itself: see its prop ${prop}.` : [];
  });
  return options[0] ?? "";
}

interface Written {
  tag: string;
  /** Undefined when they are not all in the markup. */
  props?: string[];
}

function tagsIn(bundle: Bundle, file: string, source: ts.SourceFile): Written[] {
  if (!isMarkup(file))
    return nodesIn(source, ts.isJsxOpeningLikeElement).map(({ tagName, attributes: { properties } }) => {
      const props = properties.flatMap((one) => (ts.isJsxAttribute(one) ? one.name.getText() : []));
      return { tag: tagName.getText(), props: props.length === properties.length ? props : undefined };
    });
  const pascal = (tag: string) => tag.replace(/(?:^|-)(\w)/g, (_, letter: string) => letter.toUpperCase());
  return [...bundle.sourceOf(file).matchAll(/<([a-zA-Z][\w.-]*)/g)].map(([, tag = ""]) => ({ tag: pascal(tag) }));
}

/** Libraries name their components as they like, such as InternalSelect, so what React was given has to be the same, too. */
function isElementOf({ name, given }: Overview["around"][number], { tag, props }: Written): boolean {
  const [group = "", part = group] = tag.split(".");
  if (!props) return name === tag;
  const isAlike = name === group || name.toLowerCase().includes(part.toLowerCase());
  const passed = given.filter((prop) => prop !== "children");
  return (
    isAlike &&
    passed.length === props.filter((prop) => !/^(key|children)$/.test(prop)).length &&
    passed.every((prop) => props.includes(prop))
  );
}

/** A component of Vue is made with `new`, and has its props in `$props`. */
function propsOf(type: ts.Type, checker: ts.TypeChecker): string[] {
  const given = type.getCallSignatures().flatMap(({ parameters: [props] }) => props ?? []);
  const kept = type.getConstructSignatures().flatMap((one) => one.getReturnType().getProperty("$props") ?? []);
  return [...given, ...kept].flatMap((props) =>
    checker.getPropertiesOfType(checker.getTypeOfSymbol(props)).map(({ name }) => name),
  );
}
