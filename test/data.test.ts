import { describe, expect, it } from "vitest";
import { expectAll, react, describeApps } from "./apps.js";
import { commitAll, installed, measure, shown, tempDir, write } from "./files.js";

const HOOKS = `import { createContext, createElement, useContext, useEffect, useState } from "react";\n`;
const answered = (request: string, stub = "fetch") =>
  `What requests ask for is made up, since no server answers here. For real data, stub ${stub} in 120fps.setup.tsx for: ${request}.`;
const REQUESTS = answered("GET /api/posts");
const madeUp = (context: string) => `Values of ${context} are made up, since nothing sets them here.`;
/** Shows nothing until it has rows with a title each. */
const rows = (setup: string, imports = "") => `${HOOKS}${imports}
export default function Card() {
  ${setup}
  if (!rows?.length || !rows[0].title) return null;
  return <ul>{rows.map((row: any, i: number) => <li key={i}>{row.title}</li>)}</ul>;
}
`;
const LOADING = "Only a loading state was measured.";
const open = (request: string) =>
  `No network here. To measure with data, stub fetch in 120fps.setup.tsx for: ${request}.`;
/** Fetches `/api/posts` with `answered` as what it does with the answer, and shows `shows` once `rows` are there. */
const fetches = (answered: string, shows: string, asked = '"/api/posts"') => `${HOOKS}export default function Card() {
  const [rows, setRows] = useState<any>();
  const [problem, setProblem] = useState("");
  useEffect(() => void fetch(${asked})${answered}.then(setRows, (error) => setProblem(String(error))), []);
  if (problem) return <div><h2>Oops</h2><p>{problem}</p></div>;
  if (!rows) return <p>Loading...</p>;
  return ${shows};
}
`;
const JSON_BODY = ".then((answer) => answer.json())";
const TITLES = "<ul>{rows.map((row: any, i: number) => <li key={i}>{row.title}</li>)}</ul>";
const EMPTY = expect.stringMatching(/^It renders nothing with what /);

describe.concurrent("a component that shows nothing without its app's data", { timeout: 600_000 }, () => {
  describeApps("gets made-up data from React's sources, and the report says so", {
    "for requests and queries": {
      requested: [
        {
          ...react(),
          "Card.tsx": rows(`const [rows, setRows] = useState<any>();
  useEffect(() => void fetch("/api/posts").then((answer) => answer.json()).then(setRows), []);`),
        },
        "pass",
        REQUESTS,
      ],
      besideHeading: [
        {
          ...react(),
          "Card.tsx": `${HOOKS}export default function Card() {
  const [rows, setRows] = useState<{ title: string }[]>([]);
  useEffect(() => void fetch("/api/posts").then((answer) => answer.json()).then(setRows), []);
  return <section><h2>Posts</h2><ul>{rows.map((row) => <li key={row.title}>{row.title}</li>)}</ul></section>;
}
`,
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
        answered("GET /api/posts", "XMLHttpRequest"),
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
        answered("the query posts"),
      ],
    },
    "for contexts, stores and setup files": {
      closedContext: [
        {
          ...react(),
          "posts.ts": `${HOOKS}export const PostsContext = createContext<{ isPickerOpen: boolean; isBusy: boolean; posts: { title: string }[] }>({ isPickerOpen: false, isBusy: false, posts: [] });`,
          "Card.tsx": rows(
            "const { isPickerOpen, isBusy, posts } = useContext(PostsContext);\n  const rows = isPickerOpen && !isBusy && posts;",
            `import { PostsContext } from "./posts";`,
          ),
        },
        "pass",
        madeUp("PostsContext"),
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
      ofFunction: [
        {
          ...react(),
          "money.ts": `${HOOKS}export const MoneyContext = createContext<((amount: number) => string) | null>(null);\nexport const useMoney = () => useContext(MoneyContext)!;`,
          "Card.tsx": `import { useMoney } from "./money";\nexport default () => { const money = useMoney(); return <p>{money(1)}</p>; };\n`,
        },
        "pass",
        madeUp("MoneyContext"),
      ],
      withTheme: [
        {
          ...react(),
          "120fps.setup.tsx": `export default ({ children }: any) => <div className="dark">{children}</div>;\n`,
          "posts.ts": `${HOOKS}export const PostsContext = createContext<{ title: string }[]>([]);`,
          "Card.tsx": rows("const rows = useContext(PostsContext);", `import { PostsContext } from "./posts";`),
        },
        "pass",
        madeUp("PostsContext"),
        "Wrapped in providers from 120fps.setup.tsx.",
      ],
      // Whoever sets up data decides what is there.
      withSetup: [
        {
          ...react(),
          "120fps.setup.tsx": "export const setup = () => {};\n",
          "posts.ts": `${HOOKS}export const PostsContext = createContext<{ title: string }[]>([]);`,
          "Card.tsx": rows("const rows = useContext(PostsContext);", `import { PostsContext } from "./posts";`),
        },
        "skip",
        EMPTY,
      ],
      asText: [
        {
          ...react(),
          "Card.tsx": fetches(
            `.then(async (answer) => {
    if (!answer.headers.get("content-type")?.includes("application/json")) throw new Error("no JSON");
    return JSON.parse(await answer.text());
  })`,
            TITLES,
          ),
        },
        "pass",
        REQUESTS,
      ],
    },
  });

  it("gets what the loader of its route returns, by its types", () => {
    const loader = `export const loader = async (): Promise<Response | { posts: { title: string; at: Date }[] }> => ({ posts: [] });\n`;
    const ROUTER = installed(
      "react-router",
      `${HOOKS}const Data = createContext(null);
export const createMemoryRouter = ([{ children: [page] }]) => page;
export const RouterProvider = ({ router }) => createElement(Data.Provider, { value: router.loader() }, router.element);
export const useLoaderData = () => { const data = useContext(Data); if (!data) throw new Error("useLoaderData must be used within a data router."); return data; };`,
    );
    const shows = "<ul>{posts.map(({ title, at }) => <li key={title}>{title.trim()} {at.toISOString()}</li>)}</ul>;";
    return expectAll({
      byHook: [
        {
          ...react(),
          ...ROUTER,
          "Card.tsx": `import { useLoaderData } from "react-router";\n${loader}export default () => {
  const { posts } = useLoaderData();
  if (posts.length !== 20) throw new Error(posts.length);
  return ${shows}
};\n`,
        },
        "pass",
        "Wrapped in providers from react-router, without your loader's data.",
      ],
      // A part of the page, which says itself what it gets.
      byCast: [
        {
          ...react(),
          ...ROUTER,
          "Card.tsx": `import { useLoaderData } from "react-router";\nexport default () => {
  const { posts } = useLoaderData() as { posts: { title: string; at: Date }[] };
  return ${shows}
};\n`,
        },
        "pass",
        "Wrapped in providers from react-router, without your loader's data.",
      ],
      byRoute: [
        {
          ...react({ "@tanstack/react-router": "*" }),
          ...installed(
            "@tanstack/react-router",
            `export const createRootRoute = () => {}, createMemoryHistory = () => {}, createRouter = () => ({});
export const RouterContextProvider = ({ children }) => children;
const closed = () => { throw new Error("Invariant failed"); };
export const createFileRoute = () => (options) => ({ options, useLoaderData: closed, useParams: closed });`,
          ),
          "Card.tsx": `import { createFileRoute } from "@tanstack/react-router";\n${loader}
export const Route = createFileRoute("/$id")({ loader: () => loader(), component: Posts });
function Posts() {
  const { id } = Route.useParams();
  const posts = Route.useLoaderData({ select: (data: { posts: { title: string; at: Date }[] }) => data.posts });
  if (posts.length !== 20 || !id) throw new Error(posts.length);
  return ${shows}
}\n`,
        },
        "pass",
        "What Route.useParams(), Route.useLoaderData() returns is made up, since the route is not open here.",
      ],
      byShell: [
        {
          ...react(),
          ...installed("@tanstack/react-start", "export const createRootRoute = (options) => ({ options });"),
          "Card.tsx": `import { createRootRoute } from "@tanstack/react-start";
export const Route = createRootRoute({ shellComponent: Shell });
function Shell({ children }: { children: string }) { return <html><body><p>{children}</p></body></html>; }\n`,
        },
        "pass",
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

  describeApps("gets none that decides the verdict", {
    "as a store and a paged answer hand it out": {
      // As in a store, what has not changed stays the same object.
      afterDispatch: [
        {
          ...react(),
          ...installed(
            "react-redux",
            `import { createContext, useContext, useSyncExternalStore } from "react";
let state = { count: 0, blog: { posts: [] } };
const listeners = new Set();
export const store = {
  getState: () => state,
  subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
  dispatch: () => { state = { ...state, count: state.count + 1 }; listeners.forEach((listener) => listener()); },
};
export const ReactReduxContext = createContext({ store });
export const useSelector = (select) => {
  const { store } = useContext(ReactReduxContext);
  return useSyncExternalStore(store.subscribe, () => select(store.getState()));
};`,
          ),
          "Card.tsx": `import { useRef } from "react";
import { store, useSelector } from "react-redux";
export default function Card() {
  const rows = useSelector((state: any) => state.blog.posts);
  const count = useSelector((state: any) => state.count);
  const first = useRef(rows);
  if (!rows.length) return null;
  if (first.current !== rows) throw new Error("another list");
  return <button onClick={() => store.dispatch()}>{count} {rows[0].title}</button>;
}
`,
        },
        "pass",
        "What the Redux store does not have yet is made up. For real data, dispatch it in the setup() of 120fps.setup.tsx.",
      ],
      lastPage: [
        {
          ...react(),
          "Card.tsx": fetches(
            JSON_BODY,
            `<section><h2>Posts</h2><button onClick={async () => {
    let cursor = "";
    do cursor = (await fetch("/api/posts?cursor=" + cursor).then((answer) => answer.json())).nextCursor;
    while (cursor);
    setRows({ ...rows, isCounted: true });
  }}>{rows.isCounted ? "Counted" : "Count"}</button></section>`,
          ),
        },
        "pass",
        REQUESTS,
      ],
    },
    "where the component then reports an error or throws": {
      errorOfContext: [
        {
          ...react(),
          "posts.ts": `${HOOKS}export interface Posts { posts: { title: string }[]; loading: boolean; error: string | null }
const PostsContext = createContext<Posts>({ posts: [], loading: true, error: null });
export const usePosts = () => useContext(PostsContext);`,
          "Card.tsx": `import { usePosts } from "./posts";
export default function Card() {
  const { posts, loading, error } = usePosts();
  if (error) return <div><h2>Oops</h2><p>{error}</p></div>;
  if (loading) return <p>Loading...</p>;
  return <ul>{posts.map((post) => <li key={post.title}>{post.title}</li>)}</ul>;
}
`,
        },
        "pass",
        madeUp("PostsContext"),
      ],
      brokenStep: [
        {
          ...react(),
          "Card.tsx": fetches(
            JSON_BODY,
            "<section><h2>Posts</h2><button onClick={() => rows[0].title.publish()}>Publish</button></section>",
          ),
        },
        "pass",
        REQUESTS,
        expect.stringMatching(/^click "Publish" does not work with the made-up data, so its number is not usable: /),
      ],
      // Nothing that is made up takes part in it.
      ownThrow: [
        {
          ...react(),
          "Card.tsx": fetches(
            JSON_BODY,
            `<section><h2>Posts</h2><button onClick={() => {
    (window as any).drafts.save();
  }}>Save</button></section>`,
          ),
        },
        "fail",
        REQUESTS,
      ],
    },
  });

  describeApps("keeps the first try when the second shows no more", {
    "for another method or another shape": {
      posted: [
        {
          ...react(),
          "Card.tsx": fetches(JSON_BODY, TITLES, `new Request("/api/posts", { method: "POST", body: "{}" })`),
        },
        "pass",
        LOADING,
        open("POST /api/posts"),
      ],
      otherShape: [
        {
          ...react(),
          "Card.tsx": fetches(
            `${JSON_BODY}.then((page) => (page.total > 1e9 ? page.posts : Promise.reject("no page")))`,
            TITLES,
          ),
        },
        "pass",
        LOADING,
        open("GET /api/posts"),
      ],
    },
    "with a story, or until memory runs out": {
      withStory: [
        {
          ...react(),
          "Card.stories.tsx": `import Card from "./Card";
export default { component: Card };
export const Team = { args: { title: "Team" } };
`,
          "posts.ts": `${HOOKS}export const PostsContext = createContext<{ title: string }[]>([]);`,
          "Card.tsx": `import { useContext } from "react";
import { PostsContext } from "./posts";
export default function Card({ title }: { title: string }) {
  const posts = useContext(PostsContext);
  if (title === "Team" && posts.length) throw new Error("no team");
  return posts.length ? <div><h2>{title}</h2><p>{posts[0].title}</p></div> : <p>Loading...</p>;
}
`,
        },
        "pass",
        "Only a loading state was measured. To measure the rest, stub what it waits for or reads in 120fps.setup.tsx.",
      ],
      outOfMemory: [
        {
          ...react(),
          "Card.tsx": `${HOOKS}const kept: any[] = [];
const noise = new Uint8Array(655360);
for (let at = 0; at < noise.length; at += 65536) crypto.getRandomValues(noise.subarray(at, at + 65536));
export default function Card() {
  const [rows, setRows] = useState<any>();
  useEffect(() => void fetch("/api/posts").then((answer) => answer.json()).then(() => {
    // macOS moves out what nobody touches, and then it no longer counts.
    for (let end = Date.now() + 14_000, turn = 0; Date.now() < end; turn++)
      kept.length < 3800 ? kept.push(noise.slice()) : kept[turn % 3800].reverse();
    setRows(kept);
  }), []);
  return rows ? <p>{rows.length}</p> : null;
}
`,
        },
        "skip",
        EMPTY,
        open("GET /api/posts"),
      ],
    },
  });

  it("compares with an old version that does not have the context yet", async () => {
    const root = commitAll(
      tempDir({ ...react(), "posts.ts": "export const limit = 5;\n", "Card.tsx": fetches(JSON_BODY, TITLES) }),
    );
    write(root, {
      "posts.ts": `${HOOKS}export const limit = 5;
const PostsContext = createContext<{ title: string }[]>([]);
export const usePosts = () => useContext(PostsContext);`,
      "Card.tsx": rows("const rows = usePosts();", `import { usePosts } from "./posts";`),
    });
    const { reports } = await measure(root, "Card.tsx", "--vs", "HEAD");
    expect(reports.map(shown)).toEqual([[expect.stringMatching(/pass$/), madeUp("PostsContext")]]);
    expect(reports[0]?.metrics[0]?.before).toEqual(expect.any(Number));
  });

  it("stops answering a loop that waits for another answer, so that it does not hang", async () => {
    // For the page, all requests of the loop come at one and the same time, so that a slow machine changes nothing.
    const root = tempDir({
      ...react(),
      "Card.tsx": fetches(
        `${JSON_BODY}.then(async (job) => {
    const { now } = performance;
    // Gives up only after more answers than any page gets, and would then show its list.
    for (let asked = 0; asked < 1000 && job.state !== "done".toUpperCase(); asked++) {
      performance.now = () => 0;
      const next = fetch("/api/posts");
      performance.now = now;
      job = await (await next).json();
    }
    return [job];
  })`,
        TITLES,
      ),
    });
    const { reports } = await measure(root, "Card.tsx");
    expect(reports.map(shown)).toEqual([[expect.stringMatching(/pass$/), LOADING, open("GET /api/posts")]]);
  });
});
