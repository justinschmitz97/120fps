import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { declarationsFor, SYNTAX_ONLY } from "./app-shell.js";
import { captured, contentOf, pathIn, RUNTIME, quotedPath as quoted, sourceFiles } from "./files.js";
import { valueOf } from "./made-up-data.js";
import { checkedProgram, compilerOptions } from "./program.js";
import { ownParts, SCRIPT } from "./svelte-props.js";
import { nodesIn } from "./syntax.js";
import type { BundleInput, Project, Provider } from "./types.js";

const VALUE = String.raw`"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\}`;
/** Where the content goes. */
const PLACE = /\{@render\s+children\b|<slot\b/;
const TAG = new RegExp(String.raw`<(/?)([A-Z][\w.]*)((?:[^>"'{]|${VALUE})*?)(/?)>|${PLACE.source}`, "g");
const ATTRIBUTE = new RegExp(String.raw`\s(?:([\w-]+)=(${VALUE})|\{(\w+)\}|[\w-]+(?=\s|$))`, "g");
const STYLE = /<style\b[^>]*>[^]*?<\/style>/g;
/** By their names, functions of a library that give something to all components inside. */
const PROVIDES = /(?:^|\.)(set\w*(Context|Ctx)|provide[A-Z]\w*|init\w*(Context|I18n|Locale))$/;
const RUNES = "declare const $state: any, $derived: any;";
const DATA = "const data = page120fps.data;";

/** What `+layout.svelte` or `App.svelte` puts around its pages, as a component without the page: providers, calls of `setContext`, global styles. */
export function svelteWrapper(file: string, project: Project): string | undefined {
  const source = ownParts(readFileSync(file, "utf8"));
  const given = /^[ \t]*((?:let|const)\s*\{[^]*?\bdata\b[^]*?\}[^;\n]*= *\$props\(\)|export let data\b[^;\n]*);?/m;
  const script = [...source.matchAll(SCRIPT)].map(([, , code = ""]) => code.replace(given, () => DATA)).join("\n");
  const globals = (source.match(STYLE) ?? []).filter((style) => /:global\b|^<style[^>]*\sglobal\b/.test(style));
  const tags = providersIn(source.replace(SCRIPT, "").replace(STYLE, ""));
  const parts = tags.flatMap(({ name, attributes }) => [
    { text: `<${name}`, code: name.replace(/\..*/, "") },
    ...[...attributes.matchAll(ATTRIBUTE)].map(([text, , value = "0", short]) => ({
      text,
      code: short ?? codeIn(value),
    })),
    { text: ">", code: "0" },
  ]);
  // Behind the script, so that the names in the markup mean what they mean there.
  const { tree, checker } = parse(
    [RUNES, `import { page as page120fps } from "$app/state";`, script, ...parts.map(({ code }) => `;(${code});`)].join(
      "\n",
    ),
  );
  const all = tree.statements.filter((one) => !ts.isEmptyStatement(one));
  const scope = all.slice(0, all.length - parts.length);
  const isUsable = (node: ts.Node) => !!declarationsFor([node], scope, checker);
  const own = functionsWithContext(project.root);
  const calls = scope.filter((one) => {
    const [call] =
      ts.isExpressionStatement(one) || ts.isVariableStatement(one) ? nodesIn(one, ts.isCallExpression) : [];
    const name = call?.expression.getText() ?? "";
    return (PROVIDES.test(name) || own.has(name)) && isUsable(one);
  });
  // What the app's own state decides stays at its default.
  const kept = parts.flatMap(({ text }, index) => {
    const node = all[scope.length + index] as ts.Statement;
    // A client or a theme cannot be made up.
    return isUsable(node) && !/\bdata\b/.test(node.getText()) ? { text, node } : [];
  });
  const opened = kept.map(({ text }) => text).join("");
  if (opened.split("<").length <= tags.length) return;
  if (!tags.length && !calls.length && !globals.length) return;
  const needed = declarationsFor([...kept.map(({ node }) => node), ...calls], scope, checker) ?? [];
  const lines = scope
    .filter((one) => needed.includes(one) || calls.includes(one))
    .map((one) => attempted(one, path.basename(file)));
  const closed = tags.map(({ name }) => `</${name}>`).reverse();
  return `<svelte:options runes={true} />
<script lang="ts">
${lines.map((line) => (line === DATA ? loadedBy(file, project) : line.replace(RUNES, ""))).join("\n")}
let { children: inside120fps } = $props();
</script>
${opened}{@render inside120fps()}${closed.join("")}
${globals.join("\n")}`;
}

/** One that fails with made-up data must not take the others with it. */
function attempted(statement: ts.Statement, file: string): string {
  const text = statement.getText();
  const [declared] = ts.isVariableStatement(statement) ? statement.declarationList.declarations : [];
  const isPlain = declared
    ? ts.isIdentifier(declared.name) && !!declared.initializer
    : ts.isExpressionStatement(statement);
  if (!isPlain || /\$(state|derived)\b/.test(text) || text.includes("page120fps")) return text;
  const failed = `${file}: ${text.replace(/\s+/g, " ").slice(0, 60)} failed, so what it gives is missing.`;
  // What follows from it says nothing more.
  const once = `__fps.notes.some((note) => note.startsWith(${JSON.stringify(`${file}: `)})) ||`;
  const run = declared ? `${declared.name.getText()} = ${declared.initializer?.getText()};` : text;
  return `${declared ? `let ${declared.name.getText()};\n` : ""}try { ${run} } catch (error) { ${once} __fps.notes.push(${JSON.stringify(failed)} + " " + error.message); }`;
}

const codeIn = (value: string) => (value.startsWith("{") ? value.slice(1, -1).replace(/^\s*\.\.\./, "") : "0");

/** What the `load` of the layout returns, by the types that SvelteKit writes for it, or else by the names that are read. */
function loadedBy(file: string, project: Project): string {
  // With a file of its own, since types that a `load` infers need all that its body imports.
  const { program, tree } = checkedProgram(
    `${file}.data.ts`,
    compilerOptions(file, project),
    project,
    `export declare const data: import("./$types").LayoutData;`,
  );
  const checker = program.getTypeChecker();
  const [data] = tree ? nodesIn(tree, ts.isVariableDeclaration) : [];
  const value = data && valueOf(checker.getTypeAtLocation(data), "data", checker, file);
  if (!value?.startsWith("{")) return DATA;
  return `import { anyData as any120fps } from ${quoted(path.join(RUNTIME, "values.js"))};\nconst data = ((any) => (${value}))(any120fps);`;
}

/** The project's functions that call `setContext`, like `createCartStore()`, and their files. */
function functionsWithContext(root: string): Map<string, string> {
  const found = sourceFiles("**/*.{ts,js}", root).flatMap((file) =>
    readFileSync(file, "utf8")
      .split(/^export (?=(?:const|function) )/m)
      .filter((text) => /\bsetContext\b(?=[<(])/.test(text))
      .flatMap((text) => captured(text, /^(?:const|function) (\w+)/g))
      .map((name): [string, string] => [name, file]),
  );
  return new Map(found);
}

/** The component that goes around parts like this one: of `const sidebar = useSidebar()` the module also has a `setSidebar()`, and this one calls it. */
export function parentOf({ file, project, providers }: BundleInput, at = { file, line: 1 }): Provider | undefined {
  const reads = captured(contentOf(at.file) ?? "", /=\s*(\w+)\(\)/g).map(
    (name) => new RegExp(`\\b(function|const) ${name}\\b`),
  );
  const setters = [...functionsWithContext(project.root)]
    .filter(([, module]) => reads.some((read) => read.test(readFileSync(module, "utf8"))))
    .map(([name]) => name);
  if (!setters.length) return;
  const calls = new RegExp(`(?<!function )\\b(${setters.join("|")})\\(`);
  const found = sourceFiles("**/*.svelte", project.root).find((one) => {
    const text = readFileSync(one, "utf8");
    return one !== file && !/\+(page|layout)/.test(one) && calls.test(text) && PLACE.test(text);
  });
  const from = found && pathIn(project.root, found);
  if (!from || providers.some((one) => one.from === from)) return;
  return { from, imports: `import __Parent from ${quoted(found)};`, wrap: "(_, around) => around(__Parent, {})" };
}

function parse(code: string) {
  const host = ts.createCompilerHost(SYNTAX_ONLY);
  const tree = ts.createSourceFile("shell.ts", code, ts.ScriptTarget.ESNext, true);
  host.getSourceFile = (name) => (name === tree.fileName ? tree : undefined);
  return { tree, checker: ts.createProgram([tree.fileName], SYNTAX_ONLY, host).getTypeChecker() };
}

/** Those that are open where the page goes; without such a place, the first ones that are inside each other. */
function providersIn(markup: string): { name: string; attributes: string }[] {
  const open: { name: string; attributes: string }[] = [];
  const hasPlace = PLACE.test(markup);
  for (const [, closing, name = "", attributes = "", empty] of markup.matchAll(TAG)) {
    const isProvider = name.endsWith("Provider");
    if (!name || (closing && isProvider && !hasPlace)) break;
    if (closing) open.splice(open.findLastIndex((one) => one.name === name));
    else if (!empty) open.push({ name, attributes });
  }
  return open.filter(({ name }) => name.endsWith("Provider"));
}
