import { svelte } from "@sveltejs/vite-plugin-svelte";
import { createServer, type Plugin } from "vite";
import { defineConfig } from "vitest/config";

/** Puts the finished page, its styles and its font into the HTML, so it can be read before any script has loaded. */
function prerender(): Plugin {
  return {
    name: "prerender",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      async handler(html, { path, bundle = {} }) {
        // Storybook builds its own page with this config
        if (path !== "/index.html") return;

        const server = await createServer({
          configFile: false,
          plugins: [svelte()],
          server: { middlewareMode: true, ws: false },
          appType: "custom",
          logLevel: "error",
        });
        const { render } = await server.ssrLoadModule("svelte/server");
        const { default: Page } = await server.ssrLoadModule("/src/landing/OneKeystroke.svelte");
        const { body } = render(Page);
        await server.close();

        const font = Object.keys(bundle).find((file) => file.includes("geist-latin-wght"));
        return html
          .replace(/<link rel="stylesheet"[^>]*href="\/([^"]+)">/, (_, file) => {
            const sheet = bundle[file];
            if (sheet?.type !== "asset" || !font) throw new Error("The styles or the font of the page are missing");
            return `<link rel="preload" as="font" type="font/woff2" href="/${font}" crossorigin>\n    <style>${sheet.source}</style>`;
          })
          .replace('<div id="page"></div>', () => `<div id="page">${body}</div>`);
      },
    },
  };
}

export default defineConfig({
  plugins: [svelte(), prerender()],
  build: { outDir: "dist/page" },
  // without it Vitest loads the server build of Svelte, which cannot mount
  resolve: process.env.VITEST ? { conditions: ["browser"] } : undefined,
  test: { environment: "jsdom", include: ["src/**/*.test.ts"] },
});
