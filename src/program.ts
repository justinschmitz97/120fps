import path from "node:path";
import ts = require("typescript");
import { isMarkup } from "./component-files.js";
import { posix } from "./files.js";
import { parseTsconfig } from "./project.js";
import { keep } from "./stale.js";
import { syntaxError } from "./syntax.js";
import { type OtherFiles, type Project } from "./types.js";

/** Megabytes of declarations to parse that decide no prop, apart from a few names. */
const UNREAD = /[\\/](lib\.dom(\.\w+)?|(csstype|@babel[\\/]types[\\/]lib)[\\/]index)\.d\.ts$/;
const BROWSER = `interface File { name: string } interface Blob { size: number } interface URL { href: string }
interface Element { id: string } interface HTMLElement extends Element {} interface Event { type: string }
declare namespace JSX { interface Element { props: object } }
${[
  "Div",
  "Input",
  "TextArea",
  "Select",
  "Button",
  "Anchor",
  "Form",
  "Image",
  "Video",
  "Canvas",
  "Dialog",
  "Span",
  "UList",
  "LI",
]
  .map((name) => `interface HTML${name}Element extends HTMLElement {}`)
  .join(" ")} interface SVGElement extends Element {} interface SVGSVGElement extends SVGElement {}`;

/** The script of a file with markup, on the same lines. */
const scriptIn = (source: string) =>
  source.replace(/<\/?script\b[^>]*>|(?<=^|<\/script>)(?!<script\b)[^]+?(?=<script\b|$)/g, (other) =>
    other.replace(/[^\n]/g, " "),
  );
/** For `import Card, { type Props } from "./Card.vue"`, where TypeScript asks whether there is a `Card.vue.ts`. */
const asModule = (source: string) =>
  scriptIn(source) + (/^\s*export default\b/m.test(source) ? "" : "\nexport default {} as any;");
const markupOf = (name: string) => (/\.ts$/.test(name) && isMarkup(name.slice(0, -3)) ? name.slice(0, -3) : "");

/** Reads each file and package.json only once, and documentation only in JavaScript, where it may hold the types. */
export function createHost(options: ts.CompilerOptions, project: Project, overlay?: OtherFiles): ts.CompilerHost {
  const host = ts.createCompilerHost(options);
  const { getSourceFile, readFile, fileExists } = host;
  const read = (name: string) => overlay?.get(path.normalize(name)) ?? readFile(name);
  const isInMarkup = (name: string) => !!markupOf(name) && !fileExists(name) && fileExists(markupOf(name));
  host.readFile = (name) => (isInMarkup(name) ? asModule(read(markupOf(name)) ?? "") : read(name));
  host.fileExists = (name) => fileExists(name) || isInMarkup(name);
  const cache = ts.createModuleResolutionCache(project.root, host.getCanonicalFileName, options);
  host.getModuleResolutionCache = () => cache;
  host.jsDocParsingMode = ts.JSDocParsingMode.ParseForTypeInfo;
  host.getSourceFile = (name, language, ...rest) => {
    const parsed =
      declarations.get(name) ??
      (UNREAD.test(name) ? ts.createSourceFile(name, BROWSER, language) : getSourceFile(name, language, ...rest));
    if (parsed?.isDeclarationFile && name.includes("/node_modules/")) {
      keep(name);
      declarations.set(name, parsed);
    }
    return parsed;
  };
  return host;
}

/** TypeScript reads no markup: of such a file it checks the script. */
export function checkedProgram(file: string, options: ts.CompilerOptions, project: Project) {
  const isScript = /\.[mc]?[jt]sx?$/.test(file);
  const entry = posix(isScript ? file : `${file}.ts`);
  const host = createHost(options, project);
  const { readFile, fileExists } = host;
  host.readFile = (name) => (!isScript && name === entry ? scriptIn(readFile(file) ?? "") : readFile(name));
  host.fileExists = (name) => name === entry || fileExists(name);
  const program = ts.createProgram([entry], options, host);
  return { program, tree: program.getSourceFile(entry) };
}

/** Checks this code as a file of the project that needs not exist. */
export function codeProgram(file: string, code: string, project: Project) {
  const entry = posix(file);
  const options = compilerOptions(file, project);
  const host = createHost(options, project);
  const { readFile, fileExists } = host;
  host.readFile = (name) => (name === entry ? code : readFile(name));
  host.fileExists = (name) => name === entry || fileExists(name);
  const program = ts.createProgram([entry], options, host);
  return { program, tree: program.getSourceFile(entry) };
}

/** Reads only what can decide the props of `entry`, a file that needs not exist when its `code` is given. */
export function createProgram(entry: string, project: Project, overlay?: OtherFiles, code?: string): ts.Program {
  const options = compilerOptions(entry, project);
  const host = createHost(options, project, overlay);
  const { readFile, fileExists } = host;
  host.readFile = (name) => (code && name === entry ? code : readFile(name));
  host.fileExists = (name) => name === entry || fileExists(name);
  host.resolveModuleNameLiterals = (literals, importer, redirected, options, source) => {
    const from = overlay?.origin(path.normalize(importer)) ?? importer;
    const names = source.isDeclarationFile ? undefined : namesOutsideBodies(source);
    return literals.map((literal) => {
      if (names && !bringsOneOf(names, literal)) return { resolvedModule: undefined };
      return resolveModule(literal, from, options, host, source, redirected);
    });
  };
  return ts.createProgram([entry], options, host);
}

export function resolveModule(
  literal: ts.StringLiteralLike,
  from: string,
  options: ts.CompilerOptions,
  host: ts.CompilerHost,
  source: ts.SourceFile,
  redirected?: ts.ResolvedProjectReference,
) {
  const mode = ts.getModeForUsageLocation(source, literal, options);
  return ts.resolveModuleName(literal.text, from, options, host, host.getModuleResolutionCache?.(), redirected, mode);
}

/** The types of React and the browser stay the same from one component to the next. */
const declarations = new Map<string, ts.SourceFile>();

/** What is only used inside function bodies and JSX cannot change a props type. Leaving it out saves most of the reading. */
function namesOutsideBodies(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node, parent: ts.Node) => {
    const isBody = ts.isBlock(node) && ts.isFunctionLike(parent);
    const isJsx = ts.isJsxElement(node) || ts.isJsxFragment(node) || ts.isJsxSelfClosingElement(node);
    if (ts.isImportDeclaration(node) || isBody || isJsx) return;
    if (ts.isIdentifier(node)) names.add(node.text);
    ts.forEachChild(node, (child) => visit(child, node));
  };
  visit(source, source);
  return names;
}

function bringsOneOf(names: Set<string>, { pos, parent }: ts.StringLiteralLike): boolean {
  if (pos < 0 || !ts.isImportDeclaration(parent)) return true;
  const { name, namedBindings } = parent.importClause ?? {};
  const bound = namedBindings && (ts.isNamedImports(namedBindings) ? namedBindings.elements : [namedBindings]);
  return [name, ...(bound ?? []).map((binding) => binding.name)].some((name) => name && names.has(name.text));
}

export function compilerOptions(file: string, project: Project): ts.CompilerOptions {
  const parse = (name: string) => {
    const { config = {}, error } = ts.readConfigFile(name, ts.sys.readFile);
    if (error?.file) throw syntaxError(name, error);
    return parseTsconfig(name, config);
  };
  const config =
    ts.findConfigFile(path.dirname(file), ts.sys.fileExists) ??
    ts.findConfigFile(project.root, ts.sys.fileExists, "jsconfig.json");
  const own = config ? parse(config) : undefined;
  const referenced = own?.projectReferences?.map((target) => parse(ts.resolveProjectReferencePath(target))) ?? [];
  // Vite's tsconfig.json only names one for the app and one for its own config.
  const { options = {} } = [...referenced, own].find((one) => one?.options.paths) ?? own ?? {};
  return {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ESNext,
    esModuleInterop: true,
    ...options,
    // Loads React's types, which a global `React.ReactElement` needs; Next.js has "preserve".
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    allowJs: true,
    types: [],
    // Else it looks for a package of that name for every built-in library.
    libReplacement: false,
  };
}
