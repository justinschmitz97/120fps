import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { ANY_SCRIPT, findEntry, findPreview, firstMatch, fromHtml, localImports } from "./entry.js";
import { captured, foldersUpTo, posix } from "./files.js";
import { FRAMEWORKS } from "./frameworks/index.js";
import { foldersWith, readPackage } from "./packages.js";
import { findProject } from "./project.js";
import type { Import, Project } from "./types.js";

const SHEETS = [
  "{,src/}app/{globals,global}",
  "{,src/}styles/{globals,global,index,main}",
  "{src,app}/{index,global,globals,style,styles,app}",
  "{src,app/assets,resources}/css/{app,main}",
].map((stem) => `${stem}.{css,scss,less}`);

/** What the app loads globally and no component imports by itself: stylesheets and translations. */
export function findGlobalImports(project: Project, file: string): Import[] {
  const { root, appRoot } = project;
  const entry = findEntry(project);
  // In Next.js all layouts from the root down to the page load theirs, the outer ones first.
  const around = /[\\/]layout\.\w+$/.test(entry ?? "") ? foldersUpTo(root, path.dirname(file)).reverse() : [];
  const layouts = around.flatMap((folder) => firstMatch(folder, [`layout.${ANY_SCRIPT}`]) ?? []);
  const shell = layouts.length ? layouts : [entry ?? []].flat();
  const files = new Set(
    [shell.flatMap((one) => [one, ...localImports(one, project)]), findPreview(project) ?? []].flat(),
  );
  const loaded = [...files].flatMap(globalImports);
  // The layout and Storybook often load the same one, which resolves only from the layout.
  const isFirst = ({ specifier }: Import, index: number) =>
    specifier[0] === "." || loaded.findIndex((other) => other.specifier === specifier) === index;
  const asImport = (file: string) => ({ specifier: posix(file), importer: file });
  const found = [
    ...fromHtml(project, /<link[^>]+href=["']([^"']+\.(?:css|scss|sass|less))["']/g, ["", "public"]).map(asImport),
    // Also for a component of another framework inside of the app.
    ...FRAMEWORKS.flatMap(({ styles }) => styles?.(project) ?? []),
    ...loaded.filter(isFirst),
  ];
  const sheet = firstMatch(appRoot, SHEETS) ?? firstMatch(root, SHEETS);
  return found.length || !sheet ? found : [asImport(sheet)];
}

/** The stylesheets of an app of the repository that uses this package, for one that loads none itself. */
export function sheetsOfApp(project: Project, file: string): { app?: string; sheets: Import[] } {
  const { root, workspace, framework } = project;
  const isPart = root !== workspace && existsSync(path.join(root, "package.json"));
  const { name } = isPart ? readPackage(root) : {};
  for (const folder of name ? foldersWith(name, workspace) : []) {
    const { dependencies, devDependencies } = readPackage(folder);
    const listed = { ...devDependencies, ...dependencies };
    if (!(name in listed) || !(framework.packages[0] in listed)) continue;
    // Sass and aliases of the app are not at hand in this package.
    const loaded = findGlobalImports(findProject(path.join(folder, "package.json")), file);
    const sheets = loaded.filter(({ specifier }) => specifier.endsWith(".css"));
    if (sheets.length) return { app: folder, sheets };
  }
  return { sheets: [] };
}

function globalImports(importer: string): Import[] {
  const source = readFileSync(importer, "utf8");
  const imports = source.matchAll(/^\s*import\s+([\w$]+\s+from\s+)?["']([^"'?]+)(?:\?url)?["']/gm);
  const specifiers = [...imports].flatMap(([, binding, specifier = ""]) => {
    const isStyle = /^(?!.*\.module\.)(.*\.(css|scss|sass|less|styl)$|@fontsource|.*\/css$)/.test(specifier);
    // A component called locale-switcher is not a translation.
    const isTranslation = binding ? /(^|\/)(i18n\/.*|(i18n|locales?|intl)(\.\w+)?)$/ : /\/(i18n|locales?|intl)/;
    return isStyle || isTranslation.test(specifier) ? [specifier] : [];
  });
  const blocks = importer.endsWith(".vue") ? captured(source, /<style([^>]*)>/g) : [];
  const styles = blocks.flatMap((attributes, index) => {
    if (/\b(scoped|module)\b/.test(attributes)) return [];
    const [, file] = attributes.match(/src=["']([^"']+)/) ?? [];
    const [, lang = "css"] = attributes.match(/lang=["'](\w+)/) ?? [];
    return file ?? `${posix(importer)}?vue&type=style&index=${index}&lang.${lang}`;
  });
  return [...specifiers, ...styles].map((specifier) => ({ specifier, importer }));
}
