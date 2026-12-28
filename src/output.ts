import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Rollup } from "vite";
import { unresolvedImport } from "./build-error.js";
import { Chunk } from "./chunk.js";
import { contentOf, isFile, packageOf, pathOf, RUNTIME } from "./files.js";
import type { Reachable } from "./harness.js";
import type { Bundle, BundleInput, Overlay } from "./types.js";

type Output = Rollup.RollupOutput["output"];

export function assemble(
  output: Output,
  { file, project, overlay }: BundleInput,
  reachable: Reachable,
  notes: string[],
  publicDir: string,
  missed: string[],
): Omit<Bundle, "sheets"> {
  const { assets, chunks } = filesOf(output, { file, project });
  const sheets = [...assets.keys()].flatMap((name) =>
    name.endsWith(".css") ? `<link rel="stylesheet" href="${name}">` : [],
  );
  const served = [...(project.framework.served?.(project) ?? []), { from: publicDir, at: "/" }];
  const isOwn = (id: string) => path.isAbsolute(id) && !packageOf(id);
  // The search for causes goes through all files again and again.
  const sources = new Map<string, string>();
  return {
    assets,
    publicFile: (name) =>
      served
        .map(({ from, at }) => ({ from, rest: path.posix.relative(at, name) }))
        .map(({ from, rest }) => (rest.startsWith("..") ? "" : path.join(from, rest)))
        .map((file) => overlay?.read(file) ?? (isFile(file) ? readFileSync(file) : undefined))
        .find(Boolean),
    packages: weigh(output, reachable),
    // What the page asks for later, and what is not known, tells the versions apart as well.
    fingerprint: [fingerprintOf(output), ...missed, ...served.flatMap(({ from }) => changedIn(from, overlay))].join(
      " ",
    ),
    missed,
    notes,
    serverFile: [...reachable].find(([id]) => id.includes("__vite-browser-external"))?.[1].importer,
    html: `<!doctype html><html><head><meta charset="utf-8"><style>:where(html,body,#root){height:100%}</style>${sheets.join("")}</head><body><div id="root"></div><script type="module" src="/entry.js"></script></body></html>`,
    framework: project.framework,
    // The script, template and styles of a .vue file are modules of their own.
    files: [...new Set([...reachable.keys()].filter(isOwn).map((id) => path.normalize(pathOf(id))))],
    sourceOf(file) {
      if (!sources.has(file)) sources.set(file, overlay?.get(file) ?? contentOf(file) ?? "");
      return sources.get(file) ?? "";
    },
    locate(asset, line, column) {
      const { originalSource, originalLine = 0 } = chunks.get(asset)?.locate(line, column) ?? {};
      if (!originalSource) return;
      const directory = path.join(project.root, "dist", path.dirname(asset));
      const file = path.resolve(directory, originalSource.replace(/^file:\/\/\//, ""));
      const external = file.startsWith(RUNTIME) ? "120fps" : packageOf(file);
      return { file, line: originalLine + 1, ...(external && { external }) };
    },
  };
}

const changedIn = (folder: string, overlay?: Overlay) =>
  overlay?.changed.filter((file) => file === folder || file.startsWith(folder + path.sep)) ?? [];

/** Vue names the scope of a file after all of its text, comments included. */
function fingerprintOf(output: Output): string {
  const hash = createHash("sha1");
  // A comment moves the lines after it, which only shows in the source maps.
  for (const item of output.filter(({ fileName }) => !fileName.endsWith(".map"))) {
    const content = item.type === "chunk" ? item.code : item.source;
    hash.update(typeof content === "string" ? content.replace(/\bdata-v-\w+/g, "data-v") : content);
  }
  return hash.digest("hex");
}

function filesOf(output: Output, { file, project }: Pick<BundleInput, "file" | "project">) {
  const assets = new Map<string, string | Uint8Array>();
  const chunks = new Map<string, Chunk>();
  for (const item of output) {
    const name = `/${item.fileName}`;
    assets.set(name, item.type === "chunk" ? item.code : item.source);
    if (item.type !== "chunk") continue;
    const unresolved = item.imports.find((from) => !output.some(({ fileName }) => fileName === from));
    if (unresolved) throw unresolvedImport(unresolved, [file, ...Object.keys(item.modules)], project);
    if (!item.map) continue;
    const chunk = new Chunk(item.code, item.map);
    chunks.set(name, chunk);
    assets.set(name, chunk.code);
  }
  return { assets, chunks };
}

function weigh(output: Output, reachable: Reachable): Bundle["packages"] {
  const packages: Bundle["packages"] = new Map();
  const parts = output.flatMap((item) =>
    item.type === "chunk"
      ? Object.entries(item.modules).map(([id, module]) => ({ id, module, isIn: item.fileName === "entry.js" }))
      : [],
  );
  for (const { id, module, isIn } of parts) {
    const origin = reachable.get(id);
    if (!origin) continue;
    const name = packageOf(id) ?? pathOf(id);
    const { bytes, through, isFirst } = packages.get(name) ?? { bytes: 0, through: origin.through, isFirst: false };
    packages.set(name, { bytes: bytes + module.renderedLength, through, isFirst: isFirst || isIn });
  }
  return packages;
}
