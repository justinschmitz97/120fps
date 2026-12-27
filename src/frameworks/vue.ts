import type { Framework } from "./index.js";

export const vue: Framework = {
  id: "vue",
  name: "Vue",
  packages: ["vue", "nuxt"],
  oldest: 3,
  ending: "vue",
  mounts: /\bcreate(SSR)?App\s*\(/,
  entries: ["{,app/}app.vue"],
  layouts: [[/[\\/]app\.vue$/, /^(routes|pages)[\\/]/]],
  h: `import { h } from "vue";`,
};
