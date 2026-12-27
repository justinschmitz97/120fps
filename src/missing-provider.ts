import { readFileSync } from "node:fs";
import ts = require("typescript");
import { targetOf } from "./component.js";
import { compilerOptions, createHost, resolveModule } from "./program.js";
import type { Location, Project } from "./types.js";

/** The provider or parent component that an error asks for, and the hook or part that needs it. */
export function missingParent(message: string): { name?: string; asking?: string } {
  // "useCart must be used inside CartProvider", "`MenuItem` must be used within `Menu`"
  const needsParent =
    /(\w+)\W+(?:component )?(?:must|should|can only) be \w+ (?:with)?in(?:side)? (?:an? |the )?\W*([A-Z]\w+)(?!\w|\.\w)/;
  const [, part, parent] = message.match(needsParent) ?? [];
  // "Cannot destructure property 'data' of 'useSession(...)' as it is undefined"
  const [, hook, subject] = message.match(/\b(use([A-Z]\w*?)(?:Context)?)(?:\$\d+)?\(\.\.\.\)' as it is/) ?? [];
  // "ProductProvider must be used inside <CartProvider>"
  const [provider] = [parent, ...(message.match(/\b[A-Z]\w+Provider\b/g) ?? [])].filter(
    (one) => one && isProvider(one),
  );
  const name = provider ?? parent ?? (subject && `${subject}Provider`);
  return { name, asking: part ?? hook };
}

export const isProvider = (name: string) => /Provider$/.test(name);

/** The parent in the module that the part comes from; a project's DropdownMenuItem says MenuItem and belongs to its DropdownMenu. */
export function parentInReach(parent: string, part: string, file: string, project: Project) {
  const options = { ...compilerOptions(file, project), noLib: true };
  const host = createHost(options, project);
  host.resolveModuleNameLiterals = (literals, importer, redirected, options, source) =>
    literals.map((literal) => {
      // What a package takes from others is at hand only if it passes that on.
      const isAtHand = !importer.includes("/node_modules/") || ts.isExportDeclaration(literal.parent);
      if (!isAtHand) return { resolvedModule: undefined };
      return resolveModule(literal, importer, options, host, source, redirected);
    });
  const program = ts.createProgram([file], options, host);
  const checker = program.getTypeChecker();
  const sources = program.getSourceFiles().filter(({ fileName }) => !fileName.includes("/node_modules/"));
  for (const source of sources.reverse())
    for (const node of [source, ...source.statements.filter(ts.isImportDeclaration).map((it) => it.moduleSpecifier)]) {
      const module = checker.getSymbolAtLocation(node);
      // React also has a type `Provider`.
      const isValue = (symbol: ts.Symbol) => targetOf(symbol, checker).flags & ts.SymbolFlags.Value;
      const names = module ? checker.getExportsOfModule(module).flatMap((it) => (isValue(it) ? it.name : [])) : [];
      // react-redux has `Provider` beside `useSelector`, a menu has `DropdownMenu` beside `DropdownMenuItem`.
      const beside = (name: string) => (/^use/.test(part) ? "" : name.slice(0, -parent.length)) + part;
      const name = names.find((name) => name.endsWith(parent) && names.includes(beside(name)));
      const [{ fileName } = source] = module?.declarations?.map((declaration) => declaration.getSourceFile()) ?? [];
      const from = fileName.includes("/node_modules/") ? (node as ts.StringLiteral).text : fileName;
      if (name) return { name, file: fileName, from };
    }
}

/** The hook that runs at this place, or the one it belongs to. */
export function hookAt({ file, line }: Location): string | undefined {
  const above = readFileSync(file, "utf8").split("\n", line).join("\n");
  return above.match(/\buse(?!Context\b)[A-Z]\w*(?=[(<]| = (async )?\()/g)?.at(-1);
}

const CONTEXT_READ =
  /(?:\b(\w+)(?::[^=]+)?\s*=\s*)?(?<![\w$.])(?:React\.)?(?:useContext|use|inject)(?:<[^()]*>)?\(\s*([\w$]+|"[^"]+"|'[^']+')/;

/** The context or injection key without a value that this error comes from; `field` is what the code reads from it. */
export function contextAt(message: string, { file, line }: Location, project: Project) {
  const text = readFileSync(file, "utf8");
  const [, alias] = /\buseContext as (\w+)/.exec(text) ?? [];
  const source = alias ? text.replace(new RegExp(`\\b${alias}(?=[(<])`, "g"), "useContext") : text;
  const lines = source.split("\n");
  const failing = lines[line - 1] ?? "";
  const [, field, subject = ""] =
    message.match(/(?:reading|destructure property) '(\w+)'(?: of '([^']+?)(?:\$\d+)?')?/) ?? [];
  const isMissing = (variable: string) => {
    // The message has the minified name, the line the written one.
    if (/is not a function/.test(message)) return new RegExp(`(?<![\\w.])${variable}(\\.\\w+)?\\(`).test(failing);
    if (field) return subject === variable || failing.includes(`${variable}.${field}`);
    return /\bthrow\b/.test(failing) && new RegExp(`\\b${variable}\\b`).test(`${lines[line - 2]} ${failing}`);
  };
  const reads = lines.map((text) => text.match(CONTEXT_READ));
  // Solid 2 throws at the read itself.
  const isAtRead = /^"?Context has no provider/.test(message) || /\b(useContext|use|inject)\(/.test(subject);
  const [, , key] =
    (isAtRead
      ? reads.slice(line - 1).find(Boolean)
      : reads.slice(0, line).findLast((read) => read?.[1] && isMissing(read[1]))) ?? [];
  if (!key || /^["']/.test(key)) return key ? { key, field } : undefined;
  const [, from] = source.match(new RegExp(`import\\b[^;"']*\\b${key}\\b[^;"']*from\\s*["']([^"']+)`)) ?? [];
  const module = from && ts.resolveModuleName(from, file, compilerOptions(file, project), ts.sys).resolvedModule;
  return { key, field, file: module ? module.resolvedFileName : file };
}
