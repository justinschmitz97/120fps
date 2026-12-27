import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import type { Interaction } from "./interact.js";
import { parseText } from "./syntax.js";
import type { Overlay, Report } from "./types.js";

/** What has another text and another handler is the control from before only if both leave as many nodes on the page. */
export function isReplaced({ notes }: Report, now: Interaction, old: Interaction | undefined, isAlike: boolean) {
  if (!old || now.look === old.look || now.label === old.label) return false;
  if (isAlike) notes.push(`${now.name} is compared with ${old.name}, which was in its place.`);
  return !isAlike;
}

/** The only component of a file may have another name by now, which its old version answers to as well. */
export function withNewName(changes: Overlay, file: string, name: string): Overlay | undefined {
  const code = changes.get(file);
  if (typeof code !== "string") return;
  const [old, another] = exportsIn(file, code);
  const [now, other] = exportsIn(file, readFileSync(file, "utf8"));
  if (another || other || now?.name !== name || !old?.local || old.name === name) return;
  const renamed = `${code}\nexport { ${old.local} as ${name} };\n`;
  return { ...changes, get: (one) => (path.normalize(one) === file ? renamed : changes.get(one)) };
}

/** What a file exports that may be a component, and its name in there. */
function exportsIn(file: string, code: string): { name: string; local?: string }[] {
  const has = (node: ts.Statement, modifier: ts.SyntaxKind) =>
    ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(({ kind }) => kind === modifier);
  const found = parseText(file, code).statements.flatMap((one): { name: string; local?: string }[] => {
    if (ts.isExportDeclaration(one)) {
      const { exportClause, isTypeOnly, moduleSpecifier } = one;
      if (isTypeOnly || !exportClause || !ts.isNamedExports(exportClause)) return [];
      return exportClause.elements
        .filter((element) => !element.isTypeOnly)
        .map(({ name, propertyName = name }) => ({
          name: name.text,
          local: moduleSpecifier ? undefined : propertyName.text,
        }));
    }
    if (!has(one, ts.SyntaxKind.ExportKeyword) || has(one, ts.SyntaxKind.DefaultKeyword)) return [];
    const declared = ts.isVariableStatement(one) ? one.declarationList.declarations.map((each) => each.name) : [];
    if (ts.isFunctionDeclaration(one) || ts.isClassDeclaration(one)) declared.push(...(one.name ? [one.name] : []));
    return declared.map((each) => ({ name: each.getText(), local: each.getText() }));
  });
  return found.filter(({ name }) => /^[A-Z]/.test(name));
}
