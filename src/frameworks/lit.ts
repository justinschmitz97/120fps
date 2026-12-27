import path from "node:path";
import ts = require("typescript");
import { captured, contentOf } from "../files.js";
import { functionAt } from "../locate.js";
import { compilerOptions } from "../program.js";
import { packageDirectory, readPackage } from "../packages.js";
import { functionNode, lineOf, loopsAround, nodesIn, parse, parseText } from "../syntax.js";
import { UserError, type Project } from "../types.js";
import { LIT, PROPS } from "./facts.js";
import type { Framework } from "./index.js";

/** Every element has these, and they say nothing about what it shows; and what starts with `_` is its own state. */
const NOT_GIVEN = /^(_.*|id|dir|lang|slot|title|hidden|tabIndex|accessKey)$/;

export const lit: Framework = {
  ...LIT,
  id: "lit",
  name: "Lit",
  packages: ["lit", "lit-element", "lit-html", "@lit/reactive-element"],
  oldest: 2,
  mounts: /\brender\(\s*html`/,
  layouts: [],
  // Decorators of the standard, which no browser knows, and which stay as they are for "esnext".
  config: { oxc: { target: "es2022" } },
  imports: `import * as lit from "lit";`,
  given: () => "lit",
  /** Version 2 of lit-element is what Lit was before it had that name, and the others are parts of it. */
  checkVersion(root, dependencies) {
    const versionOf = (name: string) => {
      const directory = packageDirectory(name, root);
      return directory ? readPackage(directory).version : dependencies[name];
    };
    const [whole, ...parts] = lit.packages;
    const part = parts.find((name) => name in dependencies) ?? parts.find(versionOf);
    if (part && !versionOf(whole!))
      throw new UserError(`This project has ${part} ${versionOf(part)}, but not lit. 120fps needs Lit 2.`);
  },
  propsOf(file, source, project, requested) {
    const tree = parseText(file, source);
    const scope = { file, tree, project };
    const found = pickElement(elementsOf(tree), path.basename(file), requested) ?? importedElement(scope, requested);
    return found && { code: `${source}\n${propsFunction(found, scope)}`, exportName: found.exportName };
  },
  h: `import { html } from "lit";\nconst h = (_: string, __: null, text: string) => html\`<span>\${text}</span>\`;`,
  known: [],
  arrange: ({ shells, providers, data }) => [...shells, ...providers, ...data],
  kinds: [
    [/^(firstUpdated|updated)$/, "effect"],
    [/^(constructor|connectedCallback)$/, "setup"],
    [/^(willUpdate|update|shouldUpdate)$/, "computed"],
  ],
  updates: /^[ \t]*(?:async )?(?:shouldUpdate|willUpdate|firstUpdated|updated)\(/gm,
  advise(stage, { at, name, hook }) {
    // Chrome calls the constructor of Card "Card.Card".
    if (hook === "setup" || /^(\w+)\.\1$/.test(name))
      return "It runs before the element shows: move what is the same for every one to a module of its own, and what can wait into firstUpdated().";
    if (hook === "computed" && !/\.has\(/.test(functionAt(stage, at, name)))
      return `It runs before every update: do this only when what it reads has changed, ${WHEN_CHANGED}.`;
    if (name.endsWith(".render"))
      return `render() runs again for every change of any property: do this in willUpdate(), only ${WHEN_CHANGED}, and keep the result in a field.`;
  },
  findRow: (bundle, tag) =>
    bundle.files
      .flatMap((file) => templatesIn(parse(bundle, file)))
      .filter((one) => new RegExp(`^\\W*<${tag}(?![\\w-])`).test(one.template.getText()) && loopsAround(one).length)
      .map((one) => ({ at: placeOf(one) }))[0],
  adviseWaste({ bundle }, tag, keys, [owner]) {
    const scope = owner?.at && functionNode(bundle, owner.at);
    const passed = keys.map((key) => ({ key, value: scope && valuePassed(scope, tag, key) }));
    const fixes = passed.map(({ key, value }) => {
      const isInLoop = value && loopsAround(value.parent).length > 0;
      if (value && isFunctionLike(value))
        return `Keep one function for \`${key}\` in a field of the class${isInLoop ? `, and have <${tag}> call it with its own item` : ""}.${passAlong(value, tag)}`;
      const orParts = isInLoop ? ", or pass what is in it one by one, as Lit skips equal texts and numbers" : "";
      return `Keep \`${key}\` the same between updates: in a constant of the module, or a field that willUpdate() sets when what it reads has changed${orParts}.`;
    });
    const line = passed.find(({ value }) => value)?.value;
    return { by: owner?.name ?? "its parent", at: line ? placeOf(line) : owner?.at, fix: fixes.join(" ") };
  },
  words: {
    provide: (key, value) => `const contexts = new Map([[${key}, ${value}]])`,
    register: (tag) => `const setup = () => import("FILL_IN"); with the file that defines <${tag}>`,
    update: "full render",
    memo: "field that willUpdate() sets when its input has changed",
    cleanup: "In disconnectedCallback(), or hostDisconnected() of a controller,",
    lazy: "import(), until which its tag stays empty",
    once: (name) =>
      `render() calls ${name} for every change of any property: call it in willUpdate(), only ${WHEN_CHANGED}, and keep the result in a field.`,
  },
};

/** Before the first update only what somebody has set counts as changed. */
const WHEN_CHANGED = `if (!this.hasUpdated || changed.has("…"))`;

/** One function for good hides from the element that calls it what the function reads has changed. */
function passAlong(value: ts.Node, tag: string): string {
  const reads = [...new Set(captured(value.getText(), /\bthis\.(\w+)\b(?!\(|\s*=[^=])/g))].map((name) => `\`${name}\``);
  return reads.length
    ? ` If <${tag}> calls it to render, also pass it ${reads.join(" and ")}, or it does not see when that changes.`
    : "";
}

const placeOf = (node: ts.Node) => ({ file: node.getSourceFile().fileName, line: lineOf(node) });
const isFunctionLike = (node: ts.Node) => ts.isArrowFunction(node) || ts.isFunctionExpression(node);

const templatesIn = (scope: ts.Node) =>
  nodesIn(scope, ts.isTaggedTemplateExpression).filter(({ tag }) => /^(html|svg)$/.test(tag.getText()));

/** What a template in there gives the property `key` of `<tag>`. */
function valuePassed(scope: ts.Node, tag: string, key: string): ts.Expression | undefined {
  const place = new RegExp(`<${tag}\\s[^<]*\\.${key}=["']?$`);
  return templatesIn(scope).flatMap(({ template }) => {
    if (!ts.isTemplateExpression(template)) return [];
    let written = template.head.text;
    return template.templateSpans.flatMap(({ expression, literal }) => {
      const isIt = place.test(written);
      written += literal.text;
      return isIt ? expression : [];
    });
  })[0];
}

interface Found {
  node: ts.ClassLikeDeclaration;
  /** Of its file, when that is another one. */
  scope?: Scope;
  /** What the file calls it. */
  name: string;
  exportName: string;
  tag?: string;
  isExported: boolean;
}

/** Where names are looked up. */
interface Scope {
  file: string;
  tree: ts.SourceFile;
  project: Project;
}

const plain = (name: string) => name.replace(/\W|_/g, "").toLowerCase();

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some((one) => one.kind === kind);

/** The classes of a file that are custom elements, by what they are exported as, else by their tag. */
function elementsOf(tree: ts.SourceFile): Found[] {
  const text = tree.text;
  return nodesIn(tree, ts.isClassLike).flatMap((node) => {
    const holder = ts.isClassDeclaration(node) ? node : ts.findAncestor(node, ts.isVariableDeclaration);
    const statement = ts.findAncestor(node, (one) => one.parent === tree);
    // One inside of a function is a mixin, and not an element yet.
    const extended = node.heritageClauses?.find(({ token }) => token === ts.SyntaxKind.ExtendsKeyword)?.getText() ?? "";
    if (hasModifier(node, ts.SyntaxKind.AbstractKeyword) || ts.findAncestor(node, ts.isFunctionLike)) return [];
    if (!extended || /^extends\s+\w*(Event|Error|Controller)\b/.test(extended)) return [];
    const name = (holder?.name ?? node.name)?.getText() ?? "";
    const has = (kind: ts.SyntaxKind) => !!statement && hasModifier(statement, kind);
    const list = text.match(new RegExp(`\\bexport\\s*\\{[^}]*?\\b${name}\\b(?:\\s+as\\s+(\\w+))?`));
    const isDefault = has(ts.SyntaxKind.DefaultKeyword) || new RegExp(`\\bexport\\s+default\\s+${name}\\b`).test(text);
    const isExported = isDefault || !!list || has(ts.SyntaxKind.ExportKeyword);
    const [written = ""] = [
      ...captured(node.getFullText(), /@customElement\(\s*(["'`]?[\w-]+)/g),
      ...captured(text, new RegExp(`\\bcustomElements\\.define\\(\\s*(["'\`]?[\\w-]+)["'\`]?,\\s*${name}\\b`, "g")),
    ];
    // Some keep the tag in a constant.
    const constant = new RegExp(`\\bconst\\s+${written}\\s*=\\s*["'\`]([\\w-]+)`);
    const tag = /^\w/.test(written) ? text.match(constant)?.[1] : written.slice(1) || undefined;
    const exportName = isDefault ? "default" : isExported ? (list?.[1] ?? name) : tag;
    return exportName ? [{ node, name, exportName, tag, isExported }] : [];
  });
}

/** The one that is asked for, by its class or its tag, else the default export, the one called like the file, the first exported one. */
function pickElement(all: Found[], base: string, requested?: string): Found | undefined {
  const stem = plain(base.replace(/\..*$/, ""));
  const nameLike = ({ name, tag = "" }: Found) => [name, tag].map(plain).filter((one) => one.endsWith(stem));
  const called = all.filter((one) => nameLike(one).length);
  const [closest] = called.toSorted((a, b) => nameLike(a)[0]!.length - nameLike(b)[0]!.length);
  if (requested) return all.find(({ name, exportName, tag }) => [exportName, name, tag].includes(requested));
  return (
    all.find(({ exportName }) => exportName === "default") ??
    closest ??
    all.find(({ isExported, tag }) => isExported && tag) ??
    all.find(({ isExported }) => isExported) ??
    all[0]
  );
}

/** Some libraries only define in this file what another one holds: `Button.define("my-button")`. */
function importedElement(scope: Scope, requested?: string): Found | undefined {
  const { text } = scope.tree;
  const [, given = "", tagged = ""] = text.match(/\bcustomElements\.define\(\s*["'`]([\w-]+)["'`],\s*(\w+)/) ?? [];
  const [, name = tagged, tag = given] = text.match(/\b(?!customElements)(\w+)\.define\(\s*["'`]([\w-]+)/) ?? [];
  const [found] = classesBehind(name, scope);
  if (!found || !tag || (requested && ![name, tag].includes(requested))) return;
  return { ...found, name, exportName: tag, tag, isExported: false };
}

interface Property {
  name: string;
  /** Undefined when only the class knows. */
  type?: string;
  isOptional: boolean;
  initial?: string;
}

/** The element as a function `PROPS` that takes its reactive properties, with its own code as the body, and what its slots get as `children`. */
function propsFunction({ node, name, scope: own }: Found, scope: Scope): string {
  const parts = lineageOf(node, own ?? scope);
  const properties = new Map<string, Property>();
  // What a class says itself goes over what it inherits.
  for (const part of parts.toReversed()) {
    for (const { type, ...one } of propertiesOf(part)) {
      // What another file writes may use names that only it knows.
      const isKnown = part.getSourceFile() === scope.tree || !isTyped(part);
      properties.set(one.name, { ...properties.get(one.name), ...one, type: isKnown ? type : undefined });
    }
    for (const { left, right } of assignedIn(part)) {
      const known = properties.get(left.getText().replace("this.", ""));
      if (known) properties.set(known.name, { ...known, isOptional: true, initial: right.getText() });
    }
  }
  const code = parts.map((part) => part.getText()).join("\n");
  const typeOf = (key: string) => (name ? `${name}["${key}"]` : "any");
  const fields = [
    ...settersOf(parts).map((method) => `${method}: ${name ? `Parameters<${typeOf(method)}>[0]` : "any"};`),
    ...[...properties.values()].map(
      ({ name: key, type = typeOf(key), isOptional }) => `${key}${isOptional ? "?" : ""}: ${type};`,
    ),
  ];
  const slots = [
    ...new Set(captured(code.replace(/<slot(?=[\s>])(?!(?:=>|[^>])*\sname=)/g, '<slot name="default"'), EMPTY_SLOT)),
  ];
  // Of a class that extends one of a package nobody sees the slots, and most have one.
  const isOfPackage = !parts.some((part) =>
    /\b(Lit|Reactive|HTML)Element\b/.test(part.heritageClauses?.[0]?.getText() ?? ""),
  );
  if (isOfPackage && !slots.includes("default")) slots.push("default");
  if (slots.length) fields.push(`children?: { ${slots.map((slot) => `"${slot}": "Text";`).join(" ")} };`);
  const names = [...properties.keys()].join("|") || "$^";
  const defaults = [...properties.values()].flatMap(({ name, initial }) => (initial ? [`${name} = ${initial}`] : []));
  const body = parts.flatMap(({ members }) =>
    members.map((one) => one.getText().replace(new RegExp(`\\bthis\\.(?=(${names})\\b)`, "g"), "")),
  );
  return `export function ${PROPS}({ ${defaults.join(", ")} }: { ${fields.join(" ")} }) { class Code__ { ${body.join("\n")} } }`;
}

/** `setConfig(config)` of the cards of Home Assistant and the like: without the field that it sets, `render()` returns nothing. */
function settersOf(parts: ts.ClassLikeDeclaration[]): string[] {
  const methods = parts.flatMap(({ members }) => members.filter(ts.isMethodDeclaration));
  const renders = methods.filter(({ name }) => name.getText() === "render").map((one) => one.getText());
  const setters = methods.filter(({ name, parameters, body }) => {
    const fields = captured(body?.getText() ?? "", /\bthis\.(\w+) = /g);
    const isMissed = fields.some((field) =>
      new RegExp(`!this\\.${field}\\b|\\bthis\\.${field} \\?`).test(renders.join("\n")),
    );
    return /^set[A-Z]/.test(name.getText()) && parameters.length === 1 && isMissed;
  });
  return [...new Set(setters.map(({ name }) => name.getText()))];
}

/** What a slot shows by default is known to work. */
const EMPTY_SLOT = /<slot\s(?:=>|[^>])*?\bname=["']?([\w-]+)["']?(?:=>|[^>])*>\s*<\/slot>/g;

/** The class, then those of the project it extends and the mixins around them. */
function lineageOf(node: ts.ClassLikeDeclaration, scope: Scope, seen = new Set<ts.Node>()): ts.ClassLikeDeclaration[] {
  if (seen.has(node)) return [];
  seen.add(node);
  const extended = node.heritageClauses?.find(({ token }) => token === ts.SyntaxKind.ExtendsKeyword);
  const names = extended ? nodesIn(extended, ts.isIdentifier).map(({ text }) => text) : [];
  const above = names.flatMap((name) => classesBehind(name, scope));
  return [node, ...above.flatMap((one) => lineageOf(one.node, one.scope, seen))];
}

/** The class with this name, or those that a function with this name makes, in this file or the one it comes from. */
function classesBehind(
  name: string,
  scope: Scope,
  seen = new Set<string>(),
): { node: ts.ClassLikeDeclaration; scope: Scope }[] {
  const { file, tree, project } = scope;
  // Files that import from the index which also exports them lead back to where it began.
  if (seen.has(`${file} ${name}`)) return [];
  seen.add(`${file} ${name}`);
  const isDefault = (node: ts.Node) => ts.isExportAssignment(node) || hasModifier(node, ts.SyntaxKind.DefaultKeyword);
  const isDeclared = (node: ts.Statement) =>
    ts.isVariableStatement(node)
      ? node.declarationList.declarations.some((one) => one.name.getText() === name)
      : (node as ts.DeclarationStatement).name?.getText() === name || (name === "default" && isDefault(node));
  const own = tree.statements.filter((node) => !ts.isInterfaceDeclaration(node) && isDeclared(node));
  const classes = own.flatMap((statement) => nodesIn(statement, ts.isClassLike));
  if (classes.length) return classes.map((node) => ({ node, scope }));
  // `const Base = Sized(LitElement)` and `export default Base`.
  const named = own.flatMap((statement) => nodesIn(statement, ts.isIdentifier)).filter(({ text }) => text !== name);
  const behind = named.flatMap(({ text }) => classesBehind(text, scope, seen));
  if (behind.length) return behind;
  for (const statement of tree.statements) {
    const exported =
      ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement) ? nameFrom(statement, name) : undefined;
    if (!exported) continue;
    const from = (statement as ts.ImportDeclaration | ts.ExportDeclaration).moduleSpecifier as ts.StringLiteral;
    if (!from) {
      const found = exported === name ? [] : classesBehind(exported, scope, seen);
      if (found.length) return found;
      continue;
    }
    const options = compilerOptions(file, project);
    const { resolvedModule } = ts.resolveModuleName(from.text, file, options, ts.sys);
    const target = resolvedModule?.resolvedFileName;
    if (!target || resolvedModule.isExternalLibraryImport || target.endsWith(".d.ts")) continue;
    const next = { file: target, tree: parseText(target, contentOf(target) ?? ""), project };
    const found = classesBehind(exported, next, seen);
    if (found.length) return found;
  }
  return [];
}

/** What the other file calls it, when this statement brings it. */
function nameFrom(statement: ts.ImportDeclaration | ts.ExportDeclaration, name: string): string | undefined {
  const isImport = ts.isImportDeclaration(statement);
  if (isImport && statement.importClause?.name?.text === name) return "default";
  const named = isImport ? statement.importClause?.namedBindings : statement.exportClause;
  if (!named) return isImport ? undefined : name;
  if (!ts.isNamedImports(named) && !ts.isNamedExports(named)) return;
  const elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[] = named.elements;
  const found = elements.find((one) => one.name.text === name);
  return found && (found.propertyName ?? found.name).text;
}

const isTyped = (node: ts.Node) => /\.tsx?$/.test(node.getSourceFile().fileName);
const TYPES: Record<string, string> = { String: "string", Number: "number", Boolean: "boolean", Array: "any[]" };

/** What the constructor sets in any case. */
const assignedIn = (node: ts.ClassLikeDeclaration): ts.BinaryExpression[] =>
  (node.members.find(ts.isConstructorDeclaration)?.body?.statements ?? [])
    .flatMap((one) => (ts.isExpressionStatement(one) && ts.isBinaryExpression(one.expression) ? one.expression : []))
    .filter(
      ({ left, operatorToken: { kind } }) => /^this\.\w+$/.test(left.getText()) && kind === ts.SyntaxKind.EqualsToken,
    );

/** From `@property()` and `static properties`, with what the field sets. */
function propertiesOf(node: ts.ClassLikeDeclaration): Property[] {
  const own = node.members.flatMap((member): Property[] => {
    const decorators = ts.canHaveDecorators(member) ? (ts.getDecorators(member) ?? []) : [];
    const called = decorators.map(({ expression }) => expression.getText());
    const name = member.name?.getText() ?? "";
    const isHidden = ts.canHaveModifiers(member) && ts.getModifiers(member)?.some(({ kind }) => HIDDEN.includes(kind));
    if (!called.some((text) => /^property\b/.test(text)) || called.some((text) => /^consume\b/.test(text))) return [];
    // Only the element itself changes one without a setter.
    const isSet =
      !ts.isGetAccessor(member) || node.members.some((one) => ts.isSetAccessor(one) && one.name.getText() === name);
    if (!isSet || isHidden || /\bstate:\s*true/.test(called.join())) return [];
    const field = member as ts.PropertyDeclaration;
    const type = field.type ?? ts.getJSDocType(field);
    const optional = !!field.questionToken || /\b(undefined|null)\b/.test(type?.getText() ?? "");
    const [, converter = ""] = called.join().match(/\btype:\s*(\w+)/) ?? [];
    const initial = field.initializer?.getText();
    return [
      {
        name,
        type: type?.getText() ?? (isTyped(node) ? undefined : (TYPES[converter] ?? "any")),
        isOptional: optional || !!initial || !isTyped(node),
        initial,
      },
    ];
  });
  return [...declaredIn(node), ...own].filter(({ name }) => !NOT_GIVEN.test(name));
}

const HIDDEN = [ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword, ts.SyntaxKind.StaticKeyword];

/** `static properties = { … }` or `static get properties() { return { … } }`; the constructor may say their type. */
function declaredIn(node: ts.ClassLikeDeclaration): Property[] {
  const holder = node.members.find((one) => one.name?.getText() === "properties");
  const [options] = holder ? nodesIn(holder, ts.isObjectLiteralExpression) : [];
  return (options?.properties ?? []).flatMap((one): Property[] => {
    const name = one.name?.getText() ?? "";
    const text = one.getText();
    if (!ts.isPropertyAssignment(one) || /\bstate:\s*true/.test(text)) return [];
    const [, converter = ""] = text.match(/\btype:\s*(\w+)/) ?? [];
    const field = node.members.find((member) => member.name?.getText() === name) as ts.PropertyDeclaration | undefined;
    const set = assignedIn(node).find(({ left }) => left.getText() === `this.${name}`);
    const type = field?.type ?? ts.getJSDocType(one) ?? (set && ts.getJSDocType(set.parent));
    const initial = field?.initializer?.getText();
    return [
      { name, type: type?.getText() ?? TYPES[converter] ?? "any", isOptional: !field?.exclamationToken, initial },
    ];
  });
}
