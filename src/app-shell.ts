import { readFileSync } from "node:fs";
import ts = require("typescript");
import { findEntry, findPreview, localImports } from "./entry.js";
import type { Project } from "./types.js";

/** The app's theme providers, and whether they need nothing that only the running app knows. */
export type Themes = Map<ts.JsxOpeningElement, boolean>;

/** The app's entry, or a file that it imports. */
export interface AppFile {
  file: string;
  /** Undefined for a file with script and markup. */
  tree?: ts.SourceFile;
  checker: ts.TypeChecker;
  /** The providers that files further out already bring. */
  present: Set<string>;
  themes: Themes;
}

export const SYNTAX_ONLY: ts.CompilerOptions = { allowJs: true, noResolve: true, noLib: true, types: [] };

/** Reads the providers around the app's root: for its entry file and what that imports, a module that wraps any component. */
export function findAppShell(project: Project, measured: string): { shell?: Map<string, string>; themes: Themes } {
  const entry = findEntry(project);
  // The index of a library renders nothing itself; its components' providers are not an app's.
  const isLibrary = entry && !project.framework.h && !/<[A-Za-z]/.test(readFileSync(entry, "utf8"));
  const start = isLibrary ? findPreview(project) : entry;
  const inside = entry && !isLibrary ? localImports(entry, project) : [];
  const files = [...new Set([start ?? "", ...inside, ...(project.framework.layoutsOf?.(measured, project) ?? [])])];
  const program = ts.createProgram(files, SYNTAX_ONLY);
  const checker = program.getTypeChecker();
  const sources = new Map<string, string>();
  const present = new Set<string>();
  const themes: Themes = new Map();
  for (const file of files) {
    const tree = program.getSourceFile(file);
    // The layout wraps the page in <Providers>, and this file is where that comes from.
    if (tree && checker.getSymbolsInScope(tree, ts.SymbolFlags.Value).some(({ name }) => present.has(name))) continue;
    const source = project.framework.shell?.({ file, tree, checker, present, themes }, project);
    if (source) sources.set(file, source);
  }
  return { ...(sources.size && { shell: sources }), themes };
}

export const bodyAround = (node: ts.Node): ts.Statement[] => [
  ...(ts.findAncestor(node, ts.isFunctionLike)?.getChildren().find(ts.isBlock)?.statements ?? []),
];

const BROWSER_GLOBALS = /^(undefined|window|document|localStorage|sessionStorage|navigator|location|matchMedia)$/;

/** The name of a declaration, a field or an element of HTML refers to nothing. */
function isOnlyName(node: ts.Identifier): boolean {
  const { parent, text } = node;
  if (ts.isShorthandPropertyAssignment(parent)) return false;
  if ((parent as ts.NamedDeclaration).name === node) return true;
  if (ts.isBindingElement(parent)) return parent.propertyName === node;
  return (ts.isJsxOpeningLikeElement(parent) || ts.isJsxClosingElement(parent)) && /^[a-z]/.test(text);
}

/** The statements that declare what `nodes` use, and what these use in turn; undefined when something comes from elsewhere. */
export function declarationsFor(
  nodes: readonly ts.Node[],
  scope: ts.Statement[],
  checker: ts.TypeChecker,
): ts.Statement[] | undefined {
  const included = new Set<ts.Statement>();
  const follow = (root: ts.Node): boolean => {
    const isAvailable = (node: ts.Node): boolean => {
      if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return true;
      if (!ts.isIdentifier(node)) return !ts.forEachChild(node, (child) => !isAvailable(child));
      if (isOnlyName(node)) return true;
      const { parent, text } = node;
      const symbol = ts.isShorthandPropertyAssignment(parent)
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : checker.getSymbolAtLocation(node);
      const [declaration] = symbol?.declarations ?? [];
      if (!declaration) return text in globalThis || BROWSER_GLOBALS.test(text);
      if (ts.findAncestor(declaration, (outer) => outer === root)) return true;
      const statement = scope.find(
        (one) => one === ts.findAncestor(declaration, (outer) => ts.isStatement(outer) || ts.isParameter(outer)),
      );
      if (!statement || included.has(statement)) return !!statement;
      if (!ts.isSourceFile(statement.parent) && /\bawait\b/.test(statement.getText())) return false;
      included.add(statement);
      return ts.isImportDeclaration(statement) || follow(statement);
    };
    return isAvailable(root);
  };
  return nodes.every(follow) ? scope.filter((statement) => included.has(statement)) : undefined;
}
