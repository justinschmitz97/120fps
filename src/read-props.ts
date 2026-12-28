import { parentPort } from "node:worker_threads";
import { changesSince } from "./changes.js";
import { findProject } from "./find-project.js";
import { findSidecar } from "./project.js";
import { propsForBoth } from "./props.js";

const [file = "", ref, name] = process.argv.slice(3);
const exportName = name || undefined;
const hasScenes = !!(findSidecar(file, "120fps", exportName) ?? findSidecar(file, "stories", exportName));
const overlay = ref ? changesSince(ref).overlay : undefined;
parentPort?.postMessage(propsForBoth(file, exportName, findProject(file), hasScenes, overlay));
