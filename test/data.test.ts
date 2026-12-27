import { describe, expect, it } from "vitest";
import { expectAll, react, VUE } from "./apps.js";
import { installed } from "./files.js";

const HOOKS = `import { createContext, createElement, useContext, useEffect, useState } from "react";\n`;
const REQUESTS =
  "What requests ask for is made up, since no server answers here. For real data, stub fetch in 120fps.setup.tsx.";
const madeUp = (context: string) => `Values of ${context} are made up, since nothing sets them here.`;
/** Shows nothing until it has rows with a title each. */
const rows = (setup: string, imports = "") => `${HOOKS}${imports}
export default function Card() {
  ${setup}
  if (!rows?.length || !rows[0].title) return null;
  return <ul>{rows.map((row: any, i: number) => <li key={i}>{row.title}</li>)}</ul>;
}
`;
const EMPTY = expect.stringMatching(/^It renders nothing with what /);

describe.concurrent("a component that shows nothing without its app's data", { timeout: 600_000 }, () => {
  it("gets made-up data from React's sources, and the report says so", () =>
    expectAll({
      requested: [
        {
          ...react(),
          "Card.tsx": rows(`const [rows, setRows] = useState<any>();
  useEffect(() => void fetch("/api/posts").then((answer) => answer.json()).then(setRows), []);`),
        },
        "pass",
        REQUESTS,
      ],
      byXhr: [
        {
          ...react(),
          "Card.tsx": rows(`const [rows, setRows] = useState<any>();
  useEffect(() => {
    const request = new XMLHttpRequest();
    request.open("GET", "/api/posts");
    request.responseType = "json";
    request.onload = () => setRows(request.response);
    request.send();
  }, []);`),
        },
        "pass",
        REQUESTS,
      ],
      queried: [
        {
          ...react(),
          ...installed(
            "@tanstack/react-query",
            `export class QueryClient { defaultQueryOptions(options) { return options; } }
export const useQuery = (options) => ({ data: new QueryClient().defaultQueryOptions(options).initialData?.() });`,
          ),
          "Card.tsx": rows(
            `const { data: rows } = useQuery({ queryKey: ["posts"] });`,
            `import { useQuery } from "@tanstack/react-query";`,
          ),
        },
        "pass",
        REQUESTS,
      ],
      ownContext: [
        {
          ...react(),
          "posts.ts": `${HOOKS}const PostsContext = createContext<{ posts: { title: string }[] }>({ posts: [] });
export const usePosts = () => useContext(PostsContext).posts;`,
          "Card.tsx": rows("const rows = usePosts();", `import { usePosts } from "./posts";`),
        },
        "pass",
        madeUp("PostsContext"),
      ],
      ofPackage: [
        {
          ...react(),
          ...installed(
            "records",
            `${HOOKS}export const RecordContext = createContext(undefined);
export const useRecordContext = () => useContext(RecordContext);`,
            { type: "module", main: "index.js", types: "index.d.ts" },
          ),
          "node_modules/records/index.d.ts": `import type { Context } from "react";
export declare const RecordContext: Context<{ rows: { title: string }[] } | undefined>;
export declare function useRecordContext(): { rows: { title: string }[] } | undefined;`,
          "Card.tsx": rows("const rows = useRecordContext()?.rows;", `import { useRecordContext } from "records";`),
        },
        "pass",
        madeUp("RecordContext"),
      ],
      inStore: [
        {
          ...react(),
          ...installed(
            "react-redux",
            `${HOOKS}export const ReactReduxContext = createContext({ store: { getState: () => ({ blog: { posts: [], error: null } }) } });
export const useSelector = (select) => select(useContext(ReactReduxContext).store.getState());`,
          ),
          "Card.tsx": rows(
            `const rows = useSelector((state: any) => (state.blog.error ? null : state.blog.posts));`,
            `import { useSelector } from "react-redux";`,
          ),
        },
        "pass",
        "What the Redux store does not have yet is made up. For real data, dispatch it in the setup() of 120fps.setup.tsx.",
      ],
      // Whoever writes a setup file decides what is there.
      withSetup: [
        {
          ...react(),
          "120fps.setup.tsx": "export default ({ children }: any) => children;\n",
          "posts.ts": `${HOOKS}export const PostsContext = createContext<{ title: string }[]>([]);`,
          "Card.tsx": rows("const rows = useContext(PostsContext);", `import { PostsContext } from "./posts";`),
        },
        "skip",
        EMPTY,
      ],
      // The number of a step that cannot work with it is worth nothing, and that is not the component's fault.
      failing: [
        {
          ...react(),
          "Card.tsx": `${HOOKS}export default function Card() {
  const [rows, setRows] = useState<any>();
  useEffect(() => void fetch("/api/posts").then((answer) => answer.json()).then(setRows), []);
  if (!rows) return null;
  return <button onClick={() => { throw new Error("no such post"); }}>{rows[0].title}</button>;
}`,
        },
        "pass",
        REQUESTS,
        expect.stringMatching(
          /^click .* does not work with the made-up data, so its number is not usable: "no such post"$/,
        ),
      ],
    }));

  it("gets what the loader of its route returns, by its types", () => {
    const loader = `export const loader = async (): Promise<Response | { posts: { title: string; at: Date }[] }> => ({ posts: [] });\n`;
    const shows = "<ul>{posts.map(({ title, at }) => <li key={title}>{title.trim()} {at.toISOString()}</li>)}</ul>;";
    return expectAll({
      byHook: [
        {
          ...react(),
          ...installed(
            "react-router",
            `${HOOKS}const Data = createContext(null);
export const createMemoryRouter = ([{ children: [page] }]) => page;
export const RouterProvider = ({ router }) => createElement(Data.Provider, { value: router.loader() }, router.element);
export const useLoaderData = () => { const data = useContext(Data); if (!data) throw new Error("useLoaderData must be used within a data router."); return data; };`,
          ),
          "Card.tsx": `import { useLoaderData } from "react-router";\n${loader}export default () => {
  const { posts } = useLoaderData();
  if (posts.length !== 20) throw new Error(posts.length);
  return ${shows}
};\n`,
        },
        "pass",
        "Wrapped in providers from react-router, without your loader's data.",
      ],
      byProp: [
        {
          ...react(),
          "Card.tsx": `// @ts-ignore\nimport type { Route } from "./+types/Card";\n${loader}export default ({ loaderData: { posts } }: Route.ComponentProps) => ${shows}\n`,
        },
        "pass",
      ],
    });
  });

  it("gets lists for the empty Pinia stores of a Vue app", () =>
    expectAll({
      stores: [
        {
          ...VUE,
          ...installed(
            "pinia",
            `import { reactive } from "vue";
const plugins = [];
const pinia = { state: { value: {} }, use: (plugin) => plugins.push(plugin), install(app) { pinia._a = app; app.config.globalProperties.$pinia = pinia; } };
export const createPinia = () => pinia;
export const setActivePinia = () => {};
export const getActivePinia = () => pinia;
export const defineStore = (id, { state }) => () => {
  if (pinia.state.value[id]) return pinia.state.value[id];
  const store = (pinia.state.value[id] = reactive(state()));
  for (const plugin of plugins) plugin({ store: Object.assign(Object.create(null), { $id: id, $state: store }) });
  return store;
};`,
          ),
          "Card.vue": `<script setup>
import { defineStore } from "pinia";
const store = defineStore("main", { state: () => ({ clients: [], page: 1 }) })();
</script>
<template><table><tr v-for="client in store.clients"><td>{{ client.name.trim() }}</td></tr></table></template>
`,
        },
        "pass",
        "Made up, since they are empty here: clients of the store main.",
      ],
    }));
});
