import path from "node:path";
import type { Plugin, Rollup } from "vite";
import { modulesAt } from "./component-files.js";
import { captured, contentOf, foldersUpTo, isFile, onlyFor, pathIn, posix, RUNTIME, source } from "./files.js";
import { installing } from "./packages.js";
import { mappedPaths } from "./project.js";
import type { Project } from "./types.js";

const UNWRITTEN = "\0unwritten:";
const withoutEnding = (file: string) => file.replace(/\.[mc]?[jt]sx?$/, "");

/** The paths without patterns in the .gitignore files that count for a folder. */
function ignoredIn(folder: string, { workspace }: Project): string[] {
  return foldersUpTo(workspace, folder).flatMap((from) =>
    (contentOf(path.join(from, ".gitignore")) ?? "")
      .split(/\r?\n/)
      .map((line) => withoutEnding(line.trim().replace(/^(\*\*)?\/|\/$/g, "")))
      .filter((line) => line && !/[*!#?[]/.test(line))
      .map((line) => posix(path.join(from, line))),
  );
}

/** How to write what stand-ins were needed for, which is then the first thing to do about an error. */
export const writingIt = (notes: string[]) =>
  captured(notes.join("\n"), /^Not generated yet, so .*?\. ((?:Run|Build|It)\b.*)/gm)[0];

/** Code that a tool generates, and that Git ignores, is missing in a fresh checkout: a stand-in lets the rest be measured. */
export function unwrittenPlugin(project: Project, notes: string[]): Plugin {
  const known = new Map<string, string[]>();
  const ignoredFrom = (folder: string) => {
    const ignored = known.get(folder) ?? ignoredIn(folder, project);
    known.set(folder, ignored);
    return ignored;
  };
  const standIn = (file: string, what: string, fix: string) => {
    const start = "Not generated yet, so measured with stand-ins: ";
    const index = notes.findIndex((note) => note.startsWith(start) && note.endsWith(`. ${fix}`));
    if (index < 0) notes.push(`${start}${what}. ${fix}`);
    else if (!notes[index]?.includes(` ${what}`))
      notes[index] = notes[index]?.replace(start, `${start}${what}, `) ?? "";
    return `${UNWRITTEN}${posix(file)}`;
  };
  return {
    name: "120fps:unwritten",
    enforce: "pre",
    resolveId: onlyFor(
      { id: /^(\.prisma\/|[.@~\w#/])/ },
      async function (this: Rollup.PluginContext, id: string, importer = "") {
        const isPrisma = id.startsWith(".prisma/");
        if (!importer || (!isPrisma && (importer.includes("node_modules") || importer.startsWith("\0")))) return null;
        if (/\.(?![mc]?[jt]sx?$)\w+$/.test(id)) return null;
        const ignored = ignoredFrom(path.dirname(importer)).filter((one) => id.includes(path.posix.basename(one)));
        // Asked for every import, so the rest has to be rare.
        if (!isPrisma && !ignored.length) return null;
        const isIgnored = (file: string) =>
          ignored.some((one) => `${withoutEnding(posix(file))}/`.startsWith(`${one}/`));
        const isRelative = id.startsWith(".");
        // Vite has put paths in place of its aliases by now, some from its root on.
        const mapped = path.isAbsolute(id)
          ? [path.resolve(id), path.join(project.root, id)]
          : mappedPaths(id, importer);
        const targets = isRelative ? [path.resolve(path.dirname(importer), id)] : mapped;
        const missing = targets.find((target) => !modulesAt(withoutEnding(target)).some(isFile) && isIgnored(target));
        if (!missing && !isPrisma) return null;
        if (await this.resolve(id, importer, { skipSelf: true }).catch(() => null)) return null;
        if (isPrisma) return standIn(id, "Prisma's client", "Run: npx prisma generate");
        const { fix = "Run the script of your project that writes them." } = isRelative
          ? installing(id, project, path.dirname(importer))
          : {};
        return standIn(String(missing), pathIn(project.workspace, String(missing)), fix);
      },
    ),
    load: onlyFor({ id: /^\0unwritten:/ }, (id: string) => ({
      code: `module.exports = require(${source(path.join(RUNTIME, "unwritten.js"))}).unwritten(${JSON.stringify(path.posix.parse(id).name)});`,
      moduleType: "js" as const,
    })),
  };
}
