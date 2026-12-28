// Vue projects on webpack, Rspack or the Vue CLI do not have Vite's compiler plugin. As a dependency it would bring Vue into every React project.
export default {
  build: {
    ssr: "node_modules/@vitejs/plugin-vue/dist/index.mjs",
    outDir: "dist/vendor",
    minify: true,
    license: { fileName: "LICENSE.md" },
    rolldownOptions: { output: { entryFileNames: "plugin-vue.js" } },
  },
  ssr: { noExternal: ["vue", /pluginutils/, /^@vue/], resolve: { conditions: ["module"] } },
  define: {
    __VUE_OPTIONS_API__: "false",
    __VUE_PROD_DEVTOOLS__: "false",
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
    "process.env.NODE_ENV": '"production"',
  },
};
