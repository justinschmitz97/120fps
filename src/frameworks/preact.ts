import type { Framework } from "./index.js";
import { react } from "./react.js";

/** Stands in for React. */
export const preact: Framework = {
  ...react,
  name: "Preact",
  packages: ["preact"],
  config: { ...react.config, resolve: { alias: [{ find: /^react(-dom)?(?=\/|$)/, replacement: "preact/compat" }] } },
};
