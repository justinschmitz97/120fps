import { execFileSync } from "node:child_process";

export function git(...args: string[]): string {
  return execFileSync("git", ["-c", "core.quotepath=off", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 1 << 28,
  });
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
