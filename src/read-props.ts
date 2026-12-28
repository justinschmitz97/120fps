import { parentPort } from "node:worker_threads";
import { findProject } from "./find-project.js";
import { findSidecar } from "./project.js";
import { synthesizeProps } from "./props.js";

const [file = "", name] = process.argv.slice(3);
const exportName = name || undefined;
const hasScenes = !!(findSidecar(file, "120fps", exportName) ?? findSidecar(file, "stories", exportName));
parentPort?.postMessage(synthesizeProps(file, exportName, findProject(file), { hasScenes }));
