import { anyValue, PROBED } from "./values.js";

const made = new Map<string, unknown>();

/** What a generated module may export under this name: texts, lists, functions, components and objects of them; a name in capitals is a value of an enum. */
function exported(name: string): unknown {
  const value = /^[A-Z][A-Z\d]*(_[A-Z\d]+)*$/.test(name) ? name : anyValue(name);
  if (!/object|function/.test(typeof value) || Array.isArray(value)) return value;
  const fields = value as Record<string | symbol, unknown>;
  return new Proxy(function () {} as unknown as Record<string, unknown>, {
    apply: () => (typeof value === "function" ? value() : value),
    has: (_, key) => key in fields,
    // The code around a module that is no ES module takes over what its prototype has.
    getPrototypeOf: () => unwritten(name) as object,
    get(_, key) {
      if (typeof key === "symbol") return fields[key];
      if (PROBED.test(key)) return undefined;
      return key in Array.prototype || key in String.prototype ? fields[key] : unwritten(key);
    },
  });
}

/** The same object each time, as from a module. */
export function unwritten(name: string): unknown {
  if (!made.has(name)) made.set(name, exported(name));
  return made.get(name);
}
