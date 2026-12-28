/** Stand-ins for props that have no type: guesses from the name, and otherwise an object that copes with most uses. */
const LIST =
  /(items|options|(?<!meta)data|rows|entries|records|elements|list|users|products|columns|tabs|steps|messages|results|tags)$/i;
const TEXT =
  /^(name|title|label|text|value|content|body|bio|description|summary|message|slug|status|type|role|first_?name|last_?name|username|email|phone|city|country|avatar|placeholder)$|(Name|Title|Text|Label)$/;
const NUMBER =
  /(count|total|price|amount|balance|quantity|qty|index|size|progress|percent|score|rating|average|(percent|us|cover|(?<![a-z]))age|width|height|length|page|pages|step|max|min|duration|delay)$/i;
const DATE_WORD =
  /(date|time|timestamp|deadline|birthday|since|until|updated|created|joined|expires|expiry|due|modified|published|_at|_on)$|^(date|start$|end$|day$|month$)/i;
export const IMAGE =
  /^(src|srcset)$|(image|avatar|photo|picture|logo|poster|thumbnail|cover)(url|src|uri)?$|[a-z]Src$/i;
/** `currency_code` reads like `currencyCode`. */
export const camelCase = (name: string) =>
  name.replace(/(?<=[a-z0-9])_([a-z])/g, (_, next: string) => next.toUpperCase());
/** What narrows a list down, where any made-up text would hide every row. */
export const QUERY = /^(query|search|filter|keyword|q)(Text|Term|String)?$|(Query|Search|Filter|Keyword)(Text|Term)?$/;
export const PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const FLAG =
  /^(is|has|can|should|show|hide)[A-Z]|^(disabled|loading|active|checked|selected|open|error|completed|done)$/;
/** Calls the harness, React, Vue and Lit make to find out what an object is. */
export const PROBED =
  /^(\$\$typeof|then|toJSON|nodeType|prototype|constructor|ref|isReactComponent|contextTypes|displayName|propTypes)$|^_[_$]/;

export function looksLikeDate(name: string): boolean {
  return (
    /[a-z](At|On)$|^check(In|Out|_in|_out)$|^last(Seen|Login|Active|Activity|Visit|Sync|Run|Used)$/.test(name) ||
    DATE_WORD.test(name)
  );
}

/** What a server leaves out at the end, which else never comes, and what shows a failure. */
export const UNSET = /^next(?![a-z])|[cC]ursor$|^has_?([nN]ext|[mM]ore)|([eE]rror|[fF]ailure)s?$|[fF]ailed$/;
/** Marks what comes from a server, a store or a context; holds the names that were asked for. */
const DATA = Symbol("data");

/** The literals the code compares a name with. */
export type Compared = Record<string, string[]> & { [DATA]?: Set<string> };

const DAY_MS = 864e5;
/** What the end or the beginning of a name says about its value. */
const BY_NAME: [names: { test(name: string): boolean }, value: (index: number, name: string) => unknown][] = [
  [/^[A-Z](?![A-Z\d]*_[A-Z\d_]*$)\w*$|[iI]con$|[cC]omponent$/, () => () => null],
  [FLAG, () => false],
  [
    { test: looksLikeDate },
    (index, name) => new Date(1.7e12 + index * DAY_MS).toISOString().slice(0, /^month$/i.test(name) ? 7 : 24),
  ],
  [NUMBER, (index) => index + 1],
  [IMAGE, () => PIXEL],
  [/^link$/, () => "#"],
  [/(url|website|href)$/i, (index) => `https://example.com/${index}`],
  [/^(id|key)$|(_id|Id)$/, (index) => `id-${index}`],
  [/colou?r$/i, () => "#3366ff"],
  [/currency(_?code)?$/i, () => "USD"],
];

/** What `name` says about a value; `list` when the code calls a list method on it; `depth` counts the values around it. */
export function anyValue(key: string, index = 0, list = LIST.test(key), depth = 0, compared: Compared = {}): unknown {
  const name = camelCase(key);
  compared[DATA]?.add(key);
  if (compared[DATA] && UNSET.test(name)) return undefined;
  // `column.render?.(row)`: whoever has a function there passes it, all others leave it out.
  if (depth && /^(render|formatter)$/.test(name)) return undefined;
  if (/^on[A-Z]|^(set|handle|get|fetch|render)[A-Z]/.test(name)) return () => {};
  if (name === "children") return "Text";
  const literals = !list && Object.hasOwn(compared, key) && compared[key];
  if (literals && literals.length) return literals[index % literals.length];
  // Code that walks a tree would never get to the end of one that grows while it is read.
  const length = depth ? (depth < 3 ? 3 : 0) : 20;
  const itemName = name.replace(/s$/, "") || name;
  if (list) return Array.from({ length }, (_, item) => itemValue(itemName, item, depth + 1, compared));
  const isQuery = QUERY.test(name);
  // Money of Shopify, whose amount is a text.
  if (literals) return unknownValue("3", name, index, depth, { ...compared, amount: ["3"] });
  const [, known] = BY_NAME.slice(0, isQuery ? 2 : undefined).find(([names]) => names.test(name)) ?? [];
  if (known) return known(index, name);
  const text = isQuery ? "" : `${name} ${index + 1}`;
  return !isQuery && TEXT.test(name) ? text : unknownValue(text, name, index, depth, compared);
}

/** The same in place of what a server, a store or a context has. */
export function anyData(key: string, index = 0, list?: boolean, depth = 0, compared: Compared = {}): unknown {
  return anyValue(key, index, list, depth, { ...compared, [DATA]: (window.__fps.madeUp ??= new Set()) });
}

/** `messages` may be texts as well as objects, so an item is both. */
function itemValue(name: string, index: number, depth: number, compared: Compared): unknown {
  const value = anyValue(name, index, false, depth, compared);
  return typeof value === "string" ? unknownValue(value, name, index, depth, compared) : value;
}

/** Renders as text, answers string and list methods, and makes up every field that is read from it. */
function unknownValue(text: string, name: string, index: number, depth: number, compared: Compared): unknown {
  const fields = new Map<string | symbol, unknown>();
  // What the report shows of this value: the fields that were read, or the list.
  const data: Record<string, unknown> = {};
  let items: unknown;
  let isText = false;
  const list = () => (items ??= anyValue(name, 0, true, depth, compared));
  const read = (field: string | symbol): unknown => {
    // Rendered or printed, it is the text to whoever looks, whatever else is read from it.
    isText ||= field === Symbol.toPrimitive || field === Symbol.iterator;
    if (field === Symbol.toPrimitive) return (hint: string) => (hint === "number" ? index + 1 : text);
    // React renders an iterable, but refuses an object.
    if (field === Symbol.iterator) return () => [text][Symbol.iterator]();
    if (field === "at120fps") return (other: number) => itemValue(name, other, depth, compared);
    if (field === "read120fps") return isText ? {} : (items ?? data);
    if (typeof field === "symbol" || PROBED.test(field)) return undefined;
    // Only a list is copied as a whole, as Solid does before it shows one.
    if (field === "slice")
      return (...of: number[]) => (of[0] || of.length > 1 ? text.slice(...of) : (list() as unknown[]).slice());
    if (field in String.prototype) return fieldOf(text, field);
    if (field in Number.prototype) return fieldOf(index + 1, field);
    // `entries` in `{ heading, entries }` is data, although arrays have a method of that name.
    if (field in Array.prototype && !LIST.test(field)) return fieldOf(list(), field);
    return (data[field] = anyValue(field, index, undefined, depth, compared));
  };
  return new Proxy(
    {},
    {
      has: (own, field) =>
        field === "at120fps" || (typeof field === "string" && field in Array.prototype) || Object.hasOwn(own, field),
      get(own, field) {
        // What a store of Solid has put on it.
        if (Object.hasOwn(own, field)) return Reflect.get(own, field);
        if (!fields.has(field)) fields.set(field, read(field));
        return fields.get(field);
      },
    },
  );
}

/** Methods work without the value they come from. */
function fieldOf(value: unknown, name: string): unknown {
  const field = (value as Record<string, unknown>)[name];
  return typeof field === "function" ? field.bind(value) : field;
}
