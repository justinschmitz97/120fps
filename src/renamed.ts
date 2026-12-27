import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import type { Interaction } from "./interact.js";
import { parseText } from "./syntax.js";
import type { Overlay, Report } from "./types.js";

const inOrderOfPage = (controls: Interaction[]) =>
  controls.toSorted(({ path: a }, { path: b }) => {
    const at = a.findIndex((index, depth) => index !== b[depth]);
    return at < 0 ? a.length - b.length : (a[at] ?? 0) - (b[at] ?? -1);
  });

/** A word of their texts, or a call with all it is given; what every form or link does says nothing. */
function haveInCommon(a: Interaction, b: Interaction): boolean {
  const partsOf = ({ label, code }: Interaction) => [
    ...(label.toLowerCase().match(/\p{L}{3,}/gu) ?? []),
    ...(code.match(/[\w$.]+\([^()]*\)/g) ?? []).filter((call) => !/preventDefault|stopPropagation/.test(call)),
  ];
  const known = new Set(partsOf(b));
  return partsOf(a).some((part) => known.has(part));
}

/** Controls with another text and another handler: when all others are the same in the same order, the one whose turn it is. */
export function findReworded(filed: Map<string, Interaction>, controls: Interaction[], old: Interaction[]) {
  const before = inOrderOfPage(old);
  const pairs = inOrderOfPage(controls).map((control, index) => [control, before[index]] as const);
  const isOther = ([control, match]: (typeof pairs)[number]) => (filed.get(control.name) ?? match) !== match;
  if (controls.length !== old.length || pairs.some(isOther)) return [];
  return pairs.flatMap(([now, match]) =>
    match && !filed.has(now.name) && now.kind === match.kind && now.key === match.key && haveInCommon(now, match)
      ? [[now, match] as const]
      : [],
  );
}

/** What has another text and another handler is the control from before only if both add as many nodes to the page. */
export function isReplaced({ notes }: Report, now: Interaction, old: Interaction | undefined, isAlike: boolean) {
  if (!old || now.look === old.look || (now.label && now.label === old.label)) return false;
  if (!isAlike || !haveInCommon(now, old)) return true;
  if (now.name !== old.name) notes.push(`${now.name} is compared with ${old.name}, which was in its place.`);
  return false;
}

/** The only component of a file may have another name by now, which its old version answers to as well. */
export function withNewName(changes: Overlay, file: string, name: string): Overlay | undefined {
  const code = changes.get(file);
  if (typeof code !== "string") return;
  const [old, another] = exportsIn(file, code);
  const [now, other] = exportsIn(file, readFileSync(file, "utf8"));
  if (another || other || now?.name !== name || !old?.local || old.name === name) return;
  const renamed = `${code}\nexport { ${old.local} as ${name} };\n`;
  const isRenamed = (one: string) => path.normalize(one) === file;
  return {
    ...changes,
    get: (one) => (isRenamed(one) ? renamed : changes.get(one)),
    read: (one) => (isRenamed(one) ? Buffer.from(renamed) : changes.read(one)),
  };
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
