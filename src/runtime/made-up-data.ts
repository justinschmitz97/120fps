import type { Any } from "./state.js";
import { anyValue, PROBED } from "./values.js";

type Compared = Record<string, string[]>;
/** A place that has data once the app runs: `answer` makes up what goes there under a name. */
type Answer = (name: string) => unknown;

/** `note` is what the report says as soon as one of these values is used. */
export function answering(compared: Compared, note: string): Answer {
  return (name) => {
    const { notes } = window.__fps;
    if (!notes.includes(note)) notes.push(note);
    return anyValue(name, 0, undefined, 0, compared);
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

/** What only reads something gets JSON; the project's own files are there, and nothing is sent anywhere. */
function answerTo(method: string, address: string | URL, answer: Answer): unknown {
  const { pathname } = new URL(address, location.href);
  return /^get$/i.test(method) && !/\.\w+$/.test(pathname) ? answer(nameIn(pathname.split("/"))) : undefined;
}

export function answerRequests(answer: Answer): void {
  const { fetch, XMLHttpRequest: Request } = window;
  window.fetch = async (input, options) => {
    const { url, method } = new window.Request(input, options);
    const data = answerTo(method, url, answer);
    if (data === undefined) return fetch(input, options);
    const response = new Response("{}");
    return Object.assign(response, { json: async () => data, clone: () => response });
  };
  window.XMLHttpRequest = class extends Request {
    private data: unknown;
    override open(method: string, address: string | URL, ...rest: unknown[]): void {
      this.data = answerTo(method, address, answer);
      (super.open as Function)(method, address, ...rest);
    }
    override send(body?: XMLHttpRequestBodyInit): void {
      if (this.data === undefined) return super.send(body);
      const fields = { readyState: 4, status: 200, statusText: "OK", response: this.data, responseText: this.data };
      for (const [name, value] of Object.entries(fields)) Object.defineProperty(this, name, { value });
      for (const name of ["readystatechange", "load", "loadend"])
        queueMicrotask(() => this.dispatchEvent(new ProgressEvent(name)));
    }
  };
}

const isUnset = (value: unknown, key: string) =>
  value == null ||
  value === false ||
  (Array.isArray(value) && !value.length) ||
  (value === true && /loading|pending|fetching/i.test(key));

const isPlain = (value: unknown): value is Any =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

/** Around the component: what the app has in the context, with made-up values where nothing is set yet. */
export function fillContext(React: Any, context: Any, name: string, made: Any) {
  const { notes } = window.__fps;
  function Filled({ children }: { children: unknown }) {
    const value = React.useContext(context);
    const filled = React.useMemo(() => {
      if (isUnset(value, "")) return made;
      const unset = isPlain(value) && isPlain(made) ? Object.keys(made).filter((key) => isUnset(value[key], key)) : [];
      return unset.length ? { ...value, ...Object.fromEntries(unset.map((key) => [key, made[key]])) } : value;
    }, [value]);
    const note = `Values of ${name} are made up, since nothing sets them here.`;
    if (filled !== value && !notes.includes(note)) notes.push(note);
    return React.createElement(context.Provider, { value: filled }, children);
  }
  return (node: unknown) => React.createElement(Filled, null, node);
}

/** A Redux state that has a value wherever the component looks. An error stays unset, or it would take the place of the rest. */
function filledState(state: object, answer: Answer): object {
  const made = new Map<string | symbol, unknown>();
  // A copy, since the state is frozen and a proxy must not answer for a frozen field.
  return new Proxy({ ...state } as Any, {
    get(own, key) {
      const value = own[key];
      if (typeof key === "symbol" || PROBED.test(key) || /error/i.test(key)) return value;
      if (value === false || (!isPlain(value) && !isUnset(value, key))) return value;
      if (!made.has(key)) made.set(key, isPlain(value) ? filledState(value, answer) : answer(key));
      return made.get(key);
    },
  });
}

/** For `useSelector`, around the component. */
export function fillStore(React: Any, context: Any, answer: Answer) {
  function Filled({ children }: { children: unknown }) {
    const value = React.useContext(context);
    const filled = React.useMemo(() => {
      if (!value) return value;
      const states = new WeakMap<object, object>();
      const getState = () => {
        const state = value.store.getState();
        if (!states.has(state)) states.set(state, filledState(state, answer));
        return states.get(state);
      };
      return { ...value, getServerState: getState, store: { ...value.store, getState } };
    }, [value]);
    return React.createElement(context.Provider, { value: filled }, children);
  }
  return (node: unknown) => React.createElement(Filled, null, node);
}

/** Lists that the app loads into its Pinia stores when it starts. */
export function fillStores(app: Any, getActivePinia: () => Any, compared: Compared): void {
  const pinia = getActivePinia();
  if (!pinia._a) app.use(pinia);
  pinia.use(({ store }: Any) => {
    const empty = Object.keys(store.$state).filter(
      (key) => Array.isArray(store.$state[key]) && !store.$state[key].length,
    );
    for (const key of empty) store.$state[key] = anyValue(key, 0, true, 0, compared);
    if (empty.length)
      window.__fps.notes.push(`Made up, since they are empty here: ${empty.join(", ")} of the store ${store.$id}.`);
  });
}
