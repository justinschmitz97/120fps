import { writeFileSync } from "node:fs";

export default {
  plugins: [
    {
      name: "generator",
      buildStart() {
        writeFileSync("tracked.txt", "overwritten by a plugin\n");
        writeFileSync("generated.d.ts", "export {};\n");
      },
      // Without the plugin Pair.tsx does not build, which shows that it ran.
      resolveId: (id: string) => (id === "virtual:title" ? "\0title" : null),
      load: (id: string) => (id === "\0title" ? `export default "Pair";` : null),
    },
  ],
};
