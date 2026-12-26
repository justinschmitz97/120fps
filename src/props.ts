import path from "node:path";
import ts = require("typescript");
import { measureInstead } from "./entry.js";
import { captured, posix } from "./files.js";
import { packageDirectory, packageEntry } from "./packages.js";
import { camelCase, IMAGE, isDate, PIXEL, QUERY } from "./runtime/values.js";
import { NothingToMeasure, UserError, type Overlay, type Project } from "./types.js";
import { virtualScript, VUE_PROPS } from "./vue-sfc.js";

export interface Synthesized {
  exportName: string;
  /** JS source of a scene list, most complete props first, then one scene per variant. Uses `h`, `any(name, index)`, `lib(from)` and `use(hook)`. */
  source: string;
  /** JS source of the first scene's props. */
  props: [name: string, value: string][];
  fallbacks: number;
  /** `CardHeader`, `CardTitle`, … next to `Card`. */
  parts?: string[];
}

/** The packages and files whose exports a scene list takes with `lib(from)`. */
export const librariesOf = (source: string): string[] => [...new Set(captured(source, /\blib\("([^"]+)"\)/g))];

const TABLE_PARTS: Record<string, (index: string) => string> = {
  Table: () => "",
  ReactTable: () => "",
  Column: (index) => `.getAllLeafColumns().at(${index})`,
  Header: (index) => `.getHeaderGroups()[0].headers.at(${index})`,
  Row: (index) => `.getRowModel().rows.at(${index})`,
  Cell: (index) => `.getRowModel().rows.at(${index}).getAllCells()[0]`,
};

const COMPONENT_TYPE = /^((Function|Functional|Define)?Component|Component(Type|Class)|FC|ElementType)$/;
const MAX_DEPTH = 5;
const MAX_VARIANTS = 12;
const MAX_MEMBERS = 6;
export const ICON = `(p) => h("svg", { width: 16, height: 16, viewBox: "0 0 16 16", className: p.className }, h("circle", { cx: 8, cy: 8, r: 6 }))`;
export const TEXT_ELEMENT = `h("span", null, "Text")`;
/** Props that change what a component is, or that only repeat another prop. */
const SKIPPED =
  /^(ref|key|as|asChild|render|component|className|classNames|style|sx|css|slots?|slotProps|default[A-Z].*|data-.*|aria-.*|dangerouslySetInnerHTML|errors?|errorMessage|(?!on[A-Z]|show|with)\w+(Error|_error)(Message)?)$/;
const OPEN = /^((is|default)?(open(ed)?|visible|shown?|expanded)|(open|show)(Modal|Popover)|is(Modal|Dialog)Open)$/i;

/** Megabytes of declarations to parse that decide no prop, apart from a few names. */
const UNREAD = /[\\/](lib\.dom(\.\w+)?|(csstype|@babel[\\/]types[\\/]lib)[\\/]index)\.d\.ts$/;
const BROWSER = `interface File { name: string } interface Blob { size: number } interface URL { href: string }
interface Element { id: string } interface HTMLElement extends Element {} interface Event { type: string }
declare namespace JSX { interface Element { props: object } }`;

/** With `overlay`, from the files as they were in an old version; with scenes of its own the file may export anything. */
export function synthesizeProps(
  file: string,
  requested: string | undefined,
  project: Project,
  { hasScenes, overlay, known }: { hasScenes?: boolean; overlay?: Overlay; known?: string[] } = {},
): Synthesized {
  const isVue = file.endsWith(".vue");
  const entry = posix(isVue ? `${file}.ts` : file);
  const program = createProgram(entry, project, overlay, isVue ? file : undefined);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entry);
  if (!source) throw new UserError(`${path.basename(file)} is no component. Name a .tsx, .jsx or .vue file.`);
  // In JS, TypeScript also complains about Flow types, and Vue's compiler knows its files better.
  const [broken] = /\.[mc]?jsx?$/.test(file) || isVue ? [] : program.getSyntacticDiagnostics(source);
  if (broken) throw syntaxError(file, broken);

  const picked = pickComponent(source, checker, isVue ? VUE_PROPS : requested, hasScenes);
  if (!picked) return { exportName: path.basename(file).replace(/\..*$/, ""), source: "[]", props: [], fallbacks: 0 };
  const { name, type, code, parts } = picked;
  const made = new ValueWriter(checker, type, path.dirname(file), code, known).scenes();
  return { exportName: isVue ? "default" : name, parts, ...made };
}

function syntaxError(file: string, { messageText, start, file: source }: ts.Diagnostic): UserError {
  return new UserError(`Syntax error: ${ts.flattenDiagnosticMessageText(messageText, " ")}`, {
    kind: "build",
    at: { file, line: source!.getLineAndCharacterOfPosition(start!).line + 1 },
  });
}

/** Reads only what can decide the props of `entry`, which stands for the script of `vueFile` if there is one. */
function createProgram(entry: string, project: Project, overlay?: Overlay, vueFile?: string): ts.Program {
  const options = compilerOptions(vueFile ?? entry, project);
  const host = ts.createCompilerHost(options);
  const { readFile, fileExists, getSourceFile } = host;
  const cache = ts.createModuleResolutionCache(project.root, host.getCanonicalFileName, options);
  const read = (name: string) => overlay?.get(path.normalize(name)) ?? readFile(name);
  // Made up front, since TypeScript keeps quiet about a file it cannot read.
  const script = vueFile && virtualScript(read(vueFile)!, project.root);
  host.readFile = (name) => (script && name === entry ? script : read(name));
  host.fileExists = (name) => name === entry || fileExists(name);
  host.jsDocParsingMode = ts.JSDocParsingMode.ParseNone;
  host.getSourceFile = (name, language, ...rest) => {
    const parsed =
      declarations.get(name) ??
      (UNREAD.test(name) ? ts.createSourceFile(name, BROWSER, language) : getSourceFile(name, language, ...rest));
    if (parsed?.isDeclarationFile) declarations.set(name, parsed);
    return parsed;
  };
  host.resolveModuleNameLiterals = (literals, importer, redirected, options, source) => {
    const from = overlay?.origin(path.normalize(importer)) ?? importer;
    const names = source.isDeclarationFile ? undefined : namesOutsideBodies(source);
    return literals.map((literal) => {
      if (names && !bringsOneOf(names, literal)) return { resolvedModule: undefined };
      const mode = ts.getModeForUsageLocation(source, literal, options);
      return ts.resolveModuleName(literal.text, from, options, host, cache, redirected, mode);
    });
  };
  return ts.createProgram([entry], options, host);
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
    // Listing a whole project takes half a second.
    return ts.parseJsonConfigFileContent(config, { ...ts.sys, readDirectory: () => [] }, path.dirname(name));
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

const isComponentName = (name: string) => /^[A-Z]/.test(name) && !/^[A-Z0-9]+_/.test(name);
const simplified = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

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

function componentType(symbol: ts.Symbol, source: ts.SourceFile, checker: ts.TypeChecker): ts.Type | undefined {
  const target = targetOf(symbol, checker);
  if (!(target.flags & ts.SymbolFlags.Value)) return;
  const route = routeOptions(target);
  if (route) {
    if (/\bRoute\.use(?!Navigate)[A-Z]/.test(source.text))
      throw new NothingToMeasure(
        `${path.basename(source.fileName)} reads what its route loads, and no server answers here. Measure the components it renders.`,
      );
    const component = route.properties.find(({ name }) => name?.getText() === "component");
    return component && checker.getTypeAtLocation(component.name!);
  }
  // Asked for even when the name says no: a union lists its members in the order TypeScript first sees them.
  const type = checker.getTypeOfSymbol(target);
  if (symbol.name !== "default" && !isComponentName(symbol.name)) return;
  const isCallable = type.getCallSignatures().length + type.getConstructSignatures().length > 0 && !returnsData(type);
  return isCallable || type.getProperty("$$typeof") || type.flags & ts.TypeFlags.Any ? type : undefined;
}

function pickComponent(source: ts.SourceFile, checker: ts.TypeChecker, requested?: string, hasScenes = false) {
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
  if (!type) {
    const compound = exports.find((symbol) => isComponentName(symbol.name) && !routeOptions(symbol));
    const members = compound ? checker.getPropertiesOfType(checker.getTypeOfSymbol(compound)) : [];
    const parts = members.filter(({ name }) => isComponentName(name)).map(({ name }) => `${compound!.name}.${name}`);
    throw new NothingToMeasure(
      parts.length
        ? `${compound!.name} is a set of parts: ${parts.slice(0, 4).join(", ")}. Measure a component that puts them together, or do so in a story.`
        : `${base} exports no component. Measure a component that uses it.`,
    );
  }
  const declaration = type.getCallSignatures()[0]?.declaration;
  if (declaration && ts.getCombinedModifierFlags(declaration as ts.Declaration) & ts.ModifierFlags.Async)
    throw new NothingToMeasure(
      `${requested ?? base} is an async server component, which cannot run in a browser. ${measureInstead(source.fileName)}`,
    );
  const chosen = exports.find((symbol) => symbol.name === name);
  const parts = requested ? [] : names.filter((other) => other !== name && other.startsWith(name));
  return { name, type, code: wrappedFunction(chosen, checker), parts };
}

const TEXT_LIKE = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.Index;
const NOTHING =
  ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Never | ts.TypeFlags.ESSymbolLike;
/** Values and names of a union member that show nothing, or only that something is still missing. */
const BLANK = /^(|none|empty|loading|pending|idle|error|hidden|disabled|closed)$/i;
const isBlank = (member: ts.Type) =>
  member.isLiteral() &&
  ((member.value === 0 && !(member.flags & ts.TypeFlags.EnumLiteral)) ||
    [member.value, member.symbol?.name].some((one) => BLANK.test(`${one}`)));
type Given = [name: string, value: string];
type Next = (type: ts.Type, name?: string) => string | undefined;

const listsIn = (source: string) => source.split("Array.from(").length;
const scene = (name: string, props: Given[]) =>
  `{ name: ${JSON.stringify(name)}, props: { ${props.map(([key, value]) => `${JSON.stringify(key)}: ${value}`).join(", ")} } }`;
const isOptional = (property: ts.Symbol) => !!(property.flags & ts.SymbolFlags.Optional);

class ValueWriter {
  private readonly props?: ts.Type;
  /** The component's code, and what it calls its props. */
  private readonly body: string;
  private readonly receiver: string;
  private readonly compared: string;
  /** Each prop that the component destructures, with its default and the name it gets. */
  private readonly bound: Map<string, ts.BindingElement>;
  /** Inside a list the generated code can count with `i`. */
  private isInList = false;

  constructor(
    private readonly checker: ts.TypeChecker,
    component: ts.Type,
    private readonly directory: string,
    code?: ts.SignatureDeclaration,
    /** What the old version got: it cannot show what a new optional prop costs. */
    private readonly known?: string[],
  ) {
    const [parameter] = component.getCallSignatures()[0]?.getParameters() ?? [];
    const instance = component.getConstructSignatures()[0]?.getReturnType();
    const props = parameter ?? instance?.getProperty("$props") ?? instance?.getProperty("props");
    this.props = props && checker.getTypeOfSymbol(props);
    const declared = code?.parameters[0] ?? parameter?.valueDeclaration;
    const name = declared && ts.isParameter(declared) ? declared.name : undefined;
    this.body = (name ? declared!.parent : component.symbol?.valueDeclaration)?.getText() ?? "";
    this.receiver = name?.getText() ?? "props";
    this.compared = comparedLiterals(this.body);
    const binding = name && ts.isObjectBindingPattern(name) ? name.elements : [];
    this.bound = new Map(binding.map((element) => [(element.propertyName ?? element.name).getText(), element]));
  }

  scenes(): Omit<Synthesized, "exportName"> {
    // Every member of a union is a complete set of props; the one with the most lists shows the most.
    const members = this.props?.isUnion() ? this.props.types : this.props ? [this.props] : [];
    const [best, ...others] = members
      .slice(0, MAX_MEMBERS)
      .map((member) => ({ ...this.propSet(member), label: this.labelOf(member, members) }))
      .sort((a, b) => listsIn(`${b.full}`) - listsIn(`${a.full}`) || b.full.length - a.full.length);
    const full: Given[] = best?.isTyped ? best.full : this.readNames().map((name) => [name, this.untyped(name)]);
    const scenes = [scene("default", full)];
    if (best && best.required.length < full.length) scenes.push(scene("required props only", best.required));
    const switches = best?.variants.filter(({ value }) => value === "true").map(({ name }): Given => [name, "true"]);
    if (switches?.length) scenes.push(scene("every switch on", [...full, ...switches]));
    const fallbacks = scenes.length;
    scenes.push(...others.map(({ label, full }, index) => scene(label ?? `other props ${index + 1}`, full)));
    const variants = best?.variants ?? [];
    const step = Math.ceil(variants.length / MAX_VARIANTS);
    for (const { label, name, value } of variants.filter((_, index) => index % step === 0))
      scenes.push(
        scene(`${name}=${label.replaceAll('"', "")}`, [...full.filter(([key]) => key !== name), [name, value]]),
      );
    return { source: `[${scenes.join(",\n")}]`, props: full, fallbacks };
  }

  private propSet(type: ts.Type) {
    const { checker } = this;
    const properties = checker.getPropertiesOfType(type);
    // `<input>` and `<img>` refuse children, although their types allow them.
    const isVoid = properties.some(({ name }) => /^(maxLength|srcSet)$/.test(name));
    const required: Given[] = [];
    const full: Given[] = [];
    const variants: { name: string; label: string; value: string }[] = [];
    for (const property of properties) {
      const { name } = property;
      const canMiss = isOptional(property);
      const own = !isFromPackage(property);
      if (canMiss && (SKIPPED.test(name) || !(own || (name === "children" && !isVoid)))) continue;
      const type = checker.getNonNullableType(checker.getTypeOfSymbol(property));
      const value =
        type.flags & ts.TypeFlags.Never ? this.untyped(name) : this.value(type, rangeName(name, type, properties));
      if (value === undefined) continue;
      const isBoolean = !!(type.flags & ts.TypeFlags.BooleanLike);
      const options = type.isUnion() && !isBoolean ? type.types : [];
      const isChoice = options.length > 0 && options.every((option) => option.isLiteral());
      // `= []` stands for missing data; any other default is a value the component is known to work with.
      const fallback = this.bound.get(name)?.initializer?.getText() ?? "null";
      // A list that code names elsewhere, like `= rows`, may well be empty.
      const hasDefault =
        !/^(\(\) => )?\(?(\[\]|\{\}|""|''|null|undefined)( as [^)]+)?\)?$/.test(fallback) &&
        (!checker.isArrayType(type) || /^(\(\) => )?\(?\[\s*[^\]\s]/.test(fallback));
      const isKnown = !this.known || this.known.includes(name);
      const isSet = !canMiss || (isKnown && (OPEN.test(name) || !(isBoolean || isChoice || hasDefault)));
      if (!canMiss) required.push([name, value]);
      if (isSet) full.push([name, value]);
      if (!own) continue;
      if (isBoolean && !OPEN.test(name)) variants.push({ name, label: "true", value: "true" });
      for (const option of options.slice(0, MAX_MEMBERS)) {
        const other = this.value(option, name);
        const label = isChoice ? other : this.labelOf(option, options);
        if (label && other && (other !== value || !isSet)) variants.push({ name, label, value: other });
      }
      if (isSet && canMiss && this.hidesTheRest(name)) variants.push({ name, label: "none", value: "undefined" });
    }
    return { isTyped: properties.length > 0, required, full, variants };
  }

  /** `kind=link` for the first member of `{ kind: "link"; … } | { kind: "button"; … }`. */
  private labelOf(member: ts.Type, members: ts.Type[]): string | undefined {
    const typeOf = (one: ts.Type, name: string) => {
      const property = one.getProperty(name);
      return property && this.checker.getTypeOfSymbol(property);
    };
    const tag = member.getProperties().find(({ name }) => {
      const kinds = members.map((one) => typeOf(one, name));
      return kinds.every((kind) => kind && kind.flags & ts.TypeFlags.Literal) && new Set(kinds).size === kinds.length;
    });
    return tag && `${tag.name}=${this.checker.typeToString(typeOf(member, tag.name)!)}`.replaceAll('"', "");
  }

  /** `error ? <Alert /> : <Table />`, `if (notice) return <p>…`: with it the component shows something else. */
  private hidesTheRest(name: string): boolean {
    const local = `(?<![\\w.])(?:props\\.)?${this.bound.get(name)?.name.getText() ?? name}`;
    return new RegExp(`\\bif \\(${local}\\)\\s*\\{?\\s*return\\b|${local} \\?\\s*\\(?\\s*<`).test(this.body);
  }

  /** The names a component without prop types reads: `props.title` and `const { title } = props`. */
  private readNames(): string[] {
    const { body, receiver } = this;
    const read = captured(body, new RegExp(`\\b${receiver}\\??\\.(\\w+)`, "g"));
    const patterns = captured(body, new RegExp(`\\{([^{}]*)\\}\\s*=\\s*(?:this\\.)?${receiver}\\b`, "g"));
    const taken = patterns.flatMap((names) => names.split(",")).map((entry) => entry.split(/[:=]/)[0]!.trim());
    // Behind memo() without its types, only the destructuring names them; what has a default keeps it.
    const plain = [...this.bound].flatMap(([name, { dotDotDotToken, initializer }]) =>
      dotDotDotToken || initializer || SKIPPED.test(name) ? [] : [name],
    );
    return [...new Set([...plain, ...read, ...taken])].filter((name) => /^\w+$/.test(name));
  }

  /** Without a type, the name and what the component's code does with it are all there is. */
  private untyped(name: string, depth = 0): string {
    const local = this.bound.get(name)?.name.getText() ?? name;
    const uses = (pattern: string) => !depth && new RegExp(pattern).test(this.body);
    if (uses(`(?<![.\\w])${local}\\(|\\bon\\w+=\\{${local}\\}`)) return "() => {}";
    if (uses(`<${local}\\b`) && /^[A-Z]/.test(local)) return ICON;
    // A proxy has no keys to list.
    if (uses(`\\bObject\\.(keys|values|entries)\\((?:\\w+\\??\\.)?${local}\\b`))
      return `Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["id-" + i, any("entry", i)]))`;
    if (uses(`\\b${local}\\??\\.(map|filter|reduce|forEach|some|every|find|length)\\b`)) return this.any(name, true);
    return uses(`\\b${local}\\??\\.\\w`) ? this.any(name, false) : this.any(name);
  }

  private any(name: string, isList?: boolean, depth = 0): string {
    return `any(${JSON.stringify(name)}, ${this.isInList ? "i" : "0"}, ${isList}, ${depth}, ${this.compared})`;
  }

  /** JS source for a value of this type, or undefined when none can be made up. `within` are the types around it. */
  private value(type: ts.Type, name: string, within: ts.Type[] = []): string | undefined {
    const { checker, isInList } = this;
    const { flags } = type;
    const depth = within.length;
    const next: Next = (inner, innerName = name) => this.value(inner, innerName, [...within, type]);
    const text = type.aliasSymbol?.name ?? type.symbol?.name ?? "";
    if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return this.untyped(name, depth);
    if (type.isStringLiteral() || type.isNumberLiteral()) return JSON.stringify(type.value);
    if (flags & ts.TypeFlags.BooleanLiteral) return checker.typeToString(type);
    if (flags & ts.TypeFlags.Boolean) return String(OPEN.test(name));
    if (flags & ts.TypeFlags.TemplateLiteral) {
      const filled = checker.typeToString(type).replace(/\$\{[^}]+\}/g, "16");
      return JSON.stringify(filled.replaceAll("`", ""));
    }
    if (flags & ts.TypeFlags.Index) {
      const keys = checker.getPropertiesOfType((type as ts.IndexType).type).map((key) => key.name);
      if (keys.length) return isInList ? `${JSON.stringify(keys)}[i % ${keys.length}]` : JSON.stringify(keys[0]);
    }
    if (flags & (ts.TypeFlags.StringLike | ts.TypeFlags.Index)) return namedString(name, isInList);
    if (flags & ts.TypeFlags.NumberLike) return namedNumber(name, isInList);
    if (flags & ts.TypeFlags.BigIntLike) return "1n";
    if (flags & NOTHING) return undefined;
    const members = type.isUnion() ? type.types : [type];
    if (
      /^(ReactNode|ReactChild|VNodeChild|Slot)$/.test(text) ||
      (members.some(({ symbol }) => symbol?.name === "ReactElement") &&
        members.some((member) => member.flags & ts.TypeFlags.String))
    )
      return isInList ? "`Text ${i}`" : `"Text"`;
    if ([type, ...members].some((one) => COMPONENT_TYPE.test((one.aliasSymbol ?? one.symbol)?.name ?? ""))) return ICON;
    if (type.isUnion()) return this.unionValue(type, next);
    if (flags & ts.TypeFlags.TypeParameter) {
      const known = checker.getBaseConstraintOfType(type);
      if (known?.isUnion() || known?.getCallSignatures().length) return next(known);
      // `T extends object` does not say what is in it.
      return known && checker.getPropertiesOfType(known).length ? next(known) : this.untyped(name, depth);
    }
    if (type.isIntersection()) {
      const primitive = type.types.find((member) => member.flags & (TEXT_LIKE | ts.TypeFlags.BooleanLike));
      if (primitive) return next(primitive);
    }
    if (checker.isTupleType(type)) {
      const members = checker.getTypeArguments(type as ts.TypeReference);
      return `[${members.map((member) => next(member) ?? "null").join(", ")}]`;
    }
    if (checker.isArrayType(type)) {
      const element = checker.getTypeArguments(type as ts.TypeReference)[0]!;
      // `items = []` in plain JavaScript says that it is a list, but not of what.
      return element.flags & (ts.TypeFlags.Never | ts.TypeFlags.Any)
        ? this.any(name, true, depth)
        : this.listOf(type, element, name, within);
    }
    if (type.getProperty("$$typeof")) return ICON;
    const [signature] = type.getCallSignatures();
    if (signature) return this.callback(signature.getReturnType(), name, depth < MAX_DEPTH ? next : () => undefined);
    return this.objectValue(type, text, within, next);
  }

  private callback(returned: ts.Type, name: string, next: Next): string {
    const printed = this.checker.typeToString(returned);
    // A list whose filter rejects everything would be empty.
    if (/filter|match|visible|^(can|has|is)[A-Z]/i.test(name) && /^boolean/.test(printed)) return "() => true";
    if (/^get\w*(Id|Key)$/.test(name)) return "(item, index) => String(item?.id ?? index)";
    const result = next(this.checker.getAwaitedType(returned) ?? returned, "text");
    return `${/^Promise/.test(printed) ? "async " : ""}() => ${result === undefined ? "{}" : `(${result})`}`;
  }

  private unionValue(type: ts.UnionType, next: Next): string | undefined {
    const members = type.types.filter((member) => !(member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)));
    const values = members.map((member) => next(member));
    // Neighbours in a list differ, the way real rows do.
    if (this.isInList && members.every((member) => member.isLiteral()))
      return `[${values.join(", ")}][i % ${values.length}]`;
    const texts = members.filter((member) => member.flags & TEXT_LIKE);
    const preferred = texts.find((member) => !isBlank(member)) ?? texts[0];
    const usable = values.filter((value) => value !== undefined);
    return (preferred && values[members.indexOf(preferred)]) ?? usable.sort((a, b) => listsIn(b) - listsIn(a))[0];
  }

  private listOf(list: ts.Type, element: ts.Type, name: string, within: ts.Type[]): string {
    if (isRecursive(element, within)) return "[]";
    return this.list(within, () => this.value(element, name.replace(/s$/, ""), [...within, list])) ?? "[]";
  }

  private list(within: ts.Type[], item: () => string | undefined): string | undefined {
    const outer = this.isInList;
    this.isInList = true;
    const source = item();
    this.isInList = outer;
    const length = within.length ? 3 : 20;
    return source && `Array.from({ length: ${length} }, ${/\bi\b/.test(source) ? "(_, i)" : "()"} => (${source}))`;
  }

  private objectValue(type: ts.Type, text: string, within: ts.Type[], next: Next): string | undefined {
    const { checker } = this;
    const [first, second] = checker.getTypeArguments(type as ts.TypeReference);
    const entry = (argument: ts.Type | undefined, name?: string) => (argument && next(argument, name)) ?? "i";
    if (text === "Date") return this.isInList ? "new Date(1700000000000 + i * 86400000)" : "new Date(1700000000000)";
    if (text === "URL") return `new URL("https://example.com/")`;
    if (text === "Promise") return `Promise.resolve(${(first && next(first)) ?? ""})`;
    if (/^(ReadonlyMap|Map)$/.test(text))
      return `new Map(${this.list(within, () => `[${entry(first, "id")}, ${entry(second)}]`)})`;
    if (/^(ReadonlySet|Set|Iterable)$/.test(text)) return `new Set(${this.list(within, () => entry(first, "id"))})`;
    if (/^(ReactElement|Element|VNode|ReactPortal)$/.test(text) && type.getProperty("props")) return TEXT_ELEMENT;
    if (/^(RefObject|MutableRefObject)$/.test(text)) return "{ current: null }";
    if (type.symbol?.declarations?.some((node) => /\/lib\.dom[^/]*\.d\.ts$/.test(node.getSourceFile().fileName)))
      return undefined;
    const made = this.libraryObject(type);
    if (made) return made;
    if (isRecursive(type, within)) return undefined;
    // Left out, a required object deep in the data would crash whatever reads from it.
    if (within.length >= MAX_DEPTH) return this.untyped("item", within.length);
    const properties = checker.getPropertiesOfType(type);
    const fields = properties.slice(0, 40).flatMap((property) => {
      if (property.name.startsWith("__@")) return [];
      const inner = checker.getNonNullableType(checker.getTypeOfSymbol(property));
      // Without its `labels`, Chart.js draws nothing of a chart's data.
      const isExtra = isFromPackage(property) && property.name !== "labels";
      if (isOptional(property) && (inner.getCallSignatures().length || within.length > 2 || isExtra)) return [];
      const value = next(inner, rangeName(property.name, inner, properties));
      return value === undefined ? [] : [`${JSON.stringify(property.name)}: ${value}`];
    });
    const index = checker.getIndexInfoOfType(type, ts.IndexKind.String);
    if (fields.length || !index) return `{ ${fields.join(", ")} }`;
    const entries = this.list(within, () => {
      const value = next(index.type);
      return value && `[\`id-\${i}\`, ${value}]`;
    });
    return entries ? `Object.fromEntries(${entries})` : "{}";
  }

  /** Made by the library itself: a lookalike would lack most of what components call on it. */
  private libraryObject(type: ts.Type): string | undefined {
    const symbol = type.aliasSymbol ?? type.symbol;
    const file = symbol?.declarations?.[0]?.getSourceFile().fileName ?? "";
    const [, from] = file.match(/node_modules\/(dayjs|moment|@tanstack\/(?:react-table|table-core))\//) ?? [];
    const directory = from && packageDirectory(from.replace("table-core", "react-table"), this.directory);
    if (!directory) return;
    // The antd that wants a Dayjs may be the only one that can resolve it.
    if (/^(Dayjs|Moment)$/.test(symbol.name)) return `lib("${posix(packageEntry(directory))}").default(1700000000000)`;
    const part = TABLE_PARTS[symbol.name];
    if (!part) return;
    // Version 9 names the table's features before its rows.
    const given = type.aliasTypeArguments ?? this.checker.getTypeArguments(type as ts.TypeReference);
    const features = type.aliasTypeArguments && given[0]!;
    const row = this.checker.getApparentType(given[features ? 1 : 0]!);
    const fields = row.isUnion() ? [] : this.checker.getPropertiesOfType(row).map(({ name }) => name);
    const columns = (fields.length ? fields : ["id", "name", "status"]).map((name) => ({
      accessorKey: name,
      header: name,
    }));
    const data = this.listOf(type, fields.length ? row : this.checker.getAnyType(), "row", []);
    const library = `lib("@tanstack/react-table")`;
    const [hook, option] = features
      ? ["useTable", `features: ${exportedValue(features) ?? `${library}.stockFeatures`}`]
      : ["useReactTable", `getCoreRowModel: ${library}.getCoreRowModel()`];
    const options = `data: ${data}, columns: ${JSON.stringify(columns)}, ${option}`;
    return `use(() => ${library}.${hook}({ ${options} }))${part(this.isInList ? "i" : "0")}`;
  }
}

function isFromPackage({ declarations = [] }: ts.Symbol): boolean {
  const isInPackage = (node: ts.Node) => node.getSourceFile().fileName.includes("/node_modules/");
  return declarations.length > 0 && declarations.every(isInPackage);
}

/** `{ from, to }` together are a range of dates; a `to` alone is where a link goes. */
function rangeName(name: string, type: ts.Type, siblings: ts.Symbol[]): string {
  const isEnd = /^(from|to)$/.test(name) && type.flags & ts.TypeFlags.String;
  return isEnd && ["from", "to"].every((end) => siblings.some((one) => one.name === end)) ? `${name}Date` : name;
}

function exportedValue({ symbol }: ts.Type): string | undefined {
  const declaration = symbol?.valueDeclaration && ts.findAncestor(symbol.valueDeclaration, ts.isVariableDeclaration);
  if (declaration && ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Export)
    return `lib("${posix(declaration.getSourceFile().fileName)}").${declaration.name.getText()}`;
}

/** A tree one level deep is enough to render the recursive part. */
const isRecursive = (type: ts.Type, seen: ts.Type[]) => seen.filter((outer) => outer === type).length > 1;

/** `status === "open"` and `switch (kind) { case "a":` → what the code looks for, by the name it reads. */
function comparedLiterals(body: string): string {
  // `roles.includes("admin")` looks for it too; only a plural, since `url.includes("youtube")` is no whole value.
  const looksFor = /(?<!typeof )(?<![\w.])(?:\w+\??\.)*(\w+)(?:\s*===?\s*|(?<=s)\??\.includes\()["']([^"'\n]*)["']/g;
  const found = [...body.matchAll(looksFor)].map(([, name, value]) => [name!, value!]);
  for (const block of body.split(/\bswitch\s*\(/).slice(1)) {
    const [, name] = block.match(/^(?:\w+\??\.)*(\w+)\)/) ?? [];
    if (name) found.push(...captured(block, /\bcase\s+["']([^"'\n]*)["']/g).map((value) => [name, value]));
  }
  // What shows nothing stays out, and ids have to differ.
  const usable = found.filter(([name, value]) => !/^(id|key|length)$/.test(name!) && !BLANK.test(value!));
  const byName = [...Map.groupBy(usable, ([name]) => name!)];
  return JSON.stringify(Object.fromEntries(byName.map(([name, pairs]) => [name, pairs.map(([, value]) => value)])));
}

function namedString(key: string, inList: boolean): string {
  const name = camelCase(key);
  // Sanity's image builder refuses any other form of a reference.
  if (name === "_ref") return `"image-0000-16x16-png"`;
  if (IMAGE.test(name)) return JSON.stringify(PIXEL);
  if (!inList && QUERY.test(name)) return `""`;
  if (/currency(Code)?$/i.test(name)) return `"USD"`;
  if (/(locale|language|lang)$/i.test(name)) return `"en-US"`;
  if (/country(Code)?$/i.test(name)) return `"US"`;
  if (/time_?zone$/i.test(name)) return `"UTC"`;
  if (/(amount|price|total|cost|balance|quantity|qty)$|^(min|max)$/i.test(name)) return inList ? "`${i + 1}`" : `"3"`;
  // Absolute, since `new URL(href)` takes nothing else.
  if (/(url|website|href)$/i.test(name)) return inList ? "`https://example.com/${i}`" : `"https://example.com/"`;
  if (/(link|path)$/i.test(name) || /^to$|To$/.test(name)) return inList ? "`#${i}`" : `"#"`;
  if (/(phone|mobile)(Number)?$/i.test(name)) return inList ? "`+1 202 555 ${1000 + i}`" : `"+1 202 555 1000"`;
  if (/^month$/i.test(name)) return `"2024-03"`;
  if (isDate(name)) return `"2024-01-01T12:00:00.000Z"`;
  if (/colou?r$/i.test(name)) return `"#3366ff"`;
  if (/email/i.test(name)) return inList ? "`user${i}@example.com`" : `"user@example.com"`;
  // Whatever refers to another entry has to find it: ids count up, references stay among the first ones.
  if (/^(id|uuid)$|order$/i.test(name)) return inList ? "`id-${i}`" : `"id-0"`;
  if (REFERENCE.test(name)) return inList ? "`id-${i % 3}`" : `"id-0"`;
  const word = name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (letter) => letter.toUpperCase());
  if (name === "value" && !inList) return `"Value 0"`;
  return inList ? `\`${word.replace(/[`$\\]/g, "")} \${i}\`` : JSON.stringify(word);
}

/** `authorId`, `parent_id`, `activeTab`, `selectedKey` */
const REFERENCE = /[a-z]Id$|_id$|^(active|current|selected|default)[A-Z]/;

function namedNumber(name: string, inList: boolean): string {
  if (isDate(name)) return "1700000000000";
  if (/year$/i.test(name)) return "2024";
  if (/(page|index|offset|start|step)$/i.test(name) && !/^per/i.test(name)) return "1";
  if (/^(per|max|limit)|(count|total|rows|length|size|limit|max)$/i.test(name)) return "20";
  if (REFERENCE.test(name)) return inList ? "(i % 3) + 1" : "1";
  return inList ? "i + 1" : "3";
}
