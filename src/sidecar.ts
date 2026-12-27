import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { findProject, sidecarStem } from "./project.js";
import { ICON } from "./prop-code.js";
import { synthesizeProps } from "./props.js";
import { UserError } from "./types.js";
import { TEXT_ELEMENT } from "./value-writer.js";

/** Nobody edits more than that; it is a library's own object, like the `control` of a form. */
const MAX_VALUE_LENGTH = 1500;

/** Writes the made-up props next to the component as code to edit, and returns the file. */
export function writeSidecar(file: string, exportName?: string): string {
  const { dir, ext } = path.parse(file);
  const name = sidecarStem(file, exportName);
  const project = findProject(file);
  const isVue = project.framework === "vue";
  const sidecar = path.join(dir, `${name}.120fps${ext === ".vue" ? ".ts" : ext}`);
  if (existsSync(sidecar))
    throw new UserError(`${path.basename(sidecar)} already exists. Edit the props in it, or delete it first.`);
  const made = synthesizeProps(file, exportName, project);
  // A default export has no name here, and a component is written in PascalCase.
  const named = made.exportName === "default" ? name : made.exportName;
  const component = named.replace(/(^|[-_.])(\w)/g, (_, __, letter: string) => letter.toUpperCase());
  const lines: string[] = [];
  const unclear: string[] = [];
  for (const [key, value] of made.props) {
    const code = value
      .replaceAll(ICON, isVue ? ICON : '() => <svg width="16" height="16"><circle cx="8" cy="8" r="6" /></svg>')
      .replaceAll(TEXT_ELEMENT, isVue ? TEXT_ELEMENT : "<span>Text</span>");
    const field = /^[\w$]+$/.test(key) ? key : JSON.stringify(key);
    // A parameter would need a type that this file does not know.
    if (/\b(any|lib)\(|\(item\b/.test(code) || code.length > MAX_VALUE_LENGTH) unclear.push(key);
    else lines.push(`  ${field}: ${code.replace(/"([A-Za-z_$][\w$]*)": /g, "$1: ")},`);
  }
  if (unclear.length) lines.push(`  // Made up, because the types do not say enough: ${unclear.join(", ")}`);
  const code = [
    ...(lines.some((line) => line.includes("h(")) ? [`import { h } from "vue";\n`] : []),
    `// Props for ${name}. What you leave out is made up.`,
    ...(isVue
      ? []
      : [`// For children or state, export a component instead: export default () => <${component}>…</${component}>`]),
    "export default {",
    ...lines,
    "};\n",
  ];
  writeFileSync(sidecar, code.join("\n"));
  return sidecar;
}
