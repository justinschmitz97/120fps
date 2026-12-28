import type { Any } from "./state.js";
import { anyData, PROBED, UNSET, type Compared } from "./values.js";

/** Makes up what a place has under a name once the app runs. */
type Answer = (name: string) => unknown;

function noteOnce(note: string): void {
  const { notes } = window.__fps;
  if (!notes.includes(note)) notes.push(note);
}

/** `note` is what the report says as soon as one of these values is used. */
export function answering(compared: Compared, note: string): Answer {
  return (name) => {
    noteOnce(note);
    return anyData(name, 0, undefined, 0, compared);
  };
}

/** `["posts", "detail", "id-0"]` → `detail`, `getLatest` → `latest`, since a name with a verb stands for a function. */
const nameIn = (words: unknown[]): string => {
  const name = words.findLast((word) => typeof word === "string" && /^[a-z][a-z_-]+$/i.test(word)) as string;
  return (name ?? "answer").replace(/^(get|fetch)(?=[A-Z])/, "").replace(/^./, (letter) => letter.toLowerCase());
};

/** Queries of TanStack Query have their data from the start and never ask for it. */
export function answerQueries({ prototype }: Any, answer: Answer): void {
  const { defaultQueryOptions } = prototype;
  prototype.defaultQueryOptions = function (given: Any) {
    const options = defaultQueryOptions.call(this, given);
    const data = () => answer(nameIn([options.queryKey].flat(9)));
    const initialData = options.getNextPageParam ? () => ({ pages: [data()], pageParams: [0] }) : data;
    return { ...options, initialData: options.initialData ?? initialData, staleTime: Infinity };
  };
}

/** Per second; far more than any page asks for. */
const MAX_ANSWERS = 500;

/** What reads something gets JSON; the project's own files are there, and nothing is sent anywhere. */
export function answerRequests(answer: Answer): void {
  const { fetch, JSON, Request, Response, XMLHttpRequest } = window;
  const { parse } = JSON;
  const answers = new Map<string, unknown>();
  let [count, since] = [0, 0];
  /** The browser answers this address by itself, with a text that stands for the made-up value. */
  const addressOf = (method: string, asked: string | URL): string | undefined => {
    const { href, pathname } = new URL(asked, location.href);
    if (!/^get$/i.test(method) || /\.\w+$/.test(pathname)) return;
    const now = performance.now();
    if (now - since > 1000) [count, since] = [0, now];
    // A loop that waits for another answer than the made-up one would never end.
    if (++count > MAX_ANSWERS) return;
    const text = JSON.stringify({ madeUp: href });
    if (!answers.has(text)) answers.set(text, answer(nameIn(pathname.split("/"))));
    return `data:application/json,${encodeURIComponent(text)}`;
  };
  JSON.parse = (text, reviver) => (answers.has(text) ? answers.get(text) : parse(text, reviver));
  Response.prototype.json = async function () {
    return JSON.parse(await this.text());
  };
  window.fetch = async (input, options) => {
    const { url, method } = input instanceof Request ? input : { url: input, method: "GET" };
    const address = addressOf(options?.method ?? method, url);
    return address ? fetch(address, { signal: options?.signal }) : fetch(input, options);
  };
  const { open } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (method: string, url: string | URL, ...rest: unknown[]) {
    (open as Function).call(this, method, addressOf(method, url) ?? url, ...rest);
  };
  const { get } = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, "response") as PropertyDescriptor;
  Object.defineProperty(XMLHttpRequest.prototype, "response", {
    get() {
      const response = get?.call(this);
      return answers.get(JSON.stringify(response)) ?? response;
    },
  });
}

/** `$fetch`, by which Nuxt's own hooks ask as well. */
export function answerNuxt(answer: Answer): void {
  const answers = new Map<string, unknown>();
  Object.assign(globalThis, {
    $fetch: async (asked: string) => {
      if (!answers.has(asked)) answers.set(asked, answer(nameIn(asked.split("/"))));
      return answers.get(asked);
    },
  });
}

const isUnset = (value: unknown, key: string) =>
  !UNSET.test(key) &&
  (value == null ||
    (Array.isArray(value) && !value.length) ||
    (value === true && /loading|pending|fetching/i.test(key)));

const isPlain = (value: unknown): value is Any =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

/** Around the component: what the app has in the context, with made-up values where nothing is set yet. */
export function fillContext(React: Any, context: Any, name: string, made: Any, keys: string[], opens: string[]) {
  // An old version may not have it yet.
  if (!context) return (node: unknown) => node;
  function Filled({ children }: { children: unknown }) {
    const value = React.useContext(context);
    const filled = React.useMemo(() => {
      const open = Object.fromEntries(opens.map((key) => [key, true]));
      if (isUnset(value, "")) return opens.length ? { ...made, ...open } : made;
      const unset = isPlain(value) && isPlain(made) ? Object.keys(made).filter((key) => isUnset(value[key], key)) : [];
      if (!unset.length && !opens.length) return value;
      return { ...value, ...Object.fromEntries(unset.map((key) => [key, made[key]])), ...open };
    }, [value]);
    if (filled !== value) {
      noteOnce(`Values of ${name} are made up, since nothing sets them here.`);
      window.__fps.madeUp = new Set([...(window.__fps.madeUp ?? []), name, ...keys]);
    }
    return React.createElement(context.Provider, { value: filled }, children);
  }
  return (node: unknown) => React.createElement(Filled, null, node);
}

/** For `useSelector`, around the component: a Redux state that has a value wherever the component looks. */
export function fillStore(React: Any, context: Any, answer: Answer) {
  // As in a store, a value stays the same object until something changes it.
  const made = new Map<string, unknown>();
  const filled = new WeakMap<object, object>();
  const fill = (state: Any, path: string): object => {
    // A copy, since the state is frozen and a proxy must not answer for a frozen field.
    const proxy = new Proxy({ ...state } as Any, {
      get(own, key) {
        const value = own[key];
        if (typeof key === "symbol" || PROBED.test(key)) return value;
        const place = `${path}.${key}`;
        if (isPlain(value)) return filled.get(value) ?? fill(value, place);
        if (!isUnset(value, key)) return value;
        if (!made.has(place)) made.set(place, answer(key));
        return made.get(place);
      },
    });
    filled.set(state, proxy);
    return proxy;
  };
  function Filled({ children }: { children: unknown }) {
    const value = React.useContext(context);
    const withData = React.useMemo(() => {
      if (!value) return value;
      const getState = () => {
        const state = value.store.getState();
        return filled.get(state) ?? fill(state, "");
      };
      return { ...value, getServerState: getState, store: { ...value.store, getState } };
    }, [value]);
    return React.createElement(context.Provider, { value: withData }, children);
  }
  return (node: unknown) => React.createElement(Filled, null, node);
}
