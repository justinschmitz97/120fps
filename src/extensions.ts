import { readFileSync } from "node:fs";
import path from "node:path";
import type { Plugin, PluginOption } from "vite";
import { markupEndings } from "./component-files.js";
import { filesIn, posix } from "./files.js";
import { exportsOf } from "./import-graph.js";
import { CONTENT_TYPES } from "./network.js";
import { autoImportPlugin, type Origin } from "./nuxt.js";
import { importPackage } from "./packages.js";
import type { Project } from "./types.js";

/** What the build tools of browser extensions add to imports. */
export const extensionPlugins = (project: Project): PluginOption[] => [
  "wxt" in project.dependencies && wxtImports(project),
  "plasmo" in project.dependencies && plasmoSchemes(project),
];

/** WXT imports its own functions, those of the framework and what these folders export wherever a name is used. */
async function wxtImports({ root, framework: { id: from } }: Project): Promise<Plugin> {
  const names = Object.keys((await importPackage(from, root)) ?? {}).filter((name) => /^[a-z]/.test(name));
  const imports = new Map<string, Origin>(names.map((name) => [name, { from, name }]));
  for (const [name, module] of [
    ["storage", "wxt/utils/storage"],
    ["useAppConfig", "wxt/utils/app-config"],
  ] as const)
    imports.set(name, { from: module, name });
  for (const file of filesIn(
    root,
    `{,src/}{components,composables,hooks,utils}/{*,*/index}.{ts,tsx,js,jsx,${markupEndings()}}`,
  ))
    for (const [local, name] of exportsOf(file)) imports.set(local, { from: posix(file), name });
  imports.delete("default");
  return autoImportPlugin({ imports, components: new Map() }, "\\s*[(.,)]");
}

/** `data-base64:~assets/icon.png` and `data-text:./content.css` are what the file holds. */
const plasmoSchemes = ({ root }: Project): Plugin => ({
  name: "120fps:plasmo",
  enforce: "pre",
  async resolveId(id, importer) {
    const [, scheme, name = ""] = id.match(/^data-(base64|text)(?:-env)?:(.+)/) ?? [];
    if (!scheme) return null;
    const found = await this.resolve(name.replace(/^~(?!\/)/, `${posix(root)}/`).replace(/^~/, root), importer);
    if (!found) return null;
    return /\.(css|s[ac]ss|less)$/.test(found.id) && scheme === "text"
      ? `${found.id}?inline`
      : `\0${scheme}:${found.id}`;
  },
  load(id) {
    const [, encoding, file = ""] = id.match(/^\0(base64|text):(.+)/) ?? [];
    if (!encoding) return null;
    const type = CONTENT_TYPES[path.extname(file)] ?? "image/png";
    const start = encoding === "text" ? "" : `data:${type};base64,`;
    const content = start + readFileSync(file, encoding === "text" ? "utf8" : "base64");
    // Else the bundler goes by the file's extension.
    return { code: `export default ${JSON.stringify(content)};`, moduleType: "js" };
  },
});
