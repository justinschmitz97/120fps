import type { Preview } from "@storybook/svelte-vite";
import "../src/styles.css";

export default {
  parameters: {
    layout: "centered",
    backgrounds: {
      options: {
        panel: { name: "Panel", value: "var(--panel)" },
        void: { name: "Void", value: "var(--void)" },
      },
    },
  },
  initialGlobals: { backgrounds: { value: "panel" } },
} satisfies Preview;
