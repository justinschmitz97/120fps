import path from "node:path";
import ts = require("typescript");
import { contentOf } from "./files.js";
import { mappedPaths } from "./project.js";
import { NothingToMeasure } from "./types.js";
import { PROPS } from "./frameworks/facts.js";

export interface AngularComponent {
  /** Which export it is. */
  exportName: string;
  /** What the module that declares it calls it. */
  name: string;
  node: ts.ClassDeclaration;
  isExported: boolean;
  template: { file: string; text: string; line: number };
}

const simplified = (name: string) => name.toLowerCase().replace(/[^a-z0-9]|component$/g, "");
const decoratorOf = (node: ts.HasDecorators, name: string) =>
  ts
    .getDecorators(node)
    ?.map(({ expression }) => expression)
    .filter(ts.isCallExpression)
    .find(({ expression }) => expression.getText() === name);
export const field = (object: ts.Expression | undefined, name: string) =>
  object && ts.isObjectLiteralExpression(object)
    ? object.properties.filter(ts.isPropertyAssignment).find((one) => one.name.getText() === name)?.initializer
    : undefined;
const textOf = (node?: ts.Node) => (node && ts.isStringLiteralLike(node) ? node.text : undefined);

type Read = (file: string) => string | undefined;

export function componentsIn(file: string, source: string, read: Read = contentOf): AngularComponent[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  return tree.statements.filter(ts.isClassDeclaration).flatMap((node) => {
    const [options] = decoratorOf(node, "Component")?.arguments ?? [];
    const { name: { text: name = "default" } = {} } = node;
    const has = (kind: ts.SyntaxKind) => node.modifiers?.some((one) => one.kind === kind);
    const isDefault = has(ts.SyntaxKind.DefaultKeyword);
    const isListed = new RegExp(`\\bexport\\s*\\{[^}]*\\b${name}\\b`).test(source);
    if (!options) return [];
    const isExported = has(ts.SyntaxKind.ExportKeyword) || isListed;
    const [inline, url] = ["template", "templateUrl"].map((name) => field(options, name));
    const from = path.resolve(path.dirname(file), textOf(url) ?? "");
    const line = inline ? tree.getLineAndCharacterOfPosition(inline.getStart()).line : 0;
    const template = url ? { file: from, text: read(from) ?? "", line } : { file, text: textOf(inline) ?? "", line };
    return [{ exportName: isDefault ? "default" : name, name, node, isExported, template }];
  });
}

/** The component to measure: the one asked for, else the one with the name of the file. */
export function componentIn(file: string, source: string, requested?: string): AngularComponent {
  const base = path.basename(file);
  const every = componentsIn(file, source);
  const all = every.filter(({ isExported }) => isExported);
  const [stem = ""] = base.split(".");
  const component = requested
    ? all.find(({ name, exportName }) => [name, exportName].includes(requested))
    : (all.find(({ name }) => simplified(name) === simplified(stem)) ?? all[0]);
  if (component) return component;
  const names = all.map(({ name }) => name).join(", ");
  throw new NothingToMeasure(
    requested && names
      ? `${base} has no component "${requested}". It exports: ${names}`
      : every.length
        ? `${base} does not export its component. Put export before the class, or measure a component that uses it.`
        : `${base} exports no component. Measure a component that uses it.`,
  );
}

/** Those of the class and of the ones it extends, as far as they are the project's own. */
function membersOf(node: ts.ClassDeclaration, file: string): ts.ClassElement[] {
  const parent = node.heritageClauses?.find(({ token }) => token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
  const name = parent?.expression.getText() ?? "";
  if (!/^\w+$/.test(name)) return [...node.members];
  const { statements } = node.getSourceFile();
  const from = statements
    .filter(ts.isImportDeclaration)
    .find(({ importClause }) => new RegExp(`\\b${name}\\b`).test(importClause?.getText() ?? ""));
  const specifier = textOf(from?.moduleSpecifier) ?? file.replace(/\.ts$/, "");
  const places =
    /^[@\w]/.test(specifier) && from ? mappedPaths(specifier, file) : [path.resolve(path.dirname(file), specifier)];
  const other = places.flatMap((place) => [`${place}.ts`, `${place}/index.ts`]).find((one) => contentOf(one)) ?? file;
  const tree = ts.createSourceFile(other, contentOf(other) ?? "", ts.ScriptTarget.Latest, true);
  const [, original = name] = new RegExp(`(\\w+) as ${name}\\b`).exec(from?.importClause?.getText() ?? "") ?? [];
  const base = tree.statements.filter(ts.isClassDeclaration).find((one) => one.name?.text === original);
  const own = new Set(node.members.map((one) => one.name?.getText()));
  const inherited = base ? membersOf(base, other).filter((one) => !own.has(one.name?.getText())) : [];
  return [...node.members, ...inherited];
}

const itemsOf = (list?: ts.Expression): ts.Expression[] =>
  list && ts.isArrayLiteralExpression(list) ? [...list.elements] : [];

/** `inputs: ["size", "tone: color", { name: "size", alias: "width" }]` */
const listedIn = (options?: ts.Expression) =>
  itemsOf(field(options, "inputs")).map((one) => {
    const [name = "", alias = name] = (textOf(one) ?? "").split(":").map((part) => part.trim());
    return {
      name: textOf(field(one, "name")) ?? name,
      alias: textOf(field(one, "alias")) ?? textOf(field(one, "name")) ?? alias,
    };
  });

/** Its inputs as the props of a function, whose body says what the class and the template do with them. */
export function inputsAsProps(file: string, source: string, { name, node, template }: AngularComponent): string {
  const component = `${name}${node.typeParameters ? `<${node.typeParameters.map(() => "any").join()}>` : ""}`;
  const members = membersOf(node, file);
  const options = decoratorOf(node, "Component")?.arguments[0];
  const listed = new Map(listedIn(options).map((one) => [one.name, one]));
  const own = members.flatMap((member) => {
    const name = textOf(member.name) ?? member.name?.getText();
    if (!name || !ts.canHaveDecorators(member)) return [];
    const decorator = decoratorOf(member, "Input");
    const value = ts.isPropertyDeclaration(member) ? member.initializer : undefined;
    const [, kind, required] =
      /^(input|model)\b(\.required)?/.exec(value && ts.isCallExpression(value) ? value.getText() : "") ?? [];
    const known = listed.get(name);
    if (!decorator && !kind && !known) return [];
    const call = kind ? (value as ts.CallExpression) : decorator;
    const options = call?.arguments[kind && !required ? 1 : 0];
    const alias = known?.alias ?? textOf(field(options, "alias")) ?? (kind ? undefined : textOf(options)) ?? name;
    const fallback = kind ? (required ? undefined : call?.arguments[0]) : value;
    // `@Input() user!: User` is what everybody writes for one that has to be there.
    const isRequired = kind
      ? !!required
      : field(options, "required")?.getText() === "true" ||
        (ts.isPropertyDeclaration(member) && !!member.exclamationToken);
    const type = `${component}["${name}"]`;
    return [{ name, alias, fallback: fallback?.getText(), isRequired, type: kind ? `__fps.In<${type}>` : type }];
  });
  // What it passes on to the directives on its own element.
  const passedOn = itemsOf(field(options, "hostDirectives")).flatMap((one) => {
    const type = (name: string) => `__fps.In<${field(one, "directive")?.getText()}["${name}"]>`;
    return listedIn(one).map(({ name, alias }) => ({
      name: alias,
      alias,
      fallback: undefined,
      isRequired: true,
      type: type(name),
    }));
  });
  const inputs = [...own, ...passedOn];
  const slot = /<ng-content\s*\/?>/.test(template.text);
  const bound = inputs.map(({ alias, name, fallback }) => {
    const key = /^\w+$/.test(alias) ? alias : JSON.stringify(alias);
    const local = key === name ? name : `${key}: ${name.replace(/\W/g, "_")}`;
    // An arrow function takes no `as` behind it.
    const value = fallback?.includes("=>") ? `(${fallback})` : fallback;
    return value === undefined ? local : `${local} = ${value} as any`;
  });
  const types = inputs.map(
    ({ alias, isRequired, type }) => `${JSON.stringify(alias)}${isRequired ? "" : "?"}: ${type};`,
  );
  const names = inputs.map(({ name }) => name).join("|");
  const body = `${members.map((one) => one.getText()).join("\n")}\n${template.text}`
    .replaceAll("*/", "* /")
    .replaceAll("this.", "");
  // An input that is a signal is read by calling it.
  const plain = names ? body.replace(new RegExp(`\\b(${names})\\(\\)`, "g"), "$1") : body;
  return `${source}
declare namespace __fps {
  type Snippet = () => void;
  type In<T> = T extends import("@angular/core").InputSignalWithTransform<infer R, infer W> ? (unknown extends W ? R : W) : T;
}
export function ${PROPS}({ ${bound.join(", ")} }: { ${types.join(" ")} ${slot ? "children: __fps.Snippet;" : ""} }) {
/* ${plain} */
}
`;
}
