import { describe, expect, it } from "vitest";
import { attributes, card, expectAll, PLAIN, react, VUE, vueCard, describeApps } from "./apps.js";
import { installed, manifest } from "./files.js";

const from = (name: string) => `Wrapped in providers from ${name}.`;
const DOCUMENT = `[${attributes("html")}, ${attributes("body")}]`;
const context = `import { createContext, createElement, useContext } from "react";\n`;
const TEXTS = {
  ...react(),
  ...installed(
    "next-intl",
    `${context}const Texts = createContext(null);
export const NextIntlClientProvider = ({ messages, children }) => createElement(Texts.Provider, { value: messages }, children);
export const useText = () => { const texts = useContext(Texts); if (!texts) throw new Error("No intl context found"); return texts; };`,
  ),
  "Card.jsx": card("text", "YOUR PATH", `import { useText } from "next-intl";`).replace(
    "  useEffect",
    "  const text = useText().Cart.title;\n  useEffect",
  ),
};

/** Each of the two hooks throws outside its provider, and the providers may ask for each other. */
const twoProviders = (shopNeeds: string, userNeeds: string) => ({
  ...react(),
  "around.jsx": `${context}const Shop = createContext("");
const User = createContext("");
export const useShop = () => { const shop = useContext(Shop); if (!shop) throw new Error("useShop must be used within a ShopProvider"); return shop; };
export const useUser = () => { const user = useContext(User); if (!user) throw new Error("useUser must be used within a UserProvider"); return user; };
export function ShopProvider({ children }) { ${shopNeeds} return <Shop.Provider value="Acme">{children}</Shop.Provider>; }
export function UserProvider({ children }) { ${userNeeds} return <User.Provider value="Ada">{children}</User.Provider>; }`,
  "Card.jsx": `import { useShop, useUser } from "./around";\nexport default function Card() {\n  const shop = useShop();\n  const user = useUser();\n  return <p>{shop} {user}</p>;\n}\n`,
});

describe.concurrent("what a component has around it in its app", { timeout: 600_000 }, () => {
  describeApps("is found by what its error asks for: in the project, in the package of the hook, in a known library", {
    "a provider of the project": {
      menu: [
        {
          ...react(),
          "ui/menu.tsx": `${context}const Menu = createContext(false);
export const DropdownMenu = ({ open, children }: { open?: boolean; children?: any }) => (open ? <Menu.Provider value>{children}</Menu.Provider> : null);
export function DropdownMenuItem() {
  if (!useContext(Menu)) throw new Error("\`MenuItem\` must be used within \`Menu\`");
  return <p>Item</p>;
}`,
          "Card.tsx": `import { DropdownMenuItem } from "./ui/menu";\nexport default () => <DropdownMenuItem />;\n`,
        },
        "pass",
        from("DropdownMenu"),
      ],
      hook: [
        {
          ...react(),
          ...installed(
            "auth",
            `${context}const Session = createContext(null);
export const useSession = () => useContext(Session);
export const SessionProvider = ({ realm, children }) => createElement(Session.Provider, { value: { data: typeof realm } }, children);`,
            { type: "module", main: "index.js", types: "index.d.ts" },
          ),
          "node_modules/auth/index.d.ts":
            "export declare function useSession(): { data: string };\nexport declare function SessionProvider(props: { realm: string; children?: any }): any;",
          "Card.tsx": `import { useSession } from "auth";\nexport default () => {\n  const { data } = useSession();\n  return <p>{data === "string" ? "Hello" : null}</p>;\n};\n`,
        },
        "pass",
        from("SessionProvider"),
      ],
      cart: [
        {
          ...react(),
          "cart/provider.tsx": `${context}const Cart = createContext(0);
export function CartProvider({ limit, children }: { limit: number; children?: any }) { return <Cart.Provider value={limit}>{children}</Cart.Provider>; }
export const useCart = () => { const limit = useContext(Cart); if (!limit) throw new Error("useCart must be used inside a CartProvider."); return limit; };`,
          "Card.tsx": `import { useCart } from "./cart/provider";\nexport default () => <p>{Array.from({ length: useCart() }, (_, i) => <b key={i}>{i}</b>)}</p>;\n`,
        },
        "pass",
        from("CartProvider"),
      ],
      // The one found first has to go around the one that needs it.
      needed: [twoProviders("", "useShop();"), "pass", from("ShopProvider"), from("UserProvider")],
      eachOther: [
        twoProviders("useUser();", "useShop();"),
        "error",
        expect.stringMatching(/use(Shop|User) must be used within a \1Provider/),
      ],
      // Three builds: the last one does not only leave development mode.
      unreadable: [
        {
          ...react(),
          "vite.config.js": `globalThis.builds = (globalThis.builds ?? 0) + 1;\nexport default { define: { BUILDS: String(globalThis.builds) } };\n`,
          "Card.jsx": `${context}const Theme = createContext(0);
export const ThemeProvider = ({ children }) => <Theme.Provider value={3}>{children}</Theme.Provider>;
export default function Card() {
  const builds = useContext(Theme);
  if (!builds) throw new Error(process.env.NODE_ENV === "development" ? "useTheme must be used within ThemeProvider" : 27);
  if (builds !== BUILDS) throw new Error(\`build \${BUILDS}\`);
  return <p>Card</p>;
}
`,
        },
        "pass",
        from("ThemeProvider"),
      ],
      // No build for the message that next-intl leaves out, for variables that nobody misses, or for another order.
      direct: [
        {
          ...react(),
          ...installed(
            "next-intl",
            `${context}const Texts = createContext(null);
export const NextIntlClientProvider = ({ children }) => createElement(Texts.Provider, { value: "Key" }, children);
export const useText = () => { const text = useContext(Texts); if (!text) throw new Error(); return text; };`,
          ),
          "vite.config.js": `globalThis.direct = (globalThis.direct ?? 0) + 1;\nexport default { define: { BUILDS: String(globalThis.direct) } };\n`,
          "key.jsx": `${context}import { useText } from "next-intl";
const Key = createContext("");
export const useKey = () => { const key = useContext(Key); if (!key) throw new Error("useKey must be used within a KeyProvider"); return key; };
export const KeyProvider = ({ children }) => <Key.Provider value={useText() + process.env.SHOP_KEY}>{children}</Key.Provider>;`,
          "Card.jsx": `import { useText } from "next-intl";
import { useKey } from "./key";
export default function Card() {
  const text = useText();
  const key = useKey();
  if (BUILDS !== 3) throw new Error(\`build \${BUILDS}\`);
  return <p>{text} {key}</p>;
}
`,
        },
        "pass",
        from("next-intl, without your texts"),
        from("KeyProvider"),
      ],
      aside: [
        {
          ...react(),
          "aside.tsx": `${context}const Open = createContext("");
export function Aside() { if (!useContext(Open)) throw new Error("useAside must be used within an AsideProvider"); return <p>Aside</p>; }
Aside.Provider = function AsideProvider({ children }: any) { return <Open.Provider value="yes">{children}</Open.Provider>; };`,
          "Card.tsx": `import { Aside } from "./aside";\nexport default () => <Aside />;\n`,
        },
        "pass",
        from("Aside.Provider"),
      ],
      silent: [
        {
          ...react(),
          "org.jsx": `${context}const Org = createContext(null);
export function OrgProvider({ children }) { return <Org.Provider value={{ name: "Acme" }}>{children}</Org.Provider>; }
export const useOrg = () => {
  const org = useContext(Org);
  if (!org) throw new Error("no organisation");
  return org;
};`,
          "Card.jsx": `import { useOrg } from "./org";\nexport default () => <p>{useOrg().name}</p>;\n`,
        },
        "pass",
        from("OrgProvider"),
      ],
      // It can do without the one that is read last.
      optional: [
        {
          ...react(),
          "Card.jsx": `${context}const Needed = createContext(null);
const Extra = createContext(null);
export default function Card() {
  const needed = useContext(Needed);
  const extra = useContext(Extra);
  if (!(needed instanceof Map)) throw new Error("Card must be used within Cards");
  return <p>{extra}</p>;
}
`,
        },
        "error",
        expect.stringMatching(
          /^"Card must be used within Cards" at optional\/Card\.jsx:7 → Nothing here provides Needed of Card\.jsx\./,
        ),
      ],
      worded: [
        {
          ...react(),
          "Card.jsx": `${context}const Cards = createContext(null);
export default function Card() {
  const cards = useContext(Cards);
  if (!(cards instanceof Map)) {
    throw new Error("Card works only if it is inside of Cards");
  }
  return <p>{cards.size}</p>;
}
`,
        },
        "error",
        expect.stringMatching(/ at worded\/Card\.jsx:6 → Nothing here provides Cards of Card\.jsx\./),
      ],
      // The same message from a place that has its context.
      other: [
        {
          ...react(),
          "org.jsx": `${context}const Org = createContext({ items: [{}] });
export function OrgProvider({ children }) { return <Org.Provider value={{ items: [] }}>{children}</Org.Provider>; }
export const useOrg = () => {
  const org = useContext(Org);
  const items = org.items;
  return items.map((item) => {
    if (!item.id) throw new Error("no organisation");
  });
};`,
          "Card.jsx": `import { useOrg } from "./org";\nexport default () => <p>{useOrg().length}</p>;\n`,
        },
        "error",
        expect.stringMatching(/^"no organisation" at other\/org\.jsx:8 → /),
      ],
    },
    "a parent from a package": {
      tabs: [
        {
          ...react(),
          "Card.jsx":
            "export default function Card() {\n  throw new Error('`TabsTrigger` must be used within `Tabs`');\n}\n",
        },
        "error",
        expect.stringContaining("→ It needs Tabs. Create 120fps.setup.tsx next to your package.json"),
      ],
      texts: [{ ...TEXTS, "messages/en.json": `{ "Cart": { "title": "YOUR PATH" } }` }, "pass", from("next-intl")],
      brokenTexts: [
        {
          ...TEXTS,
          ...installed("yaml", "exports.parse = () => { throw new Error('Map keys must be unique'); };", {}),
          "locales/en.yml": "a: 1\na: 2",
          "Card.jsx": `import { useText } from "next-intl";\nexport default () => <p>{Object.keys(useText()).length}</p>;\n`,
        },
        "pass",
        "Wrapped in providers from next-intl, without your texts.",
      ],
      textsInYaml: [
        {
          ...TEXTS,
          ...installed("yaml", "exports.parse = (title) => ({ Cart: { title } });", {}),
          "locales/en.yml": "YOUR PATH",
        },
        "pass",
        from("next-intl"),
      ],
    },
    "what loaders, routers and translations give": {
      loader: [
        {
          ...react(),
          ...installed(
            "react-router",
            `${context}const Data = createContext(null);
export const createMemoryRouter = ([{ children: [page] }]) => page;
export const RouterProvider = ({ router }) => createElement(Data.Provider, { value: router.loader() }, router.element);
export const useLoaderData = () => { const data = useContext(Data); if (!data) throw new Error("useLoaderData must be used within a data router."); return data; };`,
          ),
          "Card.jsx": `import { useLoaderData } from "react-router";\nexport default () => <p>{useLoaderData().title}</p>;\n`,
        },
        "pass",
        from("react-router, without your loader's data"),
      ],
      expo: [
        {
          ...react(),
          ...installed(
            "expo-router",
            `${context}const Files = createContext(null);
export const ExpoRoot = ({ context, location }) => createElement(Files.Provider, { value: context.keys() }, createElement(context("./_layout.tsx").default));
export const Tabs = () => { const files = useContext(Files); if (!files) throw new Error("No filename found. This is most likely a bug in expo-router."); return files.join(); };`,
          ),
          "app/_layout.tsx": PLAIN,
          "app/index.tsx": PLAIN,
          "app/(shop)/cart.tsx": PLAIN,
          "Card.tsx": `import { Tabs } from "expo-router";\nexport default () => {\n  const names = Tabs();\n  if (!/index\\.tsx/.test(names) || names.match(/_layout/g).length > 1) throw new Error(names);\n  return <p>{names}</p>;\n};\n`,
        },
        "pass",
        from("expo-router"),
      ],
      route: [
        {
          ...react(),
          ...installed(
            "@tanstack/react-router",
            `${context}const Match = createContext(null);
export const createMemoryHistory = ({ initialEntries } = {}) => initialEntries;
export const createRootRoute = () => ({ addChildren: ([page]) => page });
export const createRoute = (page) => page;
export const createRouter = ({ routeTree, history }) => ({ page: routeTree, history });
export const RouterContextProvider = ({ children }) => children;
export const RouterProvider = ({ router: { page, history } }) => createElement(Match.Provider, { value: page.path + history[0] }, createElement(page.component));
export const getRouteApi = (path) => ({ useMatch: () => { const match = useContext(Match); if (match !== path + path.replace("$postId", "1")) throw new Error("Invariant failed"); return match; } });`,
          ),
          "Card.jsx": `import { getRouteApi } from "@tanstack/react-router";\nconst route = getRouteApi("/posts/$postId");\nexport default () => <p>{route.useMatch()}</p>;\n`,
        },
        "pass",
        from("@tanstack/react-router, without your loader's data"),
      ],
      translated: [
        {
          "package.json": manifest({ react: "*", "next-i18next": "*" }),
          ...installed(
            "i18next",
            "export default { use() { return this; }, init(options) { this.isInitialized = true; this.language = options.lng; } };",
          ),
          ...installed("react-i18next", "export const initReactI18next = {};"),
          "Card.jsx": card("i18next.language", "en", `import i18next from "i18next";`),
        },
        "pass",
      ],
      // The module that starts it does not build.
      broken: [
        {
          ...react({ "react-i18next": "*" }),
          ...installed(
            "i18next",
            "export default { use() { return this; }, init(options) { this.isInitialized = true; this.language = options.lng; } };",
          ),
          ...installed("react-i18next", "export const initReactI18next = {};"),
          "src/main.jsx": `import "./i18n";\n`,
          "src/i18n.js": `import "./utils";\n`,
          "src/Card.jsx": card("i18next.language", "en", `import i18next from "i18next";`),
        },
        "pass",
        "Measured without ./i18n of the app: Could not resolve './utils' in src/i18n.js",
      ],
      // Only next-i18next itself can reach the two.
      hidden: [{ "package.json": manifest({ react: "*", "next-i18next": "*" }), "Card.jsx": PLAIN }, "pass"],
    },
  });

  const TANSTACK = {
    ...react(),
    ...installed(
      "@tanstack/react-router",
      `export const createMemoryHistory = () => []; export const createRouter = (options) => options; export const RouterContextProvider = ({ children }) => children;
export const createRootRoute = () => ({ addChildren(pages) { return { ...this, pages }; } });
export const createFileRoute = () => () => ({ update(more) { return Object.assign(this, more); } });`,
    ),
    "src/main.tsx": `import { createRoot } from "react-dom/client";
import { createRouter } from "@tanstack/react-router";
import { AppProvider } from "./app";
import { routeTree } from "./routeTree.gen";
const router = createRouter({ routeTree });
createRoot(document.getElementById("root")!).render(<AppProvider router={router}><p>Page</p></AppProvider>);
`,
    "src/app.tsx": `export const AppProvider = ({ router, children }) => <div id={router.routeTree ? "app" : "none"}>{children}</div>;\n`,
    "src/routeTree.gen.ts": `import { Route as rootRoute } from './routes/__root';
import { Route as page } from './routes/page';
export const routeTree = rootRoute.addChildren([page.update({ id: "/page" })]);
`,
    "src/routes/__root.tsx": `import { createRootRoute } from "@tanstack/react-router";\nglobalThis.loaded = ["root"];\nexport const Route = createRootRoute();\n`,
    "src/routes/page.tsx": `import { createFileRoute } from "@tanstack/react-router";\nglobalThis.loaded?.push("page");\nexport const Route = createFileRoute("/page")();\n`,
  };
  it("has none of the pages that the app's router leads to, unless it asks a route for its address", () =>
    expectAll({
      alone: [
        { ...TANSTACK, "src/Card.tsx": card(`[loaded, !!document.querySelector("#app .card")]`, [["root"], true]) },
        "pass",
        from("src/main.tsx"),
      ],
      asking: [
        { ...TANSTACK, "src/Card.tsx": card("Route.id", "/page", `import { Route } from "./routes/page";`) },
        "pass",
        from("src/main.tsx"),
      ],
    }));

  const THEME = `export const ThemeContext = createContext(null);\n`;
  const setup = (...parts: string[]) =>
    expect.stringMatching(new RegExp(`→ [^]*${parts.map((part) => part.replace(/[^\w\s]/g, "\\$&")).join("[^]*")}`));

  describeApps("is printed as a setup file when it cannot be made up", {
    "what is read, asked for or called": {
      read: [
        {
          ...react(),
          "src/theme.ts": `import { createContext } from "react";\n${THEME}`,
          "src/Card.tsx": `import { useContext } from "react";\nimport { ThemeContext } from "./theme";\nexport default () => {\n  const { color } = useContext(ThemeContext)!;\n  if (color !== "teal") throw new Error("unknown color");\n  return <p>{color}</p>;\n};\n`,
        },
        "error",
        setup(
          "ThemeContext of src/theme.ts",
          `import { ThemeContext } from "./src/theme";`,
          "<ThemeContext.Provider value={{ color: FILL_IN }}>{children}</ThemeContext.Provider>",
        ),
      ],
      // The one that asks is a provider, too.
      asking: [
        {
          ...react(),
          "src/Card.tsx": `export default () => {\n  if (globalThis) throw new Error("ProductProvider must be used inside <CartProvider>.");\n  return <p />;\n};\n`,
        },
        "error",
        setup("It needs CartProvider."),
      ],
      called: [
        {
          ...react(),
          "src/theme.ts": `import { createContext } from "react";\n${THEME}`,
          "src/Card.tsx": `import { useContext } from "react";\nimport { ThemeContext } from "./theme";\nexport default () => {\n  const translate: any = useContext(ThemeContext);\n  return <p>{translate("hello")}</p>;\n};\n`,
        },
        "error",
        setup("<ThemeContext.Provider value={FILL_IN}>"),
      ],
    },
    "what a class reads, a project's hook gives, or nothing is shown without": {
      classes: [
        {
          ...react(),
          "src/theme.ts": `import { createContext } from "react";\n${THEME}`,
          "src/Card.tsx": `import { Component } from "react";\nimport { ThemeContext } from "./theme";\nexport default class Card extends Component {\n  static contextType = ThemeContext;\n  render() {\n    return <p>{(this.context as any).color}</p>;\n  }\n}\n`,
        },
        "error",
        setup("ThemeContext of src/theme.ts", "<ThemeContext.Provider value={{ color: FILL_IN }}>"),
      ],
      hooked: [
        {
          ...react(),
          "src/api.ts": `import { createContext, useContext, createElement } from "react";\nconst Api = createContext({ baseUrl: "" });\nexport const ApiProvider = ({ children }: any) => createElement(Api.Provider, { value: { baseUrl: "http://a.test" } }, children);\nexport const useApi = () => useContext(Api);\n`,
          "src/Card.tsx": `import { useApi } from "./api";\nexport default () => {\n  const { baseUrl } = useApi();\n  return <p>{new URL("/users", baseUrl).href}</p>;\n};\n`,
        },
        "error",
        setup("It needs ApiProvider.", `import { ApiProvider } from "./src/api";`),
      ],
      empty: [
        {
          ...react(),
          "src/theme.ts": `import { createContext } from "react";\nexport const ListContext = createContext({ rows: [] as string[], isAdmin: false });\n`,
          "src/Card.tsx": `import { useContext } from "react";\nimport { ListContext } from "./theme";\nexport default () => {\n  const { rows, isAdmin } = useContext(ListContext);\n  return isAdmin ? <p>{rows}</p> : null;\n};\n`,
        },
        "skip",
        expect.stringMatching(
          /^It renders nothing with what ListContext gives it here\.[^]*<ListContext\.Provider value=\{\{ rows: FILL_IN, isAdmin: FILL_IN \}\}>/,
        ),
      ],
    },
    "what a library, a loader, a global or an injection wants": {
      library: [
        {
          ...react(),
          ...installed(
            "redux",
            `${context}const Store = createContext(null);
const useStoreContext = () => useContext(Store);
export const Provider = ({ store, children }) => createElement(Store.Provider, { value: store.isReal ? { store } : null }, children);
export const useSelector = () => { const { store } = useStoreContext(); return store.state; };`,
            { type: "module", main: "index.js", types: "index.d.ts" },
          ),
          "node_modules/redux/index.d.ts":
            "export declare function useSelector(): any;\nexport declare function Provider(props: { store: object; children?: any }): any;",
          "src/Card.tsx": `import { useSelector } from "redux";\nexport default () => {\n  const user = useSelector();\n  return <p>{user}</p>;\n};\n`,
        },
        "error",
        setup(`import { Provider } from "redux";`, "<Provider {...FILL_IN}>{children}</Provider>"),
      ],
      loader: [
        {
          ...react(),
          ...installed("remix", "export const useLoaderData = () => undefined;"),
          "src/Card.jsx": `import { useLoaderData } from "remix";\nexport default () => {\n  const { rows } = useLoaderData();\n  return <p>{rows}</p>;\n};\n`,
        },
        "error",
        setup("the data of its route's loader", "whose loader returns real data"),
      ],
      global: [
        { ...react(), "src/Card.jsx": "export default () => <p>{storage.name}</p>;\n" },
        "error",
        setup("with globalThis.storage = FILL_IN;"),
      ],
      injected: [
        {
          ...VUE,
          "src/theme.ts": "export const themeKey = Symbol();\n",
          "src/Card.vue": `<script setup>\nimport { inject } from "vue";\nimport { themeKey } from "./theme";\nconst theme = inject(themeKey);\nconst width = theme.width;\n</script>\n<template><p>{{ width }}</p></template>\n`,
        },
        "error",
        setup(`import { themeKey } from "./src/theme";`, "(app) => app.provide(themeKey, { width: FILL_IN });"),
      ],
      wrongImport: [
        {
          ...react(),
          "Chart.ts": "export function Chart() {}\n",
          "Card.tsx": `import { useId } from "react";\nimport Chart from "./Chart";\nexport default () => <p id={useId()}><Chart /></p>;\n`,
        },
        "error",
        expect.stringMatching(/"\.\/Chart".* at wrongImport\/Card\.tsx:2 → Correct the import/),
      ],
    },
  });

  const cardAt = (file: string, seen: unknown) => ({
    [file]: card("[usePathname(), useParams()]", seen, `import { usePathname, useParams } from "next/navigation";`),
  });
  const ROUTES = {
    "package.json": manifest({ next: "*", react: "*" }),
    "node_modules/next/package.json": "{}",
    "app/blog/[slug]/page.tsx": "",
    "pages/users/[id].tsx": "",
    "app/docs/[[...path]]/page.tsx": "",
    "app/[locale]/page.tsx": "",
  };
  const params = { id: "1", locale: "en", path: ["1"], slug: "1" };

  describeApps("is its page: the route, the variables of the checkout, what the layout writes on <html> and <body>", {
    "the route and the variables of the checkout": {
      slug: [{ ...ROUTES, ...cardAt("app/blog/[slug]/Card.jsx", ["/blog/1", params]) }, "pass"],
      group: [{ ...ROUTES, ...cardAt("app/(shop)/Card.jsx", ["/", params]) }, "pass"],
      locale: [{ ...ROUTES, ...cardAt("app/[locale]/Card.jsx", ["/en", params]) }, "pass"],
      variables: [
        {
          ...react(),
          ".env": "NEXT_PUBLIC_SET=real\nNEXT_PUBLIC_SE=real\nSERVER_SECRET=hidden\n",
          ".env.development":
            "NEXT_PUBLIC_SET=development\nNEXT_PUBLIC_SE=development\nNEXT_PUBLIC_GAP=development\nPRIVATE=hidden\n",
          ".env.example":
            "NEXT_PUBLIC_SET=example\nNEXT_PUBLIC_GAP=example\nSERVER_SECRET=example\nVITE_GAP=example\nEMPTY=\n",
          "Card.jsx": card(
            "[process.env.NEXT_PUBLIC_SET, process.env.NEXT_PUBLIC_GAP, import.meta.env.VITE_GAP, String(process.env.SERVER_SECRET), String(process.env.PRIVATE), String(process.env.EMPTY)]",
            ["real", "development", "example", "undefined", "undefined", "undefined"],
          ),
        },
        "pass",
        "Only .env.development sets NEXT_PUBLIC_GAP, so its values were taken.",
        "Took the variables no .env file sets from the .env example.",
        ".env.development has another value for NEXT_PUBLIC_SET: measured as in production.",
      ],
      prefixes: [
        {
          ...react(),
          ".env":
            "NEXT_PUBLIC_A=next\nREACT_APP_A=cra\nPUBLIC_A=astro\nGATSBY_A=gatsby\nEXPO_PUBLIC_A=expo\nBUN_PUBLIC_A=bun\nA=hidden\n",
          "Card.jsx": card(
            "[process.env.NEXT_PUBLIC_A, process.env.REACT_APP_A, process.env.PUBLIC_A, process.env.GATSBY_A, process.env.EXPO_PUBLIC_A, process.env.BUN_PUBLIC_A, String(process.env.A)]",
            ["next", "cra", "astro", "gatsby", "expo", "bun", "undefined"],
          ),
        },
        "pass",
      ],
      madeUp: [
        {
          ...react(),
          ".env": "API_SECRET=hidden\n",
          "src/env.js": `export const given = [process.env.NEXT_PUBLIC_DB_URL, process.env.APP_KEY, process.env.API_SECRET, process.env.SKIP_ENV_VALIDATION, String(process.env.NEXT_PUBLIC_ENABLE_MOCKS)];
if (!given[0]) throw new Error("Invalid environment");\n`,
          "Card.jsx": card(
            "given",
            ["https://example.invalid", "made-up", "made-up", "1", "undefined"],
            `import { given } from "./src/env";`,
          ),
        },
        "pass",
        "Loading failed at first, so values were made up for NEXT_PUBLIC_DB_URL, APP_KEY, API_SECRET and 1 more.",
      ],
      parcel: [
        {
          "package.json": manifest({ react: "*", parcel: "*" }),
          ".env": "SERVER_SECRET=hidden\n",
          "Card.jsx": card("process.env.SERVER_SECRET", "hidden"),
        },
        "pass",
      ],
    },
    "what the layout writes on <html> and <body>": {
      layout: [
        {
          ...react(),
          "app/[lang]/layout.jsx": `const theme = "dark";
const cn = (...names) => names.join(" ");
export default async function Layout({ children, params, isOpen }) {
  const { lang } = await params;
  const font = "inter";
  const mode = useMode();
  const props = { "data-font": font, hidden: true };
  return (
    <html lang={lang} dir="ltr" {...props}>
      <body className={cn(theme, isOpen && "open", mode)} data-theme={theme + lang}>{children}</body>
    </html>
  );
}`,
          "src/Card.jsx": card(DOCUMENT, [{ dir: "ltr", "data-font": "inter" }, { class: "dark" }]),
        },
        "pass",
      ],
      classes: [
        {
          ...react(),
          "app/layout.jsx": `export default ({ store, isRtl }) => <html className={cn("a", store.get("mode"), getTheme("dark-key", store))}><body className={["antialiased", isRtl && "rtl"].filter(Boolean).join(" ")} /></html>;`,
          "src/Card.jsx": card(DOCUMENT, [{ class: "a" }, { class: "antialiased" }]),
        },
        "pass",
      ],
      nearest: [
        {
          ...react(),
          "app/(a)/layout.jsx": `export default () => <html className="a" />;`,
          "app/(b)/layout.jsx": `export default () => <html className="b" />;`,
          "app/(b)/Card.jsx": card(DOCUMENT, [{ class: "b" }, {}]),
        },
        "pass",
      ],
      anyLayout: [
        {
          ...react(),
          "app/(a)/layout.jsx": `export default () => <html className="a" />;`,
          "app/(b)/layout.jsx": `export default () => <html className="b" />;`,
          "src/Card.jsx": card(DOCUMENT, [{ class: "a" }, {}]),
        },
        "pass",
        "Of 2 files that write <html> or <body>, app/(a)/layout.jsx is the one used here.",
      ],
      unknown: [
        {
          ...react(),
          "app/layout.jsx": `export default () => {
  const mode = document.cookie.match(/mode=(\\w+)/)[1];
  return <html className={mode} />;
};`,
          "src/Card.jsx": PLAIN,
        },
        "pass",
        expect.stringMatching(
          /^Measured without what app\/layout\.jsx writes on <html> as className, .*\.setup\.tsx\. /,
        ),
      ],
      intlLocale: intl(' locale="de"', "de"),
      intlAlone: intl("", ""),
    },
  });

  const PLUGIN = (name: string) => `{ install: (it) => it.provide("${name}", true) }`;
  describeApps("is what a Vue app adds, each plugin on its own, and the parent that a part of it asks for", {
    "plugins, and the route they see": {
      plugins: [
        {
          ...VUE,
          "index.html": '<script type="module" src="/src/main.js"></script>',
          "src/main.js": `import { createApp } from "vue";
import { broken, texts, tracking } from "./plugins";
const app = createApp({});
app.use(broken);
if (window.tracked) {
  app.use(tracking);
}
app.use(texts);`,
          "src/plugins.js": `export const broken = { install() { throw new Error("no id"); } };
export const texts = ${PLUGIN("texts")};
export const tracking = ${PLUGIN("tracking")};`,
          "src/Card.vue": vueCard("[texts, tracking]", [true, false]).replace(
            'import { onMounted } from "vue";',
            `import { inject, onMounted } from "vue";\nconst [texts, tracking] = [inject("texts", false), inject("tracking", false)];`,
          ),
        },
        "pass",
        "main.js: app.use(broken); failed, so what it adds is missing. no id",
        from("src/main.js"),
      ],
      route: [
        {
          "package.json": manifest({ vue: "*", "vue-router": "*" }),
          ...installed(
            "vue-router",
            `import { shallowRef } from "vue";
export const createMemoryHistory = () => ({});
export const createRouter = () => ({ currentRoute: shallowRef({ params: {} }), resolve: () => ({}), isReady: async () => {}, install(app) { app.config.globalProperties.$router = this; } });`,
          ),
          "src/router/index.ts": `export const routes = [{ path: "/u/:user/:slug(.*)?" }, { path: "/about", name: "a:b" }];`,
          "src/pages/[id]/Card.vue": `<template><p>{{ show($router.currentRoute.value.params) }}</p></template>
<script setup>
const show = (params) => {
  if (params.id && JSON.stringify(params) !== '{"id":"1","user":"1","slug":"1","team":"1"}') throw new Error(JSON.stringify(params));
  return params.id;
};
const teamOf = (route) => route.params.team;
</script>
`,
        },
        "pass",
      ],
    },
    "a parent that a part asks for, of the project or a library": {
      parent: [
        {
          ...VUE,
          "src/layout/ThemeProvider.vue": `<script setup>\nimport { provide } from "vue";\nprovide("theme", "dark");\n</script>\n<template><slot /></template>\n`,
          "src/Card.vue": `<script setup>\nimport { inject } from "vue";\nif (!inject("theme", "")) throw new Error("useTheme must be used within a ThemeProvider");\n</script>\n<template><p>Part</p></template>\n`,
        },
        "pass",
        from("ThemeProvider"),
      ],
      library: [
        {
          ...VUE,
          ...installed(
            "reka-ui",
            `import { inject, provide } from "vue";
export const TabsRoot = { props: ["defaultOpen"], setup(props, { slots }) { provide("tabs", props.defaultOpen); return () => slots.default(); } };
export const useTabs = () => { if (!inject("tabs", false)) throw new Error("Component must be used within \`TabsRoot\`"); };`,
          ),
          "src/Card.vue": `<script setup>\nimport { useTabs } from "reka-ui";\nuseTabs();\n</script>\n<template><p>Tab</p></template>\n`,
        },
        "pass",
        from("TabsRoot"),
      ],
    },
  });

  /** Without the locale the provider only works on Next.js itself. */
  function intl(attribute: string, locale: string): [Record<string, string>, string, ...unknown[]] {
    return [
      {
        "package.json": manifest({ next: "*", react: "*" }),
        ...installed(
          "next-intl",
          `${context}export const Locale = createContext("");
export const NextIntlClientProvider = ({ locale, children }) => createElement(Locale.Provider, { value: locale ?? "none" }, children);`,
        ),
        "app/theme.jsx": `${context}export const Theme = createContext("");\nexport const ThemeProvider = ({ children }) => <Theme.Provider value="dark">{children}</Theme.Provider>;\n`,
        "app/layout.jsx": `import { NextIntlClientProvider } from "next-intl";
import { ThemeProvider } from "./theme";
export default ({ children }) => <NextIntlClientProvider${attribute}><ThemeProvider>{children}</ThemeProvider></NextIntlClientProvider>;`,
        "src/Card.jsx": card(
          "seen",
          ["dark", locale],
          `import { useContext } from "react"; import { Locale } from "next-intl"; import { Theme } from "../app/theme";`,
        )
          .replace("const seen =", "const text =")
          .replace("if (seen", "if (text")
          .replace("Error(seen)", "Error(text)")
          .replace("  useEffect", "  const seen = [useContext(Theme), useContext(Locale)];\n  useEffect"),
      },
      "pass",
      from("app/layout.jsx"),
    ];
  }
});
