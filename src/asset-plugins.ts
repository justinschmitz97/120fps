import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import ts = require("typescript");
import type { Plugin } from "vite";
import { captured, onlyFor, pathIn } from "./files.js";
import { packageDirectory } from "./packages.js";
import type { Project } from "./types.js";

const urlOf = (id: string) => `import url from ${JSON.stringify(`${id}?url`)};`;

/** SVG files as components, the way Create React App and SVGR have them. */
export function svgPlugin({ dependencies }: Project): Plugin | undefined {
  const isCreateReactApp = "react-scripts" in dependencies;
  if (!isCreateReactApp && !("@docusaurus/core" in dependencies) && !("@svgr/webpack" in dependencies)) return;
  return {
    name: "120fps:svg",
    enforce: "pre",
    load(id) {
      if (!id.endsWith(".svg")) return null;
      const [, attributes = "", body = ""] = readFileSync(id, "utf8").match(/<svg([^>]*)>([\s\S]*)<\/svg>/) ?? [];
      // React takes attributes by their HTML names too, but no style that is a string.
      const given = [...attributes.matchAll(/(?<=\s)(?!style=)([\w:-]+)="([^"]*)"/g)].map(([, ...pair]) => pair);
      const component = `(props) => h("svg", { ...${JSON.stringify(Object.fromEntries(given))}, ...props, dangerouslySetInnerHTML: { __html: ${JSON.stringify(body)} } })`;
      const exports = isCreateReactApp
        ? `${urlOf(id)} export default url; export const ReactComponent = ${component};`
        : `export default ${component};`;
      return `import { createElement as h } from "react";\n${exports}`;
    },
  };
}

/** Next.js and Astro import an image as an object; without a size, the image keeps its own. */
export function imagePlugin({ dependencies, root }: Project, notes: string[]): Plugin | undefined {
  if (!("next" in dependencies) && !("astro" in dependencies)) return;
  const sizes = path.join(packageDirectory("next", root) ?? "", "dist/compiled/image-size/index.js");
  const sizeOf = (id: string): { width?: number; height?: number } => {
    try {
      return existsSync(sizes) ? createRequire(import.meta.url)(sizes)(readFileSync(id)) : {};
    } catch {
      notes.push(`${pathIn(root, id)} has no size to read. In Git LFS? Run: git lfs pull`);
      return {};
    }
  };
  return {
    name: "120fps:images",
    enforce: "pre",
    load(id) {
      if (!/\.(png|jpe?g|gif|webp|avif|ico|bmp|svg)$/.test(id)) return null;
      const { width, height } = sizeOf(id);
      return `${urlOf(id)} export default { src: url, width: ${width}, height: ${height}, blurDataURL: url };`;
    },
  };
}

/** A script that Monaco starts as a worker by its address, which Vite would hand over without what it imports. */
export function workerPlugin(): Plugin {
  const address = /(\besmModuleLocationBundler: \(\) => )new URL\(('[^']+'), import\.meta\.url\)/;
  return {
    name: "120fps:workers",
    enforce: "pre",
    transform: onlyFor({ code: "esmModuleLocationBundler: () => new URL(" }, (code: string) => {
      const [, , file] = code.match(address) ?? [];
      if (!file) return null;
      const worker = JSON.stringify(`${file.slice(1, -1)}?worker&url`);
      return {
        code: `import __worker from ${worker};\n${code.replace(address, "$1new URL(__worker, location.href)")}`,
        map: null,
      };
    }),
  };
}

/** Packages like geist call next/font too. */
export function fontPlugin(notes: string[]): Plugin {
  const googleFonts = new Set<string>();
  const localFile = /(\b(?:src|path)\s*:\s*)["']([^"'\n]+\.(?:woff2?|[ot]tf|eot))["']/g;
  return {
    name: "120fps:fonts",
    enforce: "pre",
    transform: onlyFor({ code: "next/font/" }, (code: string, id: string) => {
      if (id.startsWith("\0")) return null;
      let fonts = code.replace(/import\s*\{([^}]+)\}\s*from\s*["']next\/font\/google["'];?/g, (_, names: string) =>
        names.replace(/(\w+)(?:\s+as\s+(\w+))?\s*,?/g, (_, font: string, local = font) => {
          googleFonts.add(font.replaceAll("_", " "));
          return `const ${local} = (options) => __googleFont(options, "${font}");`;
        }),
      );
      // On the first line, so that every other line keeps its number.
      if (fonts !== code) fonts = `import __googleFont from "next/font/local";${fonts}`;
      if (code.includes("next/font/local")) fonts = fonts.replace(localFile, '$1new URL("./$2", import.meta.url).href');
      return fonts === code ? null : { code: fonts, map: null };
    }),
    generateBundle() {
      if (googleFonts.size)
        notes.push(
          `There is no network while measuring, so these fonts of next/font/google show in a fallback font: ${[...googleFonts].sort().join(", ")}. It is the first of their \`fallback\` option, else sans-serif, serif or monospace.`,
        );
    },
  };
}

export function serverActionPlugin(notes: string[]): Plugin {
  const actions = new Set<string>();
  return {
    name: "120fps:server-actions",
    enforce: "pre",
    transform: onlyFor({ code: "use server" }, (code: string, id: string) => {
      const isOwn = !id.startsWith("\0") && !id.includes("node_modules");
      if (!isOwn || !/^\s*(?:\/\*[\s\S]*?\*\/|\/\/.*\n|\s)*["']use server["']/.test(code)) return null;
      actions.add(id);
      return { code: serverActionStubs(code), map: null };
    }),
    generateBundle(_, output) {
      const used = Object.values(output).flatMap((item) =>
        item.type === "chunk" ? [...actions].sort().flatMap((id) => item.modules[id]?.renderedExports ?? []) : [],
      );
      if (used.length)
        notes.push(
          `Server actions are stubbed: ${used.join("(), ")}(). What your code does with a result is not measured.`,
        );
    },
  };
}

/** Every export of a "use server" module, as a function that reaches no server. */
function serverActionStubs(code: string): string {
  const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const names = new Set(captured(outputText, /\bexports(?:\.|, ")(?!__)(\w+)/g));
  const stub = (name: string, index: number) =>
    `const action${index} = async () => void (window.__fps.calledAction = true); export { action${index} as ${name} };`;
  return [...(code.match(/^export \* from .*/gm) ?? []), ...[...names].map(stub)].join("\n");
}
