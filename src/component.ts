import path from "node:path";
import ts = require("typescript");
import { adviseAlternative } from "./entry.js";
import { NothingToMeasure, UserError, type Project } from "./types.js";

const isComponentName = (name: string) => /^[A-Z]/.test(name) && !/^[A-Z0-9]+_/.test(name);
export const simplified = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** `export const Route = createFileRoute("/")({ component: Home })` of TanStack Router → the object. */
function routeOptions({ valueDeclaration }: ts.Symbol): ts.ObjectLiteralExpression | undefined {
  const call = valueDeclaration && ts.isVariableDeclaration(valueDeclaration) && valueDeclaration.initializer;
  if (!call || !ts.isCallExpression(call) || !/^create\w*Route/.test(call.expression.getText())) return;
  return call.arguments.find(ts.isObjectLiteralExpression);
}

/** A function that returns another one or a plain object is a helper, however it is called. */
function returnsData(type: ts.Type): boolean {
  const result = type.getCallSignatures()[0]?.getReturnType();
  if (!result || result.isUnion()) return false;
  return result.getCallSignatures().length > 0 || (result.symbol?.name === "__object" && !result.getProperty("props"));
}

export const targetOf = (symbol: ts.Symbol, checker: ts.TypeChecker) =>
  symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

/** `memo(forwardRef(Card))` → the function of `Card`, whose code says what it does with its props. */
function wrappedFunction(symbol: ts.Symbol | undefined, checker: ts.TypeChecker, isWrapped = false) {
  let node: ts.Node | undefined = symbol && targetOf(symbol, checker).declarations?.[0];
  if (node && ts.isExportAssignment(node)) node = node.expression;
  else if (node && ts.isVariableDeclaration(node)) node = node.initializer;
  while (node && ts.isCallExpression(node) && /^(React\.)?(memo|forwardRef)$/.test(node.expression.getText())) {
    node = node.arguments[0];
    isWrapped = true;
  }
  if (node && ts.isIdentifier(node)) return wrappedFunction(checker.getSymbolAtLocation(node), checker, isWrapped);
  return isWrapped && node && ts.isFunctionLike(node) ? node : undefined;
}

/** What `hookForDev(Card)` gets, for a helper that only says that it returns a `Function`. */
function handedOver(symbol: ts.Symbol, checker: ts.TypeChecker): ts.Type | undefined {
  const [declaration] = symbol.declarations ?? [];
  const call = declaration && ts.isExportAssignment(declaration) && declaration.expression;
  const [component] = call && ts.isCallExpression(call) ? call.arguments : [];
  return component && checker.getTypeAtLocation(component);
}

function componentType(symbol: ts.Symbol, source: ts.SourceFile, checker: ts.TypeChecker): ts.Type | undefined {
  const target = targetOf(symbol, checker);
  if (!(target.flags & ts.SymbolFlags.Value)) return;
  const route = routeOptions(target);
  if (route) {
    const names = route.properties.flatMap(({ name }) => name ?? []);
    // The root of TanStack Start may have nothing but the shell around its pages.
    const component = ["component", "shellComponent"].flatMap(
      (key) => names.find((name) => name.getText() === key) ?? [],
    );
    return component[0] && checker.getTypeAtLocation(component[0]);
  }
  // Asked for even when the name says no: a union lists its members in the order TypeScript first sees them.
  const own = checker.getTypeOfSymbol(target);
  const type = (own.symbol?.name === "Function" && handedOver(target, checker)) || own;
  if (symbol.name !== "default" && !isComponentName(symbol.name)) return;
  const isCallable = type.getCallSignatures().length + type.getConstructSignatures().length > 0 && !returnsData(type);
  return isCallable || type.getProperty("$$typeof") || type.flags & ts.TypeFlags.Any ? type : undefined;
}

function whyNoComponent(base: string, exports: ts.Symbol[], checker: ts.TypeChecker): string {
  const compound = exports.find((symbol) => isComponentName(symbol.name) && !routeOptions(symbol));
  const members = compound ? checker.getPropertiesOfType(checker.getTypeOfSymbol(compound)) : [];
  const parts = members.flatMap(({ name }) => (isComponentName(name) ? `${compound?.name}.${name}` : []));
  return parts.length
    ? `${compound?.name} is a set of parts: ${parts.slice(0, 4).join(", ")}. Measure a component that puts them together, or do so in a story.`
    : `${base} exports no component. Measure a component that uses it.`;
}

export function pickComponent(
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  project: Project,
  requested?: string,
  hasScenes = false,
) {
  const base = path.basename(source.fileName);
  const module = checker.getSymbolAtLocation(source);
  const exports = module ? checker.getExportsOfModule(module) : [];
  const components = new Map<string, ts.Type>();
  for (const symbol of exports) {
    const type = componentType(symbol, source, checker);
    if (type) components.set(symbol.name, type);
  }
  const names = [...components.keys()];
  const stem = simplified(base.replace(/\..*$/, ""));
  const name =
    requested ??
    names.find((name) => name === "default") ??
    names.find((name) => simplified(name) === stem) ??
    names.find((name) => !name.endsWith("Provider")) ??
    names[0];
  const type = name && components.get(name);
  if (!type && requested)
    throw new UserError(`${base} has no component "${requested}". It exports: ${names.join(", ") || "none"}`);
  if (!type && hasScenes) return;
  if (!type) throw new NothingToMeasure(whyNoComponent(base, exports, checker));
  const declaration = type.getCallSignatures()[0]?.declaration;
  if (declaration && ts.getCombinedModifierFlags(declaration as ts.Declaration) & ts.ModifierFlags.Async)
    throw new NothingToMeasure(
      `${requested ?? base} is an async server component, which cannot run in a browser. ${adviseAlternative(source.fileName, project)}`,
    );
  const chosen = exports.find((symbol) => symbol.name === name);
  const parts = requested ? [] : names.filter((other) => other !== name && other.startsWith(name));
  return { name, type, code: wrappedFunction(chosen, checker), parts };
}
