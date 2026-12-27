import path from "node:path";
import ts = require("typescript");
import { contentOf } from "./files.js";
import { NothingToMeasure } from "./types.js";
import { PROPS } from "./frameworks/facts.js";

export interface AngularComponent {
  /** Which export it is. */
  exportName: string;
  /** What the module that declares it calls it. */
  name: string;
  node: ts.ClassDeclaration;
  isStandalone?: boolean;
  template: { file: string; text: string; line: number };
}

const simplified = (name: string) => name.toLowerCase().replace(/[^a-z0-9]|component$/g, "");
const decoratorOf = (node: ts.HasDecorators, name: string) =>
  ts
    .getDecorators(node)
    ?.map(({ expression }) => expression)
    .filter(ts.isCallExpression)
    .find(({ expression }) => expression.getText() === name);
const field = (object: ts.Expression | undefined, name: string) =>
  object && ts.isObjectLiteralExpression(object)
    ? object.properties.filter(ts.isPropertyAssignment).find((one) => one.name.getText() === name)?.initializer
    : undefined;
const textOf = (node?: ts.Expression) => (node && ts.isStringLiteralLike(node) ? node.text : undefined);

/** The component to measure: the one asked for, else the one with the name of the file. */
export function componentIn(
  file: string,
  source: string,
  requested?: string,
  read: (file: string) => string | undefined = contentOf,
): AngularComponent {
  const base = path.basename(file);
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const all = tree.statements.filter(ts.isClassDeclaration).flatMap((node) => {
    const [options] = decoratorOf(node, "Component")?.arguments ?? [];
    const { name: { text: name = "default" } = {} } = node;
    const has = (kind: ts.SyntaxKind) => node.modifiers?.some((one) => one.kind === kind);
    const isDefault = has(ts.SyntaxKind.DefaultKeyword);
    const isListed = new RegExp(`\\bexport\\s*\\{[^}]*\\b${name}\\b`).test(source);
    if (!options || !(has(ts.SyntaxKind.ExportKeyword) || isListed)) return [];
    const standalone = field(options, "standalone")?.getText();
    const [inline, url] = ["template", "templateUrl"].map((name) => field(options, name));
    const from = path.resolve(path.dirname(file), textOf(url) ?? "");
    const line = inline ? tree.getLineAndCharacterOfPosition(inline.getStart()).line : 0;
    const template = url ? { file: from, text: read(from) ?? "", line } : { file, text: textOf(inline) ?? "", line };
    return [{ exportName: isDefault ? "default" : name, name, node, isStandalone: standalone === "true", template }];
  });
  const [stem = ""] = base.split(".");
  const component = requested
    ? all.find(({ name, exportName }) => [name, exportName].includes(requested))
    : (all.find(({ name }) => simplified(name) === simplified(stem)) ?? all[0]);
  if (component) return component;
  if (requested && all.length)
    throw new NothingToMeasure(
      `${base} has no component "${requested}". It exports: ${all.map(({ name }) => name).join(", ")}`,
    );
  throw new NothingToMeasure(
    /@Component\(/.test(source)
      ? `${base} does not export its component. Put export before the class, or measure a component that uses it.`
      : `${base} exports no component. Measure a component that uses it.`,
  );
}

/** Its inputs as the props of a function, whose body says what the class and the template do with them. */
export function inputsAsProps(source: string, { name, node, template }: AngularComponent): string {
  const parameters = node.typeParameters ? `<${node.typeParameters.map(() => "any").join()}>` : "";
  const inputs = node.members.flatMap((member) => {
    const name = member.name?.getText();
    if (!name || !ts.canHaveDecorators(member)) return [];
    const decorator = decoratorOf(member, "Input");
    const value = ts.isPropertyDeclaration(member) ? member.initializer : undefined;
    const [, kind, required] = /^(input|model)\b(\.required)?/.exec(value?.getText() ?? "") ?? [];
    if (!decorator && !kind) return [];
    const call = kind ? (value as ts.CallExpression) : decorator;
    const options = call?.arguments[kind && !required ? 1 : 0];
    const alias = textOf(field(options, "alias")) ?? (kind ? undefined : textOf(options)) ?? name;
    const fallback = kind ? (required ? undefined : call?.arguments[0]) : value;
    // `@Input() user!: User` is what everybody writes for one that has to be there.
    const isRequired = kind
      ? !!required
      : field(options, "required")?.getText() === "true" ||
        (ts.isPropertyDeclaration(member) && !!member.exclamationToken);
    return [{ name, alias, fallback: fallback?.getText(), isRequired }];
  });
  const slot = /<ng-content\s*\/?>/.test(template.text);
  const bound = inputs.map(({ alias, name, fallback }) => {
    const key = /^\w+$/.test(alias) ? alias : JSON.stringify(alias);
    const local = key === name ? name : `${key}: ${name}`;
    return fallback === undefined ? local : `${local} = ${fallback} as any`;
  });
  const types = inputs.map(
    ({ alias, name: input, isRequired }) =>
      `${JSON.stringify(alias)}${isRequired ? "" : "?"}: __fps.In<${name}${parameters}["${input}"]>;`,
  );
  const names = inputs.map(({ name }) => name).join("|");
  const body = `${node.members.map((one) => one.getText()).join("\n")}\n${template.text}`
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
