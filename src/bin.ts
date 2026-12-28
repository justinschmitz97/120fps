#!/usr/bin/env node
import * as module from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const [major, minor] = process.versions.node.split(".").map(Number) as [number, number];
if (major < 22 || (major === 22 && minor < 12)) {
  console.error(`120fps needs Node 22.12 or newer. This is ${process.versions.node}.`);
  process.exit(2);
}
// Has to run before anything large is imported.
module.enableCompileCache(path.join(tmpdir(), "120fps-compile-cache"));
// On a busy machine, one bundler thread per core keeps the cores spinning: up to 30 s of CPU time for nothing.
process.env.RAYON_NUM_THREADS ??= "4";
// Each of these holds on to memory of its own: with one per core, twenty components in a run took 1.8 GB in place of 1.2.
process.env.ROLLDOWN_WORKER_THREADS ??= "4";
const [, , command, ...rest] = process.argv;
if (command === "mcp" && !rest.length) await import("./mcp.js");
else if (command === "mcp-keeper") (await import("./keeper.js")).keepWorker();
else if (command === "read-props") await import("./read-props.js");
else await import(command === "mcp-worker" ? "./worker.js" : "./cli.js");
