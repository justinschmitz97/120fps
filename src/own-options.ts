import path from "node:path";
import ts = require("typescript");
import { createProgram } from "./program.js";
import { findProject } from "./project.js";
import { nodesIn, parse } from "./syntax.js";
import type { Bundle } from "./types.js";

/** What libraries call the props that have them draw only the rows in view, or nothing while it is closed. */
const OWN_OPTIONS = { long: /^(is)?virtual(i[sz]ed?|Scroll\w*)?$/i, closed: /^(lazyMount|unmountOnExit|keepMounted)$/ };

/** The first element in this file whose own types have a prop against such a list. */
export function findOwnOption(bundle: Bundle, file: string, problem: keyof typeof OWN_OPTIONS): string {
  const source = parse(bundle, file);
  const imports = nodesIn(source, ts.isImportDeclaration).filter(({ importClause }) => importClause);
  const names = imports.flatMap(({ importClause: { name, namedBindings } = {} }) => {
    const bound = namedBindings && (ts.isNamedImports(namedBindings) ? namedBindings.elements : [namedBindings]);
    return [name, ...(bound ?? []).map((one) => one.name)].flatMap((one) => one?.text ?? []);
  });
  const tags = [...new Set(tagsIn(bundle, file, source))].filter((tag) => names.includes(tag.split(".")[0] ?? ""));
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
  const found = types.flatMap((type, index) => {
    const prop = propsOf(type, checker).find((name) => OWN_OPTIONS[problem].test(name));
    return prop ? ` <${tags[index]}> can do that itself: see its prop ${prop}.` : [];
  });
  return found[0] ?? "";
}

function tagsIn(bundle: Bundle, file: string, source: ts.SourceFile): string[] {
  if (!file.endsWith(".vue")) return nodesIn(source, ts.isJsxOpeningLikeElement).map((one) => one.tagName.getText());
  const pascal = (tag: string) => tag.replace(/(?:^|-)(\w)/g, (_, letter: string) => letter.toUpperCase());
  return [...bundle.sourceOf(file).matchAll(/<([a-zA-Z][\w.-]*)/g)].map(([, tag = ""]) => pascal(tag));
}

/** A component of Vue is made with `new`, and has its props in `$props`. */
function propsOf(type: ts.Type, checker: ts.TypeChecker): string[] {
  const given = type.getCallSignatures().flatMap(({ parameters: [props] }) => props ?? []);
  const kept = type.getConstructSignatures().flatMap((one) => one.getReturnType().getProperty("$props") ?? []);
  return [...given, ...kept].flatMap((props) =>
    checker.getPropertiesOfType(checker.getTypeOfSymbol(props)).map(({ name }) => name),
  );
}
