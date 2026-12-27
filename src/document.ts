import { readFileSync } from "node:fs";
import path from "node:path";
import { Script } from "node:vm";
import ts = require("typescript");
import { bodyAround, declarationsFor, SYNTAX_ONLY } from "./app-shell.js";
import { findEntry, findPage, fromHtml } from "./entry.js";
import { captured, filesIn, pathIn, posix } from "./files.js";
import { setupName } from "./project.js";
import { nodesIn } from "./syntax.js";
import type { Frame, Project } from "./types.js";

/** `window.CONFIG = {…}`, but no handler of the page's own. */
const SETS_GLOBAL = /\bwindow\.(?!on[a-z]+\s*=)[\w$]+\s*=(?!=)|^\s*var\s/m;

/** The scripts of `index.html` that set globals before the app starts, whose modules read them as they load. */
export function scriptsInPage(project: Project): string[] {
  const page = findPage(project);
  const scripts = /<!--[^]*?-->|<script(?![^>]*\s(?:src|type=["']?(?!text\/javascript)))[^>]*>([^]*?)<\/script>/g;
  const inline = page ? captured(readFileSync(page, "utf8"), scripts) : [];
  const files = fromHtml(project, /<script(?![^>]*\stype=)[^>]*\ssrc=["']([^"']+)["']/g, ["public"]);
  return [...files.map((file) => readFileSync(file, "utf8")), ...inline]
    .filter((code) => SETS_GLOBAL.test(code) && !/\bcreateElement\b/.test(code))
    .map((code) => `try {\n${code}\n} catch {}`)
    .filter((code) => {
      try {
        return new Script(code);
      } catch {
        // A server puts in what makes it JavaScript.
        return false;
      }
    });
}

const ATTRIBUTE = /^(class|className|lang|dir|data-[\w-]+)$/;

/** A module that gives `<html>` and `<body>` what `index.html`, the root layout or `_document` write on them. When its other code may fail, `without` tells the user so. */
export function findDocumentAttributes(project: Project, notes: string[], component: string): Frame | undefined {
  const page = findPage(project);
  const layouts = filesIn(project.root, "{,src/}{app/{,*/,*/*/}layout,pages/_document}.{tsx,jsx,js}");
  const isAround = (layout: string) => component.startsWith(path.dirname(layout) + path.sep);
  const rankOf = (layout: string) => (isAround(layout) ? -layout.length : layout.length);
  layouts.sort((a, b) => rankOf(a) - rankOf(b) || a.localeCompare(b));
  const files = [page ?? [], layouts, findEntry(project) ?? []].flat();
  const hidden = /<!--[^]*?-->|<script\b[^>]*[^/]>[^]*?<\/script>/g;
  const texts = new Map(files.map((file) => [file, readFileSync(file, "utf8").replace(hidden, "")]));
  noteRemoteSheets([...texts.values()].join(), notes);
  const inPage = attributesInHtml(texts.get(page ?? "") ?? "");
  const roots = [...texts].filter(([file, text]) => /\.[jt]sx?$/.test(file) && /<(html|Html|body)\b/.test(text));
  for (const [file] of roots) {
    const { blocks, top } = attributesInJsx(file, project);
    if (!inPage.length && !blocks.length) continue;
    if (roots.length > 1 && !isAround(file))
      notes.push(
        `Of ${roots.length} files that write <html> or <body>, ${pathIn(project.root, file)} is the one used here.`,
      );
    return frameOf([...inPage, ...blocks], top, project);
  }
  if (inPage.length) return frameOf(inPage, [], project);
}

function noteRemoteSheets(text: string, notes: string[]): void {
  const sheet = /<link\b(?=[^>]*(?:stylesheet|fonts\.googleapis\.com\/\w))[^>]*?href=["']((?:https?:)?\/\/[^"'?]+)/g;
  const remote = [...new Set(captured(text, sheet))].join(", ");
  if (remote)
    notes.push(
      `There is no network while measuring, so these stylesheets are missing: ${remote}. To include them, install them as packages and import them.`,
    );
}

function frameOf(blocks: string[], top: ts.Statement[], project: Project): Frame {
  const put = `const __put = (tag, attributes) => { for (const [name, value] of Object.entries(attributes)) if (${ATTRIBUTE}.test(name) && /^(string|number)$/.test(typeof value)) document.querySelector(tag).setAttribute(name.replace("className", "class"), value); };`;
  // In the folder of the file they are from, so that its relative imports resolve.
  const from = top[0]?.getSourceFile().fileName ?? `${project.appRoot}/index.html`;
  const without = `Measured without what ${pathIn(project.root, from)} writes on <html> and <body>, since that does not run in a browser.`;
  return {
    id: posix(path.join(path.dirname(from), "120fps.tsx")),
    source: [...top.map((statement) => statement.getText()), put, ...blocks].join("\n"),
    without: top.length ? without : undefined,
  };
}

function attributesInHtml(text: string): string[] {
  const tags = /<(html|body)\s((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
  return [...text.matchAll(tags)].map(([, tag, written = ""]) => {
    // Placeholders are filled by the server or the bundler.
    const pairs = written.matchAll(/([\w-]+)=(?:(["'])((?:(?!\2|<%|\{\{|%\w+%)[^])*)\2|([^\s"'%<{]+))/g);
    const attributes = Object.fromEntries([...pairs].map(([, name, , quoted, bare]) => [name, quoted ?? bare]));
    return `__put("${tag}", ${JSON.stringify(attributes)});`;
  });
}

function attributesInJsx(file: string, project: Project) {
  const program = ts.createProgram([file], SYNTAX_ONLY);
  const tree = program.getSourceFile(file);
  const checker = program.getTypeChecker();
  const top = new Set<ts.Statement>();
  if (!tree) return { blocks: [], top: [] };
  const roots = nodesIn(tree, ts.isJsxOpeningLikeElement).filter((node) =>
    /^(html|body)$/i.test(node.tagName.getText()),
  );
  const blocks = roots.flatMap((node) => {
    const tag = node.tagName.getText().toLowerCase();
    // A hook's answer is there only while the app renders.
    const isOwn = (one: ts.Statement) => ts.isVariableStatement(one) && !/\buse([A-Z]\w*)?\(/.test(one.getText());
    const scope = [...tree.statements, ...bodyAround(node).filter(isOwn)];
    return node.attributes.properties.flatMap((attribute) => {
      const known = valueOf(attribute, scope, checker);
      if (!known) return [];
      const { name, code, needed } = known;
      for (const statement of needed) if (statement.parent === tree) top.add(statement);
      const inside = needed.filter(({ parent }) => parent !== tree).map((statement) => statement.getText());
      const failed = `Measured without what ${pathIn(project.root, file)} writes on <${tag}>${name && ` as ${name}`}, which fails here. If it matters, set it in ${setupName(project)}.`;
      return `try {
${inside.join("\n")}
__put("${tag}", ${name ? `{ "${name}": ${code} }` : code});
} catch (error) { __fps.notes.push(${JSON.stringify(failed)} + " " + error.message); }`;
    });
  });
  return { blocks, top: [...top] };
}

function valueOf(attribute: ts.JsxAttributeLike, scope: ts.Statement[], checker: ts.TypeChecker) {
  const isSpread = ts.isJsxSpreadAttribute(attribute);
  const name = isSpread ? "" : attribute.name.getText();
  const given = isSpread ? attribute.expression : attribute.initializer;
  const value = given && ts.isJsxExpression(given) ? given.expression : given;
  if (!value || (name && !ATTRIBUTE.test(name))) return;
  const parts = knownParts(value, scope, checker);
  const isWhole = parts[0] === value;
  // Half of a language or of a theme's name would be a wrong one.
  if (!parts.length || (!isWhole && !name.startsWith("class"))) return;
  const texts = parts.map((one) => (ts.isTemplateLiteralToken(one) ? JSON.stringify(one.text) : one.getText()));
  const joined = `[${texts.join()}].filter((part) => typeof part === "string").join(" ")`;
  return { name, code: isWhole ? texts[0] : joined, needed: declarationsFor(parts, scope, checker) ?? [] };
}

/** Of `cn("a", isDark && "dark")` the first part is known. */
function knownParts(value: ts.Node, scope: ts.Statement[], checker: ts.TypeChecker): ts.Node[] {
  const known = (part: ts.Node) => knownParts(part, scope, checker);
  if (declarationsFor([value], scope, checker)) return [value];
  if (ts.isArrayLiteralExpression(value)) return value.elements.flatMap(known);
  const callee = ts.isCallExpression(value) ? value.expression.getText() : "";
  // `["a", isDark && "dark"].filter(Boolean).join(" ")`
  if (/\.(filter|join)$/.test(callee)) return known(value.getChildAt(0).getChildAt(0));
  if (ts.isCallExpression(value) && /^(cn|cx|clsx|class[nN]ames|tw(Merge|Join))$/.test(callee))
    return value.arguments.flatMap(known);
  if (!ts.isTemplateExpression(value)) return [];
  return [value.head, ...value.templateSpans.flatMap((span) => [span.expression, span.literal])].flatMap(known);
}
