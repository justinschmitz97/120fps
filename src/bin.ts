#!/usr/bin/env node
import { readdirSync, rmSync } from "node:fs";
import * as module from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const [major, minor] = process.versions.node.split(".").map(Number) as [number, number];
if (major < 22 || (major === 22 && minor < 12)) {
  console.error(`120fps needs Node 22.12 or newer. This is ${process.versions.node}.`);
  process.exit(2);
}
// Has to run before anything large is imported.
const cache = path.join(tmpdir(), "120fps-compile-cache");
// Each run adds the project's config, which Vite gives another name every time.
try {
  if (readdirSync(cache, { recursive: true }).length > 400) rmSync(cache, { recursive: true });
} catch {
  // Not there yet, or another run is using it.
}
module.enableCompileCache(cache);
// On a busy machine, one bundler thread per core keeps the cores spinning: up to 30 s of CPU time for nothing.
process.env.RAYON_NUM_THREADS ??= "4";
await import("./cli.js");
