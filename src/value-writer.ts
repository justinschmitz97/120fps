import ts = require("typescript");
import { captured, packageOf, posix } from "./files.js";
import { namedNumber, namedString } from "./named-values.js";
import { packageDirectory, packageEntry } from "./packages.js";
import { BLANK, ICON, type PropCode } from "./prop-code.js";
import { UNREAD } from "./program.js";
import { UNSET } from "./runtime/values.js";

/** The packages and files whose exports a scene list takes with `lib(from)`. */
export const librariesOf = (source: string): string[] => [...new Set(captured(source, /\blib\("([^"]+)"\)/g))];

export const TEXT_ELEMENT = `h("span", null, "Text")`;
export const OPEN =
  /^((is|default)?(open(ed)?|visible|shown?|expanded)|(open|show)(Modal|Popover)|is\w+(Open|Visible))$/i;

const COMPONENT_TYPE =
  /^((Function|Functional|Define|Parent|Void|Flow|Valid)?Component|Component(Type|Class)|FC|ElementType)$/;
const MAX_DEPTH = 5;
const TEXT_LIKE = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.Index;
const NOTHING =
  ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Never | ts.TypeFlags.ESSymbolLike;

/** Flags that take something off the page, or put something else in its place. */
const HIDES =
  /hid|disab|delet|remov|archiv|dismiss|clos|load|pend|fetch|error|fail|invalid|empty|skip|^no[A-Z]|not[A-Z]/i;

const isBlank = (member: ts.Type) =>
  member.isLiteral() &&
  ((member.value === 0 && !(member.flags & ts.TypeFlags.EnumLiteral)) ||
    [member.value, member.symbol?.name].some((one) => BLANK.test(`${one}`)));

type Next = (type: ts.Type, name?: string) => string | undefined;

export const listsIn = (source: string) => source.split("Array.from(").length;
export const isOptional = (property: ts.Symbol) => !!(property.flags & ts.SymbolFlags.Optional);
/** The page's own, which nobody can make up, and no data with a field like it. */
const isPageNode = ({ symbol }: ts.Type) => symbol?.name === "Node" && isInFile(symbol, UNREAD).includes(true);
const nameOf = (type: ts.Type) => (type.aliasSymbol ?? type.symbol)?.name ?? "";
/** A tree one level deep is enough to render the recursive part. */
const isRecursive = (type: ts.Type, seen: ts.Type[]) => seen.filter((outer) => outer === type).length > 1;
const isInFile = ({ declarations = [] }: ts.Symbol, pattern: RegExp) =>
  declarations.map((node) => pattern.test(node.getSourceFile().fileName));

export function isFromPackage(symbol: ts.Symbol): boolean {
  const places = isInFile(symbol, /\/node_modules\//);
  return places.length > 0 && places.every(Boolean);
}

/** `{ from, to }` together are a range of dates; a `to` alone is where a link goes. */
export function rangeName(name: string, type: ts.Type, siblings: ts.Symbol[]): string {
  const isEnd = /^(from|to)$/.test(name) && type.flags & ts.TypeFlags.String;
  return isEnd && ["from", "to"].every((end) => siblings.some((one) => one.name === end)) ? `${name}Date` : name;
}

/** Of packages whose objects nothing else can stand in for. */
const CLASSES: Record<string, [from: string, make: (library: string, value: string) => string]> = {
  Observable: ["rxjs", (library, value) => `${library}.of(${value})`],
  Subject: ["rxjs", (library) => `new (${library}.Subject)()`],
  BehaviorSubject: ["rxjs", (library, value) => `new (${library}.BehaviorSubject)(${value})`],
  TemplateRef: ["@angular/core", () => "null"],
  ElementRef: ["@angular/core", () => `{ nativeElement: document.createElement("div") }`],
  ViewContainerRef: ["@angular/core", () => "null"],
  FormControl: ["@angular/forms", (library, value) => `new (${library}.FormControl)(${value})`],
  FormGroup: ["@angular/forms", (library) => `new (${library}.FormGroup)({})`],
};

export class ValueWriter {
  /** Inside a list the generated code can count with `i`. */
  private isInList = false;

  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly directory: string,
    private readonly code: PropCode,
    /** For a prop whose type nobody has written down. */
    private readonly loaderData?: () => string | undefined,
    /** For what a server or a context holds. */
    private readonly isData = false,
  ) {}

  private get index(): string {
    return this.isInList ? "i" : "0";
  }

  untyped = (name: string, depth = 0) =>
    (name === "loaderData" && !depth && this.loaderData?.()) || this.code.untyped(name, this.index, depth);

  /** Undefined when none can be made up. `within` are the types around it. */
  value(type: ts.Type, name: string, within: ts.Type[] = []): string | undefined {
    if (type.flags & NOTHING) return undefined;
    return this.plainValue(type, name, within.length) ?? this.composedValue(type, name, within);
  }

  /** What `write` makes for a component that shows nothing with the usual ones: the second of several choices, flags in data are on. */
  other(write: () => string | undefined): string | undefined {
    this.code.isOther = true;
    const value = write();
    this.code.isOther = false;
    return value;
  }

  private plainValue(type: ts.Type, name: string, depth: number): string | undefined {
    const { checker, isInList } = this;
    const { flags } = type;
    if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return this.untyped(name, depth);
    if (type.isStringLiteral() || type.isNumberLiteral()) return JSON.stringify(type.value);
    if (flags & ts.TypeFlags.BooleanLiteral) return checker.typeToString(type);
    if (flags & ts.TypeFlags.Boolean)
      return String((!this.isData && OPEN.test(name)) || (this.code.isOther && depth > 0 && !HIDES.test(name)));
    if (flags & ts.TypeFlags.TemplateLiteral) {
      const filled = checker.typeToString(type).replace(/\$\{[^}]+\}/g, "16");
      return JSON.stringify(filled.replaceAll("`", ""));
    }
    if (flags & ts.TypeFlags.Index) {
      const keys = checker.getPropertiesOfType((type as ts.IndexType).type).map((key) => key.name);
      if (keys.length) return isInList ? `${JSON.stringify(keys)}[i % ${keys.length}]` : JSON.stringify(keys[0]);
    }
    if (flags & (ts.TypeFlags.StringLike | ts.TypeFlags.Index))
      return this.code.isTag(name) ? `"div"` : namedString(name, isInList);
    if (flags & ts.TypeFlags.NumberLike) return namedNumber(name, isInList);
    if (flags & ts.TypeFlags.BigIntLike) return "1n";
  }

  private composedValue(type: ts.Type, name: string, within: ts.Type[]): string | undefined {
    const { checker } = this;
    const next: Next = (inner, innerName = name) => this.value(inner, innerName, [...within, type]);
    const members = type.isUnion() ? type.types : [type];
    if (canBeText(type, members)) return this.isInList ? "`Text ${i}`" : `"Text"`;
    if ([type, ...members].some((one) => COMPONENT_TYPE.test(nameOf(one)))) return ICON;
    if (type.isUnion()) return this.unionValue(type, next);
    if (type.flags & ts.TypeFlags.TypeParameter) return this.constrained(type, name, within.length, next);
    const isPrimitive = ({ flags }: ts.Type) => flags & (TEXT_LIKE | ts.TypeFlags.BooleanLike);
    const primitive = type.isIntersection() && type.types.find(isPrimitive);
    if (primitive) return next(primitive);
    if (checker.isTupleType(type) || checker.isArrayType(type)) return this.listOrTuple(type, name, within);
    if (type.getProperty("$$typeof")) return ICON;
    if (isPageNode(type)) return this.untyped(name, within.length);
    if (type.getProperty("_$litType$")) return TEXT_ELEMENT;
    const [signature] = type.getCallSignatures();
    // Svelte's, which only its compiler may call.
    if (signature && nameOf(type) === "Snippet") return TEXT_ELEMENT;
    if (signature)
      return this.callback(signature.getReturnType(), name, within.length < MAX_DEPTH ? next : () => undefined);
    return this.knownObject(type, within, next) ?? this.objectValue(type, within, next);
  }

  private constrained(type: ts.Type, name: string, depth: number, next: Next): string | undefined {
    const known = this.checker.getBaseConstraintOfType(type);
    const saysMore = known?.isUnion() || known?.getCallSignatures().length || known?.getProperties().length;
    // `T extends object` does not say what is in it.
    return known && saysMore ? next(known) : this.untyped(name, depth);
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
    const { isOther } = this.code;
    const isFit = (one: ts.Type) => !isBlank(one) && !(isOther && one.isStringLiteral() && HIDES.test(one.value));
    const [first = texts[0], second = first] = texts.filter(isFit);
    const preferred = isOther ? second : first;
    const usable = values.filter((value) => value !== undefined);
    return (preferred && values[members.indexOf(preferred)]) ?? usable.sort((a, b) => listsIn(b) - listsIn(a))[0];
  }

  private listOrTuple(type: ts.Type, name: string, within: ts.Type[]): string {
    const elements = this.checker.getTypeArguments(type as ts.TypeReference);
    if (this.checker.isTupleType(type))
      return `[${elements.map((member) => this.value(member, name, [...within, type]) ?? "null").join(", ")}]`;
    const [element] = elements;
    // `items = []` in plain JavaScript says that it is a list, but not of what.
    return !element || element.flags & (ts.TypeFlags.Never | ts.TypeFlags.Any)
      ? this.code.any(name, this.index, true, within.length)
      : this.listOf(type, element, name, within);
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
    const holder = within.at(-1)?.symbol;
    // `{ status: "success", items }` holds the component's rows as much as a prop does; a library's object is a small sample.
    const length = outer || within.length > 2 || (holder && isFromPackage(holder)) ? 3 : 20;
    return source && `Array.from({ length: ${length} }, ${/\bi\b/.test(source) ? "(_, i)" : "()"} => (${source}))`;
  }

  /** Made by whoever defines it: a lookalike would lack most of what components call on it. */
  private knownObject(type: ts.Type, within: ts.Type[], next: Next): string | undefined {
    const text = nameOf(type);
    const [first, second] = this.checker.getTypeArguments(type as ts.TypeReference);
    const entry = (argument: ts.Type | undefined, name?: string) => (argument && next(argument, name)) ?? "i";
    if (text === "Date") return this.isInList ? "new Date(1700000000000 + i * 86400000)" : "new Date(1700000000000)";
    if (text === "URL") return `new URL("https://example.com/")`;
    if (text === "Promise") return `Promise.resolve(${(first && next(first)) ?? ""})`;
    if (/^(ReadonlyMap|Map)$/.test(text))
      return `new Map(${this.list(within, () => `[${entry(first, "id")}, ${entry(second)}]`)})`;
    if (/^(ReadonlySet|Set|Iterable)$/.test(text)) return `new Set(${this.list(within, () => entry(first, "id"))})`;
    if (/^(ReactElement|Element|VNode|ReactPortal)$/.test(text) && type.getProperty("props")) return TEXT_ELEMENT;
    if (/^(RefObject|MutableRefObject)$/.test(text)) return "{ current: null }";
    const [from = "", make] = CLASSES[type.symbol?.name ?? ""] ?? [];
    const isDeclaredIn = (one: ts.Declaration) => packageOf(one.getSourceFile().fileName) === from;
    if (make && type.symbol.declarations?.some(isDeclaredIn) && packageDirectory(from, this.directory))
      return make(`lib("${from}")`, (first && next(first)) ?? "undefined");
    return this.libraryObject(type);
  }

  private objectValue(type: ts.Type, within: ts.Type[], next: Next): string | undefined {
    const { checker } = this;
    if (type.symbol && isInFile(type.symbol, /\/lib\.dom[^/]*\.d\.ts$/).some(Boolean)) return undefined;
    if (isRecursive(type, within)) return undefined;
    // Left out, a required object deep in the data would crash whatever reads from it.
    if (within.length >= MAX_DEPTH) return this.untyped("item", within.length);
    const properties = checker.getPropertiesOfType(type);
    const fields = properties.slice(0, 40).flatMap((property) => {
      if (property.name.startsWith("__@") || (this.isData && UNSET.test(property.name))) return [];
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

  private libraryObject(type: ts.Type): string | undefined {
    const symbol = type.aliasSymbol ?? type.symbol;
    const file = symbol?.declarations?.[0]?.getSourceFile().fileName ?? "";
    const [, from] = file.match(/node_modules\/(dayjs|moment|@tanstack\/(?:react-table|table-core))\//) ?? [];
    const directory = from && packageDirectory(from.replace("table-core", "react-table"), this.directory);
    if (!directory) return;
    // The antd that wants a Dayjs may be the only one that can resolve it.
    if (/^(Dayjs|Moment)$/.test(symbol.name)) return `lib("${posix(packageEntry(directory))}").default(1700000000000)`;
    const part = TABLE_PARTS[symbol.name];
    return part && `use(() => ${this.table(type)})${part(this.index)}`;
  }

  /** Of TanStack Table, with columns for the fields of its rows. */
  private table(type: ts.Type): string {
    const { checker } = this;
    // Version 9 names the table's features before its rows.
    const features = type.aliasTypeArguments?.[0];
    const [first, second] = type.aliasTypeArguments ?? checker.getTypeArguments(type as ts.TypeReference);
    const given = features ? second : first;
    const row = given && checker.getApparentType(given);
    const fields = !row || row.isUnion() ? [] : checker.getPropertiesOfType(row).map(({ name }) => name);
    const names = fields.length ? fields : ["id", "name", "status"];
    const columns = names.map((name) => ({ accessorKey: name, header: name }));
    const data = this.listOf(type, row && fields.length ? row : checker.getAnyType(), "row", []);
    const library = `lib("@tanstack/react-table")`;
    const [hook, option] = features
      ? ["useTable", `features: ${exportedValue(features) ?? `${library}.stockFeatures`}`]
      : ["useReactTable", `getCoreRowModel: ${library}.getCoreRowModel()`];
    return `${library}.${hook}({ data: ${data}, columns: ${JSON.stringify(columns)}, ${option} })`;
  }
}

const TABLE_PARTS: Record<string, (index: string) => string> = {
  Table: () => "",
  ReactTable: () => "",
  Column: (index) => `.getAllLeafColumns().at(${index})`,
  Header: (index) => `.getHeaderGroups()[0].headers.at(${index})`,
  Row: (index) => `.getRowModel().rows.at(${index})`,
  Cell: (index) => `.getRowModel().rows.at(${index}).getAllCells()[0]`,
};

function exportedValue({ symbol }: ts.Type): string | undefined {
  const declaration = symbol?.valueDeclaration && ts.findAncestor(symbol.valueDeclaration, ts.isVariableDeclaration);
  if (declaration && ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Export)
    return `lib("${posix(declaration.getSourceFile().fileName)}").${declaration.name.getText()}`;
}

function canBeText(type: ts.Type, members: ts.Type[]): boolean {
  const holds = (name: string) => members.some(({ symbol }) => symbol?.name === name);
  const isElement = holds("ReactElement");
  // Of Solid, whose own union has numbers in it as well.
  if (holds("ArrayElement")) return true;
  if (isElement && members.some((member) => member.flags & ts.TypeFlags.String)) return true;
  return /^(ReactNode|ReactChild|VNodeChild|Slot)$/.test(nameOf(type));
}
