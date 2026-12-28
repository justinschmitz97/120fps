import path from "node:path";
import ts = require("typescript");
import { pickComponent, simplified } from "./component.js";
import { isMarkup, markupEndings } from "./component-files.js";
import { filesIn, posix } from "./files.js";
import { PROPS } from "./frameworks/facts.js";
import { loaderData } from "./made-up-data.js";
import { createProgram } from "./program.js";
import { syntaxError } from "./syntax.js";
import { PropCode, SKIPPED } from "./prop-code.js";
import { UserError, type Overlay, type Project } from "./types.js";
import { isFromPackage, isOptional, listsIn, OPEN, rangeName, TEXT_ELEMENT, ValueWriter } from "./value-writer.js";

export interface Synthesized {
  exportName: string;
  /** JS source of a scene list, most complete props first, then one scene per variant. Uses `h`, `any(name, index)`, `lib(from)` and `use(hook)`. */
  source: string;
  /** JS source of the first scene's props. */
  props: Given[];
  /** Those of them that it cannot do without. */
  required?: Given[];
  fallbacks: number;
  parts?: string[];
}

/** The last of the fallbacks, only for a component that shows nothing in any other way. */
export const OTHER_VALUES = "other values";

/** The same props for both versions, so without those that only one of them has. */
export function propsForBoth(
  file: string,
  exportName: string | undefined,
  project: Project,
  hasScenes: boolean,
  overlay?: Overlay,
): { made: Synthesized; note?: string } {
  const made = synthesizeProps(file, exportName, project, { hasScenes });
  if (typeof overlay?.get(file) !== "string") return { made };
  try {
    const known = synthesizeProps(file, made.exportName, project, { overlay }).props.map(([name]) => name);
    const added = made.props.map(([name]) => name).filter((name) => !known.includes(name));
    if (!added.length) return { made };
    const shared = synthesizeProps(file, exportName, project, { hasScenes, known });
    const left = added.filter((name) => !shared.props.some(([given]) => given === name));
    const note = left.length ? `Not given, since the old version has no such prop: ${left.join(", ")}.` : undefined;
    return { made: shared, note };
  } catch (error) {
    // Building the old version says what is wrong with it.
    if (error instanceof UserError) return { made };
    throw error;
  }
}

type Given = [name: string, value: string];
interface Variant {
  name: string;
  label: string;
  value: string;
}

const MAX_VARIANTS = 12;
const MAX_MEMBERS = 6;

/** With `overlay`, from the files as they were in an old version; with scenes of its own the file may export anything. */
export function synthesizeProps(
  file: string,
  requested: string | undefined,
  project: Project,
  { hasScenes, overlay, known }: { hasScenes?: boolean; overlay?: Overlay; known?: string[] } = {},
): Synthesized {
  const text = overlay?.get(path.normalize(file)) ?? ts.sys.readFile(file) ?? "";
  const declared = project.framework.propsOf?.(file, text, project, requested);
  const entry = posix(declared ? `${file}.${isMarkup(file) ? "props.ts" : file.endsWith(".ts") ? "ts" : "tsx"}` : file);
  const program = createProgram(entry, project, overlay, declared?.code);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entry);
  const endings = ["tsx", "jsx", ...markupEndings()].map((ending) => `.${ending}`);
  const kinds = new Intl.ListFormat("en-GB", { type: "disjunction" }).format(endings);
  if (!source) throw new UserError(`${path.basename(file)} is no component. Name a ${kinds} file.`);
  // In JS, TypeScript also complains about Flow types, and a framework's compiler knows its files better.
  const [broken] = /\.[mc]?jsx?$/.test(file) || declared ? [] : program.getSyntacticDiagnostics(source);
  if (broken) throw syntaxError(file, broken);

  const picked = pickComponent(source, checker, project, declared ? PROPS : requested, hasScenes);
  if (!picked) return { exportName: path.basename(file).replace(/\..*$/, ""), source: "[]", props: [], fallbacks: 0 };
  const { name, type, code, parts } = picked;
  const propCode = new PropCode(type, code);
  const values = new ValueWriter(checker, path.dirname(file), propCode, () => loaderData(file, project));
  const writer = new SceneWriter(checker, propCode, values, known);
  return {
    exportName: declared?.exportName ?? name,
    parts: isMarkup(file) ? partsBeside(file) : parts,
    ...writer.scenes(propsType(type, checker), isForAnyTag(type)),
  };
}

/** `<T extends ValidComponent = "p">(props: …<T>)`: what the tag adds to the props stays open in Solid's types. */
function isForAnyTag(component: ts.Type): boolean {
  const [tag] = component.getCallSignatures()[0]?.getTypeParameters() ?? [];
  const byDefault = tag?.getDefault();
  const isVoid = byDefault?.isStringLiteral() && /^(input|img|hr|br)$/.test(byDefault.value);
  return tag?.getConstraint()?.aliasSymbol?.name === "ValidComponent" && !isVoid;
}

/** Where a file holds only one component, a set of parts has a folder: `tabs/TabsList.vue` next to `TabsTrigger.vue`. */
function partsBeside(file: string): string[] {
  const { dir, name, ext } = path.parse(file);
  const names = filesIn(dir, `*${ext}`).map((one) => path.basename(one).replace(/\..*$/, ""));
  const parts = [...new Set(names)].filter((one) => simplified(one).startsWith(simplified(path.basename(dir))));
  return parts.includes(name) ? parts.filter((one) => one !== name) : [];
}

function propsType(component: ts.Type, checker: ts.TypeChecker): ts.Type | undefined {
  const instance = component.getConstructSignatures()[0]?.getReturnType();
  const props =
    component.getCallSignatures()[0]?.getParameters()[0] ??
    instance?.getProperty("$props") ??
    instance?.getProperty("props");
  return props && checker.getTypeOfSymbol(props);
}

const scene = (name: string, props: Given[]) =>
  `{ name: ${JSON.stringify(name)}, props: { ${props.map(([key, value]) => `${JSON.stringify(key)}: ${value}`).join(", ")} } }`;

class SceneWriter {
  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly code: PropCode,
    private readonly values: ValueWriter,
    /** What the old version got: it cannot show what a new optional prop costs. */
    private readonly known?: string[],
  ) {}

  scenes(props?: ts.Type, isForAnyTag?: boolean): Omit<Synthesized, "exportName"> {
    // Every member of a union is a complete set of props; the one with the most lists shows the most.
    const members = props?.isUnion() ? props.types : props ? [props] : [];
    const [best, ...further] = members
      .slice(0, MAX_MEMBERS)
      .map((member) => ({ ...this.propSet(member), label: this.labelOf(member, members) }))
      .sort((a, b) => listsIn(`${b.full}`) - listsIn(`${a.full}`) || b.full.length - a.full.length);
    // The comments of plain JavaScript may name only some of them.
    const typed = new Set(
      members.flatMap((member) => this.checker.getPropertiesOfType(member)).map(({ name }) => name),
    );
    const read = this.code.readNames().filter((name) => !typed.has(name));
    const full = [...(best?.full ?? []), ...read.map((name): Given => [name, this.values.untyped(name)])];
    const asked = read.map((name): Given => [name, this.values.other(() => this.values.untyped(name)) ?? "undefined"]);
    const others = [...(best?.others ?? []), ...asked];
    if (isForAnyTag && !typed.has("children")) for (const one of [full, others]) one.push(["children", TEXT_ELEMENT]);
    const variants = best?.variants ?? [];
    const scenes = [scene("default", full)];
    if (best && best.required.length < full.length) scenes.push(scene("required props only", best.required));
    const switches = variants.filter(({ value }) => value === "true").map(({ name }): Given => [name, "true"]);
    if (switches.length) scenes.push(scene("every switch on", [...full, ...switches]));
    // An error message shows nothing without an error.
    if (best?.errors.length) scenes.push(scene("with an error", [...full, ...best.errors]));
    if (others.some(([name, value]) => !full.some((given) => given[0] === name && given[1] === value)))
      scenes.push(scene(OTHER_VALUES, others));
    const fallbacks = scenes.length;
    scenes.push(...further.map(({ label, full }, index) => scene(label ?? `other props ${index + 1}`, full)));
    const step = Math.ceil(variants.length / MAX_VARIANTS);
    for (const { label, name, value } of variants.filter((_, index) => index % step === 0)) {
      const rest = full.filter(([key]) => key !== name);
      scenes.push(scene(`${name}=${label.replaceAll('"', "")}`, [...rest, [name, value]]));
    }
    return { source: `[${scenes.join(",\n")}]`, props: full, required: best?.required, fallbacks };
  }

  private propSet(type: ts.Type) {
    const properties = this.checker.getPropertiesOfType(type);
    // `<input>` and `<img>` refuse children, although their types allow them.
    const isVoid = properties.some(({ name }) => /^(maxLength|srcSet)$/i.test(name));
    const required: Given[] = [];
    const full: Given[] = [];
    const errors: Given[] = [];
    const others: Given[] = [];
    const variants: Variant[] = [];
    for (const property of properties) {
      const { name } = property;
      const canMiss = isOptional(property);
      const isOwn = !isFromPackage(property) || (name === "children" && !isVoid);
      const isError = /error(s|_?message)?$/i.test(name);
      if (canMiss && ((SKIPPED.test(name) && !isError) || !isOwn)) continue;
      const type = this.checker.getNonNullableType(this.checker.getTypeOfSymbol(property));
      // Text in it is for the styles, a list of pupils is data.
      if (canMiss && name === "class" && [type, ...choicesOf(type)].some(({ flags }) => flags & ts.TypeFlags.String))
        continue;
      const value =
        type.flags & ts.TypeFlags.Never
          ? this.values.untyped(name)
          : this.values.value(type, rangeName(name, type, properties));
      if (value === undefined) continue;
      if (canMiss && isError && SKIPPED.test(name)) {
        errors.push([name, value]);
        continue;
      }
      const isSet = !canMiss || this.isWorthSetting(name, type);
      if (!canMiss) required.push([name, value]);
      if (isSet) full.push([name, value]);
      // Its own default may be why it shows nothing.
      if (isSet || !(isBoolean(type) || isChoice(choicesOf(type))))
        others.push([
          name,
          this.values.other(() => this.values.value(type, rangeName(name, type, properties))) ?? value,
        ]);
      if (isSet && canMiss && this.code.hidesTheRest(name)) variants.push({ name, label: "none", value: "undefined" });
      if (isFromPackage(property)) continue;
      variants.push(...this.variantsOf(name, type, isSet ? value : undefined));
    }
    return { required, full, errors, others, variants };
  }

  /** An optional prop that is no mere switch and that the component has no value of its own for. */
  private isWorthSetting(name: string, type: ts.Type): boolean {
    if (this.known && !this.known.includes(name)) return false;
    const isSwitch = isBoolean(type) || isChoice(choicesOf(type));
    return OPEN.test(name) || !(isSwitch || this.code.hasDefault(name, this.checker.isArrayType(type), this.checker));
  }

  /** Other values than the one that is `set`. */
  private variantsOf(name: string, type: ts.Type, set?: string): Variant[] {
    if (isBoolean(type)) return OPEN.test(name) ? [] : [{ name, label: "true", value: "true" }];
    const options = choicesOf(type);
    return options.slice(0, MAX_MEMBERS).flatMap((option) => {
      const value = this.values.value(option, name);
      const label = isChoice(options) ? value : this.labelOf(option, options);
      return label && value && value !== set ? [{ name, label, value }] : [];
    });
  }

  /** `kind=link` for the first member of `{ kind: "link"; … } | { kind: "button"; … }`. */
  private labelOf(member: ts.Type, members: ts.Type[]): string | undefined {
    for (const { name } of member.getProperties()) {
      const kinds = members.map((one) => {
        const property = one.getProperty(name);
        return property && this.checker.getTypeOfSymbol(property);
      });
      const own = kinds[members.indexOf(member)];
      const isTag = kinds.every((kind) => kind && kind.flags & ts.TypeFlags.Literal);
      if (own && isTag && new Set(kinds).size === kinds.length)
        return `${name}=${this.checker.typeToString(own)}`.replaceAll('"', "");
    }
  }
}

const isBoolean = (type: ts.Type) => !!(type.flags & ts.TypeFlags.BooleanLike);
const choicesOf = (type: ts.Type) => (type.isUnion() && !isBoolean(type) ? type.types : []);
const isChoice = (options: ts.Type[]) => options.length > 0 && options.every((option) => option.isLiteral());
