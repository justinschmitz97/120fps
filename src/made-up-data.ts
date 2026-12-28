import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { targetOf } from "./component.js";
import { isMarkup } from "./component-files.js";
import { captured, contentOf, posix, RUNTIME, quotedPath } from "./files.js";
import type { Network } from "./network.js";
import { packageDirectory } from "./packages.js";
import { compilerOptions, createHost, UNREAD } from "./program.js";
import { setupName } from "./project.js";
import { comparedLiterals, PropCode } from "./prop-code.js";
import { UNSET } from "./runtime/values.js";
import { callee, nodesIn } from "./syntax.js";
import type { BundleInput, Project, Provider } from "./types.js";
import { librariesOf, OPEN, ValueWriter } from "./value-writer.js";

/** How many hooks deep a context may be read. */
const MAX_DEPTH = 3;

interface Context {
  /** As the module `from` exports it. */
  name: string;
  from: string;
  value: string;
  /** Flags that say whether it is open. */
  opens: string[];
}

/** Whether a setup file does more than put a theme or a router around the component. */
export const bringsData = (setup = "") =>
  /\bsetup\b|\bfetch\b|axios|\bmsw\b|mock|quer(y|ies)|store|state|session|user|data|\bvalue=|globalThis|window/i.test(
    contentOf(setup) ?? "",
  );

function programOf(file: string, project: Project): ts.Program {
  const options = compilerOptions(file, project);
  const [host, whole] = [createHost(options, project), ts.createCompilerHost(options)];
  const { getSourceFile } = host;
  // What a loader returns may come from `fetch`, unlike a type of props.
  host.getSourceFile = (name, ...rest) => (UNREAD.test(name) ? whole.getSourceFile : getSourceFile)(name, ...rest);
  return ts.createProgram([file], options, host);
}

/** It is asked for again with each set of providers. By the object of the project, which every measurement has of its own. */
const read = new WeakMap<Project, ReturnType<typeof readsOf>>();

/** The code of a component with all of the project that it uses, and the contexts that it reads. */
function readsOf(file: string, project: Project): { code: string; contexts: Context[] } {
  if (isMarkup(file)) return { code: readFileSync(file, "utf8"), contexts: [] };
  const program = programOf(file, project);
  const own = program.getSourceFiles().filter(({ fileName }) => !fileName.includes("/node_modules/"));
  return { code: own.map(({ text }) => text).join("\n"), contexts: contextsOf(program, file) };
}

/** For a component that shows nothing without its app: answers to its requests, values in its store and contexts. None if it asks for nothing. With `isNothing` it showed nothing or threw. */
export function madeUpData(
  { file, project }: BundleInput,
  { requests, stub }: Network,
  isNothing: boolean,
): Provider[] {
  const text = readFileSync(file, "utf8");
  const isAsking = [...requests].some((request) => request.startsWith("GET "));
  // What it does not ask for itself or through a module, it does not ask for.
  const hasNuxt =
    isNothing && "nuxt" in project.dependencies && /\bawait\b|\$fetch|\buse(Fetch|AsyncData)\b/.test(text);
  if (!isAsking && !hasNuxt && !/^\s*import\s/m.test(text)) return [];
  const { code, contexts } = read.get(project) ?? readsOf(file, project);
  read.set(project, { code, contexts });
  const library = `@tanstack/${project.framework.id}-query`;
  const hasQueries = /\buse\w*Quer(y|ies)\b/.test(code) && packageDirectory(library, path.dirname(file));
  const hasStore = /["']react-redux["']/.test(code) && packageDirectory("react-redux", path.dirname(file));
  if (!isAsking && !hasNuxt && !hasQueries && !hasStore && !contexts.length) return [];
  const setup = setupName(project);
  const answering = (what: string, remedy: string) =>
    `__data.answering(__compared, ${JSON.stringify(`${what} is made up${remedy} ${setup}`)})`;
  const imports = [
    `import * as __data from ${quotedPath(path.join(RUNTIME, "made-up-data.js"))};`,
    hasQueries ? `import { QueryClient as __Queries } from "${library}";` : "",
    // `user.role === "ADMIN"` says what a role looks like.
    `const __compared = ${comparedLiterals(code)}; const __answer = ${answering("What requests ask for", `, since no server answers here. For real data, stub ${hasNuxt ? "$fetch" : stub} in`)}; __data.answerRequests(__answer);`,
    hasQueries ? "__data.answerQueries(__Queries, __answer);" : "",
    hasNuxt ? "__data.answerNuxt(__answer);" : "",
  ];
  const redux = silent(
    `import { ReactReduxContext as __Redux } from "react-redux";`,
    `__data.fillStore(React, __Redux, ${answering("What the Redux store does not have yet", ". For real data, dispatch it in the setup() of")})`,
  );
  return [
    silent(imports.join("\n"), "(node) => node"),
    // Its code is written with React.
    ...(hasStore && /\bReact\b/.test(project.framework.imports) ? [redux] : []),
    ...contexts.map(({ name, from, value, opens }, index) => ({
      ...silent(
        `import { ${path.isAbsolute(from) ? exposed(name) : name} as __context${index} } from ${JSON.stringify(from)};`,
        `__data.fillContext(React, __context${index}, "${name}", ((any) => (${value}))(anyData), ${JSON.stringify(captured(value, /"(\w+)":/g))}, ${JSON.stringify(isNothing ? opens : [])})`,
      ),
      exposes: { file: from, name },
    })),
  ];
}

/** One field after the other like props, so that the lists are as long and no field is left out. */
export function valueOf(type: ts.Type, name: string, checker: ts.TypeChecker, file: string): string | undefined {
  const writer = new ValueWriter(checker, path.dirname(file), new PropCode(type), undefined, true);
  const isUsable = (value: string | undefined) => value !== undefined && !librariesOf(value).length;
  const isObject = type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection) && !type.getCallSignatures().length;
  const hasFields = isObject && !checker.isArrayType(type) && !/^(Date|Map|Set|URL)$/.test(type.symbol?.name);
  const fields = (hasFields ? type.getProperties().filter((field) => !UNSET.test(field.name)) : [])
    .map((field) => [field.name, checker.getNonNullableType(checker.getTypeOfSymbol(field))] as const)
    .map(([name, field]) => [name, writer.value(field, name)] as const)
    .filter(([, value]) => isUsable(value));
  if (fields.length) return `{ ${fields.map(([name, value]) => `${JSON.stringify(name)}: ${value}`).join(", ")} }`;
  const value = writer.value(type, name);
  return isUsable(value) ? value : undefined;
}

/** One that goes around without a word. */
export function silent(imports: string, wrap: string): Provider {
  return { from: "", imports, wrap };
}

/** What the loader of a React Router route returns, by its types, else what the component says that it gets of another route. */
export function loaderData(file: string, project: Project): string | undefined {
  const text = readFileSync(file, "utf8");
  const isRoute = /\bexport\b[^;=]*\b(clientLoader|loader)\b/.test(text);
  if (!isRoute && !/\buseLoaderData\b/.test(text)) return;
  const program = programOf(file, project);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(posix(file)) as ts.SourceFile;
  if (!isRoute) {
    const read = nodesIn(source, ts.isCallExpression).find((call) => callee(call) === "useLoaderData");
    const said = read && ts.isAsExpression(read.parent) ? read.parent : read;
    const type = said && checker.getTypeAtLocation(said);
    return type && !(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
      ? valueOf(type, "loader", checker, file)
      : undefined;
  }
  const module = checker.getSymbolAtLocation(source);
  const exports = module ? checker.getExportsOfModule(module) : [];
  const loader = ["clientLoader", "loader"].flatMap((name) => exports.find((one) => one.name === name) ?? [])[0];
  const [signature] = loader ? checker.getTypeOfSymbol(loader).getCallSignatures() : [];
  const sent = signature && sentBy(signature, checker);
  // `data({ posts }, { status: 201 })`
  const inner = sent?.getProperty("init") && sent.getProperty("data");
  return sent && valueOf(inner ? checker.getTypeOfSymbol(inner) : sent, "loader", checker, file);
}

function sentBy(loader: ts.Signature, checker: ts.TypeChecker): ts.Type | undefined {
  const returned = checker.getAwaitedType(loader.getReturnType());
  // One of them may be a redirect.
  return (returned?.isUnion() ? returned.types : [returned]).find((one) => one?.symbol?.name !== "Response");
}

/** What `Route.useLoaderData()` and the like return in the file of a TanStack route, whose loader does not run here. */
export function routeData({ file, project }: BundleInput): Provider[] {
  const text = readFileSync(file, "utf8");
  const hooks = new Set(captured(text, /\bRoute\.(use(?:LoaderData|LoaderDeps|RouteContext|Params|Search))\(/g));
  if (!hooks.size || !/\bRoute\s*=\s*create\w*Route/.test(text)) return [];
  const program = programOf(file, project);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(posix(file)) as ts.SourceFile;
  const calls = nodesIn(source, ts.isCallExpression);
  const loader = nodesIn(source, ts.isObjectLiteralElement).find(({ name }) => name?.getText() === "loader");
  const [signature] = loader ? checker.getTypeAtLocation(loader).getCallSignatures() : [];
  const given = [...hooks].map((hook) => {
    const call = calls.find(({ expression }) => expression.getText() === `Route.${hook}`) as ts.CallExpression;
    const isLoaded = hook === "useLoaderData" && signature;
    const type = isLoaded ? sentBy(signature, checker) : checker.getTypeAtLocation(call);
    const name = hook.replace(/^use/, "").replace(/^./, (letter) => letter.toLowerCase());
    return `${hook}: give(${(type && valueOf(type, name, checker, file)) ?? `any("${name}")`})`;
  });
  const note = `What ${[...hooks].map((hook) => `Route.${hook}()`).join(", ")} returns is made up, since the route is not open here.`;
  return [
    silent(
      `import { Route as __Route } from ${JSON.stringify(posix(file))};`,
      `(node) => { const any = anyData; const give = (value) => (options) => (options?.select ? options.select(value) : value); Object.assign(__Route, { ${given.join(", ")} }); __fps.notes.push(${JSON.stringify(note)}); return node; }`,
    ),
  ];
}

const exposed = (name: string) => `__${name}120fps`;
/** Most modules export a hook and keep the context itself to themselves; an old version may not have it yet. */
export const exposing = (file: string, code: string, data: Provider[] = []): string =>
  data
    .flatMap(({ exposes: { name } = { name: "" }, exposes }) => {
      if (exposes?.file !== file) return [];
      return new RegExp(`\\b${name}\\b`).test(code)
        ? `export { ${name} as ${exposed(name)} };`
        : `export const ${exposed(name)} = undefined;`;
    })
    .join("\n");

/** The contexts that the file reads itself or through its hooks. */
function contextsOf(program: ts.Program, file: string): Context[] {
  const checker = program.getTypeChecker();
  const found = new Map<ts.Symbol, Context>();
  const add = (symbol: ts.Symbol, from = "") => {
    const context = targetOf(symbol, checker);
    const type = checker.getTypeOfSymbol(context);
    if (found.has(context) || !type.getProperty("Provider") || !type.getProperty("Consumer")) return;
    const given = checker.getTypeArguments(type as ts.TypeReference)[0] ?? checker.getAnyType();
    const held = checker.getNonNullableType(given);
    // `createContext(null)` in plain JavaScript says nothing about what it will hold.
    const known = held.flags & ts.TypeFlags.Never ? checker.getAnyType() : held;
    const name = symbol.name.replace(/Context$/, "").replace(/^./, (letter) => letter.toLowerCase());
    const value = valueOf(known, name, checker, file);
    const isFlag = (field: ts.Symbol) => !!(checker.getTypeOfSymbol(field).flags & ts.TypeFlags.BooleanLike);
    const opens = known.getProperties().filter((field) => OPEN.test(field.name) && isFlag(field));
    if (value) found.set(context, { name: symbol.name, from, value, opens: opens.map((field) => field.name) });
  };
  const seen = new Set<ts.Node>();
  const visit = (node: ts.Node, depth: number): void => {
    ts.forEachChild(node, (child) => visit(child, depth));
    if (!ts.isCallExpression(node)) return;
    const { expression } = node;
    const called = expression.getText().replace(/^React\./, "");
    const [argument] = node.arguments;
    if (/^use(Context)?$/.test(called) && argument && ts.isIdentifier(argument)) {
      const symbol = checker.getSymbolAtLocation(argument);
      const context = symbol && targetOf(symbol, checker);
      return context && add(context, context.declarations?.[0]?.getSourceFile().fileName);
    }
    if (!/^use[A-Z]\w*$/.test(called)) return;
    const symbol = checker.getSymbolAtLocation(expression);
    const declaration = symbol && targetOf(symbol, checker).declarations?.[0];
    if (!declaration || seen.has(declaration)) return;
    seen.add(declaration);
    const from = declaration.getSourceFile();
    if (!from.fileName.includes("/node_modules/")) return depth < MAX_DEPTH ? visit(declaration, depth + 1) : undefined;
    // A package only shows types: `useRecordContext` goes with the `RecordContext` it exports.
    const specifier = symbol && importedFrom(symbol);
    const module = specifier && checker.getSymbolAtLocation(specifier);
    const context = module && checker.getExportsOfModule(module).find(({ name }) => name === called.slice(3));
    if (context && /Context$/.test(called)) add(context, specifier.text);
  };
  const tree = program.getSourceFile(posix(file));
  if (tree) visit(tree, 0);
  return [...found.values()];
}

function importedFrom({ declarations = [] }: ts.Symbol): ts.StringLiteral | undefined {
  const declared = declarations[0] && ts.findAncestor(declarations[0], ts.isImportDeclaration);
  return declared && (declared.moduleSpecifier as ts.StringLiteral);
}
