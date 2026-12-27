import ts = require("typescript");
import { declarationsFor, SYNTAX_ONLY } from "./app-shell.js";
import { SCRIPT } from "./svelte-props.js";

const VALUE = String.raw`"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\}`;
const TAG = new RegExp(String.raw`<(/?)([A-Z][\w.]*)((?:[^>"'{]|${VALUE})*?)(/?)>|\{@render\s+children\b|<slot\b`, "g");
const ATTRIBUTE = new RegExp(String.raw`\s(?:([\w-]+)=(${VALUE})|\{(\w+)\}|[\w-]+(?=\s|$))`, "g");
const STYLE = /<style\b[^>]*>[^]*?<\/style>/g;
/** A call that gives something to all components inside: `setContext("theme", theme)`, `setUserContext(user)`. */
const PROVIDES = /^(set\w*(Context|Ctx)|provide[A-Z]\w*|init\w*(Context|I18n|Locale))$/;
const RUNES = "declare const $state: any, $derived: any;";

/** What `+layout.svelte` or `App.svelte` puts around its pages, as a component without the page: providers, calls of `setContext`, global styles. */
export function svelteWrapper(source: string): string | undefined {
  const script = [...source.matchAll(SCRIPT)].map(([, , code = ""]) => code).join("\n");
  const globals = (source.match(STYLE) ?? []).filter((style) => /:global\b|^<style[^>]*\sglobal\b/.test(style));
  const tags = providersIn(source.replace(SCRIPT, "").replace(STYLE, "").replace(/<!--[^]*?-->/g, ""));
  const parts = tags.flatMap(({ name, attributes }) => [
    { text: `<${name}`, code: name.replace(/\..*/, "") },
    ...[...attributes.matchAll(ATTRIBUTE)].map(([text, , value = "0", short]) => ({ text, code: short ?? valueOf(value) })),
    { text: ">", code: "0" },
  ]);
  // Behind the script, so that the names in the markup mean what they mean there.
  const { tree, checker } = parse([RUNES, script, ...parts.map(({ code }) => `;(${code});`)].join("\n"));
  const all = tree.statements.filter((one) => !ts.isEmptyStatement(one));
  const scope = all.slice(0, all.length - parts.length);
  const isUsable = (node: ts.Node) => !!declarationsFor([node], scope, checker);
  const calls = scope.filter(
    (one) =>
      ts.isExpressionStatement(one) &&
      ts.isCallExpression(one.expression) &&
      PROVIDES.test(one.expression.expression.getText()) &&
      isUsable(one),
  );
  // What the app's own state decides stays at its default.
  const kept = parts.flatMap(({ text }, index) => {
    const node = all[scope.length + index] as ts.Statement;
    return isUsable(node) ? { text, node } : [];
  });
  const opened = kept.map(({ text }) => text).join("");
  if (opened.split("<").length <= tags.length) return;
  if (!tags.length && !calls.length && !globals.length) return;
  const needed = declarationsFor([...kept.map(({ node }) => node), ...calls], scope, checker) ?? [];
  const lines = scope.filter((one) => needed.includes(one) || calls.includes(one)).map((one) => one.getText());
  const closed = tags.map(({ name }) => `</${name}>`).reverse();
  return `<svelte:options runes={true} />
<script lang="ts">
${lines.filter((line) => line !== RUNES).join("\n")}
let { children: page120fps } = $props();
</script>
${opened}{@render page120fps()}${closed.join("")}
${globals.join("\n")}`;
}

const valueOf = (value: string) => (value.startsWith("{") ? value.slice(1, -1).replace(/^\s*\.\.\./, "") : "0");

function parse(code: string) {
  const host = ts.createCompilerHost(SYNTAX_ONLY);
  const tree = ts.createSourceFile("shell.ts", code, ts.ScriptTarget.ESNext, true);
  host.getSourceFile = (name) => (name === tree.fileName ? tree : undefined);
  return { tree, checker: ts.createProgram([tree.fileName], SYNTAX_ONLY, host).getTypeChecker() };
}

/** Those that are open where the page goes; without such a place, the first ones that are inside each other. */
function providersIn(markup: string): { name: string; attributes: string }[] {
  const open: { name: string; attributes: string }[] = [];
  const hasPlace = /\{@render\s+children\b|<slot\b/.test(markup);
  for (const [, closing, name = "", attributes = "", empty] of markup.matchAll(TAG)) {
    const isProvider = name.endsWith("Provider");
    if (!name || (closing && isProvider && !hasPlace)) break;
    if (closing) open.splice(open.findLastIndex((one) => one.name === name));
    else if (!empty) open.push({ name, attributes });
  }
  return open.filter(({ name }) => name.endsWith("Provider"));
}
