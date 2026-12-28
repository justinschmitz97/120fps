import path from "node:path";
import { RUNTIME, quotedPath } from "./files.js";

const VALUES = quotedPath(path.join(RUNTIME, "values.js"));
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

export const SESSIONS: Record<string, string> = {
  ...Object.fromEntries(["@inertiajs/react", "@inertiajs/vue3"].map((name) => [name, inertia(name)])),
  ...Object.fromEntries(["@clerk/nextjs", "@clerk/clerk-react", "@clerk/react"].map((name) => [name, clerk(name)])),
};

/** Browser stand-ins for framework modules that need a running server or router. */
export const STAND_INS: Record<string, string> = {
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
export const LEGACY: Record<string, string> = {
  "react-dom/client": `import ReactDOM from "react-dom";
export const createRoot = (container) => ({ render: (node) => ReactDOM.render(node, container), unmount: () => ReactDOM.unmountComponentAtNode(container) });`,
  "react/jsx-runtime": `import { createElement, Fragment } from "react"; export { Fragment };
export const jsx = (type, props, key) => createElement(type, key === undefined ? props : { ...props, key }); export const jsxs = jsx;`,
};
