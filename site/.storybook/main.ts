import type { StorybookConfig } from "@storybook/svelte-vite";

export default {
  framework: "@storybook/svelte-vite",
  stories: ["../stories/*.stories.svelte"],
  addons: ["@storybook/addon-a11y"],
  core: { disableTelemetry: true },
} satisfies StorybookConfig;
