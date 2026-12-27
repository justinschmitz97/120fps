import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { pathIn, posix } from "./files.js";
import { contextAt, hookAt, missingParent, parentInReach } from "./missing-provider.js";
import { compilerOptions } from "./program.js";
import { setupPlace } from "./project.js";
import type { BundleInput, Location, Project } from "./types.js";

/** A default import of a named export, or the other way round, is undefined once it runs. */
function brokenImport(file: string, project: Project): string | undefined {
  const program = ts.createProgram([file], compilerOptions(file, project));
  const found = program
    .getSemanticDiagnostics(program.getSourceFile(file))
    .find(({ code }) => [1192, 2305, 2613, 2614, 2724].includes(code));
  if (!found?.file) return;
  const { line } = found.file.getLineAndCharacterOfPosition(found.start ?? 0);
  const said = ts.flattenDiagnosticMessageText(found.messageText, " ");
  return `Line ${line + 1} imports something that is not there. ${said.replaceAll(`${posix(path.dirname(file))}/`, "./")}`;
}

const MISSING_PROVIDER =
  /must be used (with)?in|Provider|context|No QueryClient|No intl|reading 'theme'|injection|use[A-Z]\w*\(\.\.\.\)' as it is (null|undefined)|\$\w+ is not a function/i;

/** What to do about an error that keeps the component from rendering. */
export function explainError(message: string, input: BundleInput, at?: Location): string | undefined {
  const { project, setup } = input;
  if (/Too many re-renders/.test(message))
    return "It sets state while rendering, which starts the next render. Set it in an event handler, or compute the value.";
  const where = setup ? `In ${path.basename(setup)}` : `Create ${setupPlace(project)}`;
  if (/data is undefined"?$/.test(message))
    return `Its query got no data, because no server answers here. ${where} with a QueryClientProvider, and put data into its client with setQueryData.`;
  if (/\buseLoaderData\b/.test(message + (at && readFileSync(at.file, "utf8").split("\n")[at.line - 1])))
    return `It reads the data of its route's loader. ${where} with a router around the children whose loader returns real data.`;
  if (/Element type is invalid/.test(message))
    return brokenImport(input.file, project) ?? "One of the components it renders is undefined. Check its imports.";
  const [, undefinedName] = message.match(/^"?(\w+) is not defined"?$/) ?? [];
  if (undefinedName) {
    const prepare = "nuxt" in project.dependencies ? "If Nuxt auto-imports it, run: npx nuxi prepare. Else: " : "";
    return `Nothing here defines ${undefinedName}, which your app's build or a plugin does. ${prepare}${where} with globalThis.${undefinedName} = FILL_IN;`;
  }
  const context = at && contextAt(message, at, project);
  if (context) return provideContext(context, where, project);
  return MISSING_PROVIDER.test(message) ? adviseProvider(message, where, project, at) : undefined;
}

/** A setup file to copy. */
const snippet = (where: string, name: string, from: string, code: string) =>
  `${where} and replace FILL_IN:${from && `\n    import { ${name} } from ${JSON.stringify(from)};`}
    export ${code};`;

type Context = NonNullable<ReturnType<typeof contextAt>>;

function provideContext({ key, field, file }: Context, where: string, { framework, root }: Project): string {
  const value = field ? `{ ${field}: FILL_IN }` : "FILL_IN";
  const place = file && pathIn(root, file);
  const isExported = !file || new RegExp(`export\\b[^;=]*\\b${key}\\b`).test(readFileSync(file, "utf8"));
  const needs = `Nothing here provides ${key}${place ? ` of ${place}` : ""}.${isExported ? "" : " Export it there."}`;
  const code =
    framework === "vue"
      ? `const install = (app) => app.provide(${key}, ${value})`
      : `default ({ children }) => <${key}.Provider value={${value}}>{children}</${key}.Provider>`;
  return `${needs} ${snippet(where, key, place ? `./${place.replace(/\.[jt]sx?$/, "")}` : "", code)}`;
}

function adviseProvider(message: string, where: string, project: Project, at?: Location): string {
  if (project.framework === "vue")
    return `It needs a plugin or a value from your app. ${where} that adds it: export const install = (app) => { … }`;
  const hook = at && hookAt(at);
  const library = hook ? parentInReach("Provider", hook, at.file, project) : undefined;
  const name = library?.name ?? missingParent(message).name;
  if (!name)
    return `It needs a provider that your app has around it. ${where} whose default export puts it around its children.`;
  const code = `default ({ children }) => <${name} {...FILL_IN}>{children}</${name}>`;
  return `It needs ${name}. ${snippet(where, name, library?.from ?? "FILL_IN", code)}`;
}
