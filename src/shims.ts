import { existsSync, globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts = require("typescript");
import type { Alias, Plugin, Rollup } from "vite";
import { measureInstead } from "./entry.js";
import { filesIn, posix } from "./files.js";
import { packageDirectory, packageNameOf } from "./packages.js";
import { mappedPaths } from "./project.js";
import { NothingToMeasure, type Project } from "./types.js";

export const VALUES = JSON.stringify(posix(fileURLToPath(new URL("runtime/values.js", import.meta.url))));
const ROUTER = `{ push() {}, replace() {}, back() {}, forward() {}, refresh() {}, reload() {}, prefetch: async () => {}, pathname: PATH, route: PATH, asPath: PATH, basePath: BASE, query: PARAMS, isReady: true, events: { on() {}, off() {}, emit() {} } }`;

/** The page data comes from Laravel or Rails; the rest of the library works without them. */
const inertia = (name: string) => `export * from "${name}"; import { anyValue } from ${VALUES};
const page = anyValue("inertia"); const props = new Proxy({ errors: {}, flash: {} }, { get: (own, key) => own[key] ?? page[key] });
export const usePage = () => ({ props, url: PATH, component: "", version: "" }); export const Head = () => null;`;

/** Its own hooks and components, signed in with a made-up user in place of the script they load from the network. */
const clerk = (name: string) => `export * from "${name}";
import { ClerkProvider as Provider } from "${name}"; import { createElement as h } from "react"; import { anyValue } from ${VALUES};
const done = new Proxy(async () => ({ error: null }), { get: (_, key) => (key === Symbol.toPrimitive ? () => "" : typeof key === "symbol" || key === "then" ? undefined : done) });
const made = (name, own) => { const any = anyValue(name); return new Proxy(own, { get: (_, key) => (key in own ? own[key] : /^(add|attempt|create|delete|disable|get|prepare|remove|set|update)[A-Z]/.test(String(key)) ? done : any[key]) }); };
const actions = (own) => new Proxy(own, { get: (_, key) => (key in own ? own[key] : done[key]) });
const time = new Date(1.7e12); const resource = { createdAt: time, updatedAt: time, update: done, reload: done, delete: done, destroy: done };
const organization = made("organization", { ...resource, id: "org_1", name: "Acme", slug: "acme", publicMetadata: {}, membersCount: 1, pendingInvitationsCount: 0 });
const email = made("email", { ...resource, id: "email_1", emailAddress: "jane@example.com", verification: { status: "verified" } });
const user = made("user", { ...resource, id: "user_1", firstName: "Jane", lastName: "Doe", fullName: "Jane Doe", username: "jane", imageUrl: "data:,", primaryEmailAddress: email, primaryEmailAddressId: email.id, emailAddresses: [email], lastSignInAt: time, getSessions: async () => [session], publicMetadata: {}, unsafeMetadata: {}, organizationMemberships: [{ id: "member_1", role: "org:admin", permissions: [], organization }] });
const sessionClaims = { sub: user.id }; const session = made("session", { ...resource, id: "session_1", status: "active", user, lastActiveAt: time, expireAt: time, factorVerificationAge: null, actor: null, currentTask: null, lastActiveToken: { jwt: { claims: sessionClaims } }, getToken: async () => "token" });
const flow = (own) => actions({ errors: { fields: {}, raw: null, global: null }, ...own });
const signIn = flow({ status: "needs_identifier", identifier: null, supportedFirstFactors: [], supportedSecondFactors: [] }); const signUp = flow({ status: "missing_requirements", emailAddress: null, missingFields: [], unverifiedFields: [] }); const signal = (own) => () => own; const idle = { errors: signIn.errors, fetchStatus: "idle" };
globalThis.Clerk = actions({ loaded: true, user, session, organization, isSignedIn: true, client: { sessions: [session], signedInSessions: [session], activeSessions: [session], signIn, signUp }, addListener: () => () => {},
  status: undefined, telemetry: undefined, __internal_queryClient: undefined, __internal_environment: undefined, __internal_lastEmittedResources: undefined, __internal_state: { signInSignal: signal({ ...idle, signIn }), signUpSignal: signal({ ...idle, signUp }), waitlistSignal: signal({ ...idle, waitlist: done }), __internal_effect: () => () => {} } });
const state = { userId: user.id, user, sessionId: session.id, session, sessionClaims, organization, orgId: organization.id, orgRole: "org:admin", orgSlug: organization.slug, orgPermissions: [] };
export const ClerkProvider = (props) => h(Provider, { initialState: state, ...props, publishableKey: "pk_test_" + btoa("clerk.example.com$"), clerkJSUrl: "data:,", __internal_clerkJSUrl: "data:,", prefetchUI: false });`;

const SESSIONS: Record<string, string> = {
  ...Object.fromEntries(["@inertiajs/react", "@inertiajs/vue3"].map((name) => [name, inertia(name)])),
  ...Object.fromEntries(["@clerk/nextjs", "@clerk/clerk-react", "@clerk/react"].map((name) => [name, clerk(name)])),
};

/** Browser stand-ins for framework modules that need a running server or router. */
const SHIMS: Record<string, string> = {
  ...SESSIONS,
  "client-only": "",
  // The build sets the variables; dotenv would look for files and `process.argv`.
  "dotenv/config": "",
  // Signed in, unless the app hands over a session of its own; a request for one would never be answered.
  "next-auth/react": `export * from "next-auth/react"; import * as own from "next-auth/react"; import { createElement as h } from "react"; import { PIXEL } from ${VALUES};
const session = { user: { id: "1", name: "Jane Doe", email: "jane@example.com", image: PIXEL }, expires: "2099-01-01" }; const made = { data: session, status: "authenticated", update: async () => session };
export const getSession = async () => session; export const SessionProvider = (props) => h(own.SessionProvider, { ...props, session: props.session === undefined ? session : props.session });
let noted; export const useSession = (options) => { let used; try { used = own.useSession(options); } catch {} if (!used || used.data === session) noted ||= __fps.notes.push("The signed-in user of next-auth is made up."); return used ?? made; };`,
  "next/image": `import { createElement as h, forwardRef } from "react";
const url = (src) => src?.default?.src ?? src?.src ?? src;
export const getImageProps = ({ src, fill, priority, loader, quality, placeholder, blurDataURL, unoptimized, overrideSrc, style, ...rest }) =>
  ({ props: { ...(!fill && !rest.width && !rest.height && { width: src?.width, height: src?.height }), ...rest, src: url(src), style: fill ? { position: "absolute", inset: 0, width: "100%", height: "100%", ...style } : style } });
export default forwardRef((props, ref) => h("img", { ...getImageProps(props).props, ref }));`,
  "next/link": `import { createElement as h, forwardRef } from "react";
export const useLinkStatus = () => ({ pending: false });
export default forwardRef(({ href, prefetch, replace, scroll, shallow, locale, passHref, legacyBehavior, onNavigate, ...rest }, ref) =>
  legacyBehavior ? rest.children : h("a", { ...rest, href: (href?.pathname ?? href)?.replace(/^(?=\\/)/, BASE), ref }));`,
  "next/navigation": `const router = ${ROUTER}; const search = new URLSearchParams(); const segments = [];
export const useRouter = () => router; export const usePathname = () => PATH; export const useSearchParams = () => search; export const useParams = () => PARAMS;
export const useSelectedLayoutSegment = () => null; export const useSelectedLayoutSegments = () => segments; export const useServerInsertedHTML = () => {};
export const redirect = () => {}; export const permanentRedirect = redirect; export const notFound = redirect; export const forbidden = redirect; export const unauthorized = redirect; export const unstable_rethrow = () => {};
export const ReadonlyURLSearchParams = URLSearchParams; export const RedirectType = { push: "push", replace: "replace" };`,
  "next/router": `import { createElement as h } from "react"; const router = ${ROUTER};
export const useRouter = () => router; export const withRouter = (C) => (props) => h(C, { ...props, router }); export default router;`,
  "next/dynamic": `import { createElement as h, lazy, Suspense } from "react";
export default (load, options = {}) => { const { loader = load, loading: Loading } = typeof load === "function" ? options : load;
  const C = lazy(async () => { const m = await loader(); return { default: m.default ?? m }; });
  return (props) => h(Suspense, { fallback: Loading ? h(Loading, {}) : null }, h(C, props)); };`,
  "next/headers": `const store = { get() {}, getAll: () => [], set() {}, delete() {}, has: () => false };
export const cookies = async () => store; export const headers = async () => new Headers(); export const draftMode = async () => ({ isEnabled: false, enable() {}, disable() {} });`,
  // Also what next/font/google calls, with the name of the font and no file: only the network has it.
  "next/font/local": `let count = 0;
export default ({ src, variable, weight, style, fallback } = {}, name) => {
  const id = "__font" + ++count, face = "__" + (name ?? "local" + count);
  const generic = /Mono|Code/.test(name) ? "monospace" : /(?<!Sans_)Serif|Playfair|Lora|Merriweather|Garamond|Fraunces/.test(name) ? "serif" : "sans-serif";
  const family = [face, ...(fallback ?? [generic])].join(", ");
  for (const one of [src ?? []].flat()) { const font = new FontFace(face, 'url("' + (one.path ?? one) + '")', { weight: one.weight ?? weight, style: one.style ?? style }); document.fonts.add(font); font.load(); }
  const rules = { fontFamily: family, ...(Number(weight) && { fontWeight: Number(weight) }), ...(typeof style === "string" && { fontStyle: style }) };
  const css = "." + id + "{" + Object.entries(rules).map(([key, value]) => key.replace(/[A-Z]/, "-$&").toLowerCase() + ":" + value).join(";") + "}";
  document.head.append(Object.assign(document.createElement("style"), { textContent: css + (variable ? "." + id + "_var{" + variable + ":" + family + "}" : "") }));
  return { className: id, variable: variable ? id + "_var" : "", style: rules };
};`,
  "next/script": `export default () => null;`,
  "next/head": `export default () => null;`,
  "next/cache": `export const revalidatePath = () => {}; export const revalidateTag = () => {}; export const unstable_cache = (f) => f; export const unstable_noStore = () => {}; export const cacheLife = () => {}; export const cacheTag = () => {};`,
  gatsby: `import { createElement as h } from "react"; import { anyValue } from ${VALUES}; const data = anyValue("query");
export const Link = ({ to, activeClassName, activeStyle, partiallyActive, replace, state, ...rest }) => h("a", { ...rest, href: to }); export const navigate = () => {}; export const withPrefix = (path) => path;
export const graphql = () => {}; export const useStaticQuery = () => data; export const StaticQuery = ({ render, children }) => (render ?? children)(data); export const Script = () => null; export const Slice = Script;`,
  // Its images come out of Gatsby's build, so boxes of their size take their place.
  "gatsby-plugin-image": `import { createElement as h } from "react"; import { PIXEL } from ${VALUES};
export const StaticImage = ({ alt, width, height, aspectRatio = width && height && width / height, className, imgClassName, style }) => h("div", { className, style: { display: "inline-block", width, maxWidth: "100%", ...style } }, h("img", { src: PIXEL, alt, className: imgClassName, style: { width: "100%", aspectRatio } }));
export const GatsbyImage = ({ image, ...rest }) => StaticImage({ ...image, ...rest }); export const getSrc = () => PIXEL; export const withArtDirection = (image) => image;
export const getImage = (node) => node?.childImageSharp?.gatsbyImageData ?? node?.gatsbyImageData ?? node;`,
  "astro:actions": `const call = new Proxy(async () => ({}), { get: (_, key) => (key === "then" ? undefined : call) }); export const actions = call; export const isInputError = () => false; export class ActionError extends Error {}`,
  "astro:transitions/client": `export const navigate = async () => {}; export const supportsViewTransitions = false; export const transitionEnabledOnThisPage = false; export const getFallback = () => "none";`,
  "@tanstack/react-start": `const same = () => fn; const fn = Object.assign(async () => (await fetch("/server-function")).json(), { url: "", middleware: same, validator: same, inputValidator: same, handler: same, client: same, server: same });
export const createServerFn = same; export const createMiddleware = same; export const useServerFn = (f) => f; export const createServerOnlyFn = same; export const createClientOnlyFn = (f) => f;
export const createIsomorphicFn = () => ({ client: (f) => f, server() { return this; } });`,
};

/** What older versions of React do not have yet. */
const LEGACY: Record<string, string> = {
  "react-dom/client": `import ReactDOM from "react-dom";
export const createRoot = (container) => ({ render: (node) => ReactDOM.render(node, container), unmount: () => ReactDOM.unmountComponentAtNode(container) });`,
  "react/jsx-runtime": `import { createElement, Fragment } from "react"; export { Fragment };
export const jsx = (type, props, key) => createElement(type, key === undefined ? props : { ...props, key }); export const jsxs = jsx;`,
};

/** In stylesheets webpack accepts `~package/file` and the paths of the tsconfig; Vite only asks aliases there. */
export const webpackStyleImports: Alias = {
  // The type rules out a promise, the plugin container awaits it.
  find: /^~(?=[@\w])|^(?=[@\w#~])/,
  replacement: "",
  customResolver: async function (this: Rollup.PluginContext, id: string, importer?: string) {
    if (!importer || !/\.(css|s[ac]ss|less|vue)(\?|$)/.test(importer)) return null;
    const found = await Promise.all([id, ...mappedPaths(id, importer)].map((target) => this.resolve(target, importer)));
    return found.find(Boolean);
  } as never,
};

/** The address of a file in Next's `app` or `pages`, and every parameter the project's routes have. */
export function routeOf(file: string, root: string) {
  const [, router, inside = ""] = posix(path.relative(root, file)).match(/^(?:src\/)?(app|pages)\/(.*)/) ?? [];
  const folder = inside.replace(router === "app" ? /[^/]*$/ : /(index)?\.\w+$/, "");
  const segments = folder.split("/").filter((segment) => segment && !/^[(@_]/.test(segment));
  const params = globSync("{,src/}{app,pages}/**/[[]*", { cwd: root }).flatMap((route) => {
    const [, rest, name] = path.basename(route).match(/^\[+(\.{3})?([\w-]+)/) ?? [];
    return name ? [[name, rest ? ["1"] : /^(lang|locale)$/.test(name) ? "en" : "1"]] : [];
  });
  const address = segments.join("/").replace(/\[(lang|locale)\]|\[[^/]+/g, (_, language) => (language ? "en" : "1"));
  return { path: `/${address}`, params: Object.fromEntries(params) };
}

/** Globals that a browser extension, Electron's preload script or Tauri sets, as far as this project has them. */
function hostGlobals({ dependencies, root }: Project): string[] {
  const packages = Object.keys(dependencies).join(" ");
  const preloads = "electron" in dependencies ? filesIn(root, "{src,app,electron}/**/*preload*{,/*}.{ts,js}") : [];
  const exposed = preloads.map((file) => readFileSync(file, "utf8")).join("\n");
  return [
    ...(/\b(wxt|plasmo|crxjs|types\/chrome|webextension-polyfill)\b/.test(packages) ? ["chrome", "browser"] : []),
    ...(packages.includes("@docusaurus/core") ? ["docusaurus"] : []),
    ...(packages.includes("@tauri-apps/") ? ["__TAURI_INTERNALS__"] : []),
    ...(packages.includes("@tauri-apps/plugin-os") ? ["__TAURI_OS_PLUGIN_INTERNALS__"] : []),
    ...[...exposed.matchAll(/exposeInMainWorld\(\s*["'](\w+)/g)].map(([, name]) => name!),
  ];
}
const GLOBALS = "virtual:120fps-globals";
/** Every field and every answer is itself again, it shows as nothing, and nobody who waits for it goes on. */
const SILENT_GLOBAL = `const silent = new Proxy(() => {}, { apply: () => silent, get: (_, key) => (key === Symbol.toPrimitive ? () => "" : silent) });`;

/** What Docusaurus writes into .docusaurus before it builds. */
const generatedByDocusaurus = (name: string, root: string) =>
  name === "docusaurus.config"
    ? `import config from ${JSON.stringify(posix(path.join(root, "docusaurus.config")))};
const { navbar, ...rest } = config.themeConfig ?? {};
export default { ...config, themeConfig: { colorMode: {}, docs: { sidebar: {} }, metadata: [], ...rest, navbar: { items: [], ...navbar } } };`
    : `export default { currentLocale: "en", localeConfigs: { en: { direction: "ltr", htmlLang: "en" } } };`;

/** What frameworks and webpack setups do that a plain Vite build does not. */
export function shimPlugin(project: Project, notes: string[], file = ""): Plugin {
  const isCreateReactApp = "react-scripts" in project.dependencies;
  const docusaurus = "@docusaurus/core" in project.dependencies && packageDirectory("@docusaurus/core", project.root);
  const hasSvgComponents = isCreateReactApp || !!docusaurus || "@svgr/webpack" in project.dependencies;
  const isNativeWeb = !project.viteConfig && "react-native-web" in project.dependencies;
  const globals = hostGlobals(project);
  const route = routeOf(file, project.root);
  const actions = new Set<string>();
  const googleFonts = new Set<string>();
  return {
    name: "120fps:shims",
    enforce: "pre",
    config: () => ({
      // What Expo's bundler does for the web.
      ...(isNativeWeb && {
        define: { __DEV__: "false" },
        resolve: {
          alias: [{ find: /^react-native$/, replacement: "react-native-web" }],
          extensions: ["tsx", "ts", "jsx", "js"].flatMap((ext) => [`.web.${ext}`, `.${ext}`]),
        },
      }),
    }),
    async resolveId(id, importer) {
      if (id === GLOBALS) return id;
      const [, area, name] =
        (docusaurus && id.match(/^@(site|theme|docusaurus|generated)(?:-original|-init)?\/(.+)/)) || [];
      if (id === "@generated/router")
        return this.resolve("react-router-dom", path.join(docusaurus as string, "package.json"));
      if (area === "generated") return `\0${id}`;
      const classic = area === "theme" && packageDirectory("@docusaurus/theme-classic", project.root);
      const folders = classic
        ? [`${project.root}/src/theme`, `${classic}/lib/theme`, `${docusaurus}/lib/client/theme-fallback`]
        : [project.root, `${docusaurus}/lib/client/exports`];
      for (const folder of area ? folders : []) {
        const found = await this.resolve(path.join(folder, name!), importer);
        if (found) return found;
      }
      // A stand-in passes on what it does not replace, from the package itself.
      const isOwn = importer === `\0${id}`;
      const isUsed = /^(client-only$|dotenv\/config$|astro:)/.test(id) || packageNameOf(id) in project.dependencies;
      if (id in SHIMS && !isOwn && isUsed) return `\0${id}`;
      const legacy = id in LEGACY && packageDirectory(path.dirname(id), project.root);
      if (legacy && !existsSync(path.join(legacy, `${path.basename(id)}.js`))) return `\0${id}`;
      if (id === "server-only")
        throw new NothingToMeasure(
          `${posix(path.relative(project.root, importer!))} is server-only code, so this component cannot run in a browser. ${measureInstead(file, project)}`,
        );
      return null;
    },
    load(id) {
      if (id === GLOBALS)
        return `${SILENT_GLOBAL} for (const key of ${JSON.stringify(globals)}) globalThis[key] = silent;`;
      if (id.startsWith("\0@generated/")) return generatedByDocusaurus(id.slice(12), project.root);
      const name = id.startsWith("\0") ? id.slice(1) : "";
      if (name.startsWith("astro:")) notes.push(`What the component calls of ${name} does nothing here.`);
      if (name in SESSIONS) notes.push(`The signed-in user and other data of ${name} are made up.`);
      const shim = { ...SHIMS, ...LEGACY }[name];
      if (shim !== undefined)
        return `const BASE = process.env.__NEXT_ROUTER_BASEPATH ?? "", PATH = ${JSON.stringify(route.path)}, PARAMS = ${JSON.stringify(route.params)};\n${shim}`;
      const url = `import url from ${JSON.stringify(`${id}?url`)};`;
      if (hasSvgComponents && id.endsWith(".svg")) {
        const [, attributes = "", body = ""] = readFileSync(id, "utf8").match(/<svg([^>]*)>([\s\S]*)<\/svg>/) ?? [];
        // React takes attributes by their HTML names too, but no style that is a string.
        const given = [...attributes.matchAll(/(?<=\s)(?!style=)([\w:-]+)="([^"]*)"/g)].map(([, ...pair]) => pair);
        const component = `(props) => h("svg", { ...${JSON.stringify(Object.fromEntries(given))}, ...props, dangerouslySetInnerHTML: { __html: ${JSON.stringify(body)} } })`;
        return `import { createElement as h } from "react";\n${isCreateReactApp ? `${url} export default url; export const ReactComponent = ${component};` : `export default ${component};`}`;
      }
      // Astro, too, imports an image as an object; without a size, the image keeps its own.
      const isObject = "next" in project.dependencies || "astro" in project.dependencies;
      if (isObject && /\.(png|jpe?g|gif|webp|avif|ico|bmp|svg)$/.test(id)) {
        const sizes = path.join(packageDirectory("next", project.root) ?? "", "dist/compiled/image-size/index.js");
        let size: { width?: number; height?: number } = {};
        try {
          if (existsSync(sizes)) size = createRequire(import.meta.url)(sizes)(readFileSync(id));
        } catch {
          notes.push(`${posix(path.relative(project.root, id))} has no size to read. In Git LFS? Run: git lfs pull`);
        }
        return `${url} export default { src: url, width: ${size.width}, height: ${size.height}, blurDataURL: url };`;
      }
      return null;
    },
    transform(code, id) {
      // A store that a module takes when it loads needs one before the app gets its own.
      if (/\/pinia\/dist\/pinia\.m?js$/.test(id)) return { code: `${code}\nsetActivePinia(createPinia());`, map: null };
      const isUsed = globals.some((name) => new RegExp(`(?<![\\w"'-])${name}(\\?)?\\.`).test(code));
      if (isUsed && !id.startsWith("\0") && /^\s*(import|export|<)/m.test(code)) {
        notes.push(`Only the real app has ${globals.join(" and ")}. Here a stand-in that answers nothing replaces it.`);
        const added = `import "${GLOBALS}";`;
        return { code: id.endsWith(".vue") ? code.replace(/<script\b[^>]*>/, `$&${added}`) : added + code, map: null };
      }
      if (id.startsWith("\0")) return null;
      let fonts = code.replace(/import\s*\{([^}]+)\}\s*from\s*["']next\/font\/google["'];?/g, (_, names: string) =>
        names.replace(/(\w+)(?:\s+as\s+(\w+))?\s*,?/g, (_, font: string, local = font) => {
          googleFonts.add(font.replaceAll("_", " "));
          return `const ${local} = (options) => __googleFont(options, "${font}");`;
        }),
      );
      // On the first line, so that every other line keeps its number.
      if (fonts !== code) fonts = `import __googleFont from "next/font/local";${fonts}`;
      const file = /(\b(?:src|path)\s*:\s*)["']([^"'\n]+\.(?:woff2?|[ot]tf|eot))["']/g;
      if (code.includes("next/font/local")) fonts = fonts.replace(file, '$1new URL("./$2", import.meta.url).href');
      const changed = fonts === code ? null : { code: fonts, map: null };
      // Packages like geist call next/font too.
      if (id.includes("node_modules")) return changed;
      if (/^\s*(?:\/\*[\s\S]*?\*\/|\/\/.*\n|\s)*["']use server["']/.test(code)) {
        actions.add(id);
        return { code: serverActionStubs(code), map: null };
      }
      if ("gatsby" in project.dependencies && /\b(useStaticQuery|StaticQuery)\b/.test(code))
        notes.push("The data of Gatsby's static queries is made up.");
      if (/<style\s+jsx\b/.test(code))
        notes.push("Built without the scoped styles of <style jsx>, so they apply to the whole page here.");
      return changed;
    },
    generateBundle(_, output) {
      if (googleFonts.size)
        notes.push(
          `There is no network while measuring, so these fonts of next/font/google show in a fallback font: ${[...googleFonts].sort().join(", ")}. It is the first of their \`fallback\` option, else sans-serif, serif or monospace.`,
        );
      const used = Object.values(output).flatMap((item) =>
        item.type === "chunk" ? [...actions].sort().flatMap((id) => item.modules[id]?.renderedExports ?? []) : [],
      );
      if (used.length)
        notes.push(
          `Server actions are stubbed: ${used.join("(), ")}(). What your code does with a result is not measured.`,
        );
    },
  };
}

/** Every export of a "use server" module, as a function that reaches no server. */
export function serverActionStubs(code: string): string {
  const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const names = [...outputText.matchAll(/\bexports(?:\.|, ")(?!__)(\w+)/g)].map(([, name]) => name!);
  const stub = (name: string, index: number) =>
    `const action${index} = async () => void (window.__fps.calledAction = true); export { action${index} as ${name} };`;
  return [...(code.match(/^export \* from .*/gm) ?? []), ...[...new Set(names)].map(stub)].join("\n");
}
