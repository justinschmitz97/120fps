import { execFileSync } from "node:child_process";

export function git(...args: string[]): string {
  return execFileSync("git", ["-c", "core.quotepath=off", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 1 << 28,
  });
}

/** Not text, as images are not. */
export const bytesAt = (top: string, base: string, name: string): Buffer =>
  execFileSync("git", ["-C", top, "cat-file", "blob", `${base}:${name}`], { maxBuffer: 1 << 28 });

/** In one go, since on Windows each start of Git takes as long as a small build. */
export function contentsAt(top: string, base: string, names: string[]): Map<string, string> {
  const input = names.map((name) => `${base}:${name}\n`).join("");
  const answer = execFileSync("git", ["-C", top, "cat-file", "--batch"], { input, maxBuffer: 1 << 28 });
  const contents = new Map<string, string>();
  let end = 0;
  for (const name of names) {
    const start = answer.indexOf("\n", end) + 1;
    // "<hash> blob <size>", or only that there is none.
    const size = /^\w+ blob (\d+)$/.exec(answer.toString("utf8", end, start - 1))?.[1];
    end = start + (size ? Number(size) + 1 : 0);
    if (size) contents.set(name, answer.toString("utf8", start, end - 1));
  }
  return contents;
}

export const linesOf = (top: string, ...args: string[]) => git("-C", top, ...args).match(/.+/g) ?? [];

export function attempt(...args: string[]): string | undefined {
  try {
    return git(...args).trim();
  } catch {
    // A ref or a repository that git does not know: the callers say which.
    return;
  }
}

/** A pull request checkout only has the remote branches. */
export const baseOf = (ref: string) =>
  attempt("merge-base", ref, "HEAD") ?? attempt("merge-base", `origin/${ref}`, "HEAD");

export const mainBranch = () => ["main", "master"].find(baseOf);
