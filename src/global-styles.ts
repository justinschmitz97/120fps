import { readFileSync } from "node:fs";
import path from "node:path";
import { ANY_SCRIPT, findEntry, findPreview, firstMatch, fromHtml, localImports } from "./entry.js";
import { captured, firstExisting, foldersUpTo, posix } from "./files.js";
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
  const nuxt = firstExisting(root, ["nuxt.config.ts", "nuxt.config.js"]);
  const [, css = ""] = (nuxt && readFileSync(nuxt, "utf8").match(/\bcss:\s*\[([^\]]*)\]/)) || [];
  const loaded = [...files].flatMap(globalImports);
  // The layout and Storybook often load the same one, which resolves only from the layout.
  const isFirst = ({ specifier }: Import, index: number) =>
    specifier[0] === "." || loaded.findIndex((other) => other.specifier === specifier) === index;
  const asImport = (file: string) => ({ specifier: posix(file), importer: file });
  const found = [
    ...fromHtml(project, /<link[^>]+href=["']([^"']+\.(?:css|scss|sass|less))["']/g, ["", "public"]).map(asImport),
    ...captured(css, /["']([^"'\s,]+)["']/g).map((specifier) => ({ specifier, importer: nuxt! })),
    ...loaded.filter(isFirst),
  ];
  const sheet = firstMatch(appRoot, SHEETS) ?? firstMatch(root, SHEETS);
  return found.length || !sheet ? found : [asImport(sheet)];
}

function globalImports(importer: string): Import[] {
  const source = readFileSync(importer, "utf8");
  const specifiers = [...source.matchAll(/^\s*import\s+([\w$]+\s+from\s+)?["']([^"'?]+)(?:\?url)?["']/gm)].flatMap(
    ([, binding, specifier]) => {
      const isStyle =
        /\.(css|scss|sass|less|styl)$|^@fontsource|\/css$/.test(specifier!) && !specifier!.includes(".module.");
      // A component called locale-switcher is not a translation.
      const isTranslation = binding ? /(^|\/)(i18n\/.*|(i18n|locales?|intl)(\.\w+)?)$/ : /\/(i18n|locales?|intl)/;
      return isStyle || isTranslation.test(specifier!) ? [specifier!] : [];
    },
  );
  const blocks = importer.endsWith(".vue") ? captured(source, /<style([^>]*)>/g) : [];
  const styles = blocks.flatMap((attributes, index) => {
    if (/\b(scoped|module)\b/.test(attributes)) return [];
    const [, file] = attributes.match(/src=["']([^"']+)/) ?? [];
    const [, lang = "css"] = attributes.match(/lang=["'](\w+)/) ?? [];
    return file ?? `${posix(importer)}?vue&type=style&index=${index}&lang.${lang}`;
  });
  return [...specifiers, ...styles].map((specifier) => ({ specifier, importer }));
}
