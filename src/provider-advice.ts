import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { pathIn, posix } from "./files.js";
import { contextAt, contextRead, hookAt, hookProvider, missingParent, parentInReach } from "./missing-provider.js";
import { checkedProgram, compilerOptions } from "./program.js";
import { setupPlace } from "./project.js";
import { UserError, type BundleInput, type Location, type Project } from "./types.js";

/** A default import of a named export, or the other way round, is undefined once it runs. */
function brokenImport(file: string, project: Project, failing = ""): UserError | undefined {
  const { program, tree } = checkedProgram(file, { ...compilerOptions(file, project), checkJs: true }, project);
  const nameAt = ({ start = 0, length = 0 }: ts.Diagnostic) => tree?.text.slice(start, start + length) ?? "";
  const found = program
    .getSemanticDiagnostics(tree)
    .filter(({ code }) => [1192, 2305, 2613, 2614, 2724].includes(code))
    .find((one) => !failing || new RegExp(`(?<![\\w.])${nameAt(one)}\\b`).test(failing));
  if (!found) return;
  const said = ts.flattenDiagnosticMessageText(found.messageText, " ").replace(/[^.?]$/, "$&.");
  return new UserError(`${said.replaceAll(`${posix(path.dirname(file))}/`, "./")}`, {
    kind: "build",
    at: { file, line: ts.getLineAndCharacterOfPosition(tree as ts.SourceFile, found.start ?? 0).line + 1 },
    fix: "Correct the import, or export it there.",
  });
}

/** What the page only knows as undefined, named where it is imported. */
export function importError(message: string, { file, project }: BundleInput, at?: Location): UserError | undefined {
  if (/Element type is invalid/.test(message)) return brokenImport(file, project);
  if (!at || !/undefined|is not (a function|a constructor|iterable|defined)/.test(message)) return;
  const [, name = ""] = message.match(/(\w+)(?:\.\w+)* is not /) ?? [];
  const line = readFileSync(at.file, "utf8").split("\n")[at.line - 1] ?? "";
  // The page may have the line of the import where the name is used.
  return brokenImport(at.file, project, `${name} ${/^import\b/.test(line) ? "" : line}`);
}

const MISSING_PROVIDER =
  /must be used (with)?in|Provider|context|No QueryClient|No intl|reading 'theme'|injection|use[A-Z]\w*\(\.\.\.\)' as it is (null|undefined)|\$\w+ is not a function/i;

const whereToSet = ({ project, setup }: BundleInput) =>
  setup ? `In ${path.basename(setup)}` : `Create ${setupPlace(project)}`;

/** For one that renders nothing: the context it reads, and how to fill it. */
export function adviseEmptyContext(input: BundleInput) {
  const context = contextRead(input.file, input.project);
  return context && { key: context.key, fix: provideContext(context, whereToSet(input), input.project, "") };
}

export function explainError(message: string, input: BundleInput, at?: Location): string | undefined {
  const { project } = input;
  if (/Too many re-renders/.test(message))
    return "It sets state while rendering, which starts the next render. Set it in an event handler, or compute the value.";
  const where = whereToSet(input);
  if (/data is undefined"?$/.test(message))
    return `Its query got no data, because no server answers here. ${where} with a QueryClientProvider, and put data into its client with setQueryData.`;
  if (/\buseLoaderData\b/.test(message + (at && readFileSync(at.file, "utf8").split("\n")[at.line - 1])))
    return `It reads the data of its route's loader. ${where} with a router around the children whose loader returns real data.`;
  if (/Element type is invalid/.test(message))
    return "One of the components it renders is undefined. Check its imports.";
  const [, undefinedName] = message.match(/^"?(\w+) is not defined"?$/) ?? [];
  if (undefinedName) {
    const prepare = "nuxt" in project.dependencies ? "If Nuxt auto-imports it, run: npx nuxi prepare. Else: " : "";
    return `Nothing here defines ${undefinedName}, which your app's build or a plugin does. ${prepare}${where} with globalThis.${undefinedName} = FILL_IN;`;
  }
  const context = project.framework.asksFor?.(message, input) ?? (at && contextAt(message, at, project));
  if (context) return provideContext(context, where, project);
  const given = at && hookProvider(message, at, project);
  if (given) return wrapIn(given, where, project);
  return MISSING_PROVIDER.test(message) ? adviseProvider(message, where, project, at) : undefined;
}

const snippet = (where: string, name: string, from: string, code: string) =>
  `${where} and replace FILL_IN:${from && `\n    import { ${name} } from ${JSON.stringify(from)};`}
    export ${code};`;

type Context = { key: string; field?: string; fields?: string[]; file?: string };

/** As the setup file writes it. */
const specifierOf = (root: string, file: string) => `./${pathIn(root, file).replace(/\.[jt]sx?$/, "")}`;

function provideContext(
  { key, field, fields = [], file }: Context,
  where: string,
  project: Project,
  lead = "Nothing here provides",
): string {
  const { framework, root } = project;
  const names = field ? [field] : fields;
  const value = names.length ? `{ ${names.map((name) => `${name}: FILL_IN`).join(", ")} }` : "FILL_IN";
  const place = file && pathIn(root, file);
  const isExported = !file || new RegExp(`export\\b[^;=]*\\b${key}\\b`).test(readFileSync(file, "utf8"));
  const needs = [lead && `${lead} ${key}${place ? ` of ${place}` : ""}.`, isExported ? "" : `Export ${key} there.`];
  const code = framework.words.provide(key, value, project);
  return [...needs, snippet(where, key, file ? specifierOf(root, file) : "", code)].filter(Boolean).join(" ");
}

function wrapIn({ name, from }: { name: string; from: string }, where: string, { framework, root }: Project): string {
  const code = framework.words.around?.(name) ?? `default ({ children }) => <${name} {...FILL_IN}>{children}</${name}>`;
  const specifier = path.isAbsolute(from) ? specifierOf(root, from) : from;
  return `It needs ${name}. ${snippet(where, name, specifier, code)}`;
}

function adviseProvider(message: string, where: string, project: Project, at?: Location): string {
  const { install } = project.framework.words;
  if (install) return `It needs a plugin or a value from your app. ${where} that adds it: export ${install}`;
  const hook = at && hookAt(at);
  const library = hook ? parentInReach("Provider", hook, at.file, project) : undefined;
  const name = library?.name ?? missingParent(message).name;
  if (!name)
    return `It needs a provider that your app has around it. ${where} whose default export puts it around its children.`;
  return wrapIn({ name, from: library?.from ?? "FILL_IN" }, where, project);
}
