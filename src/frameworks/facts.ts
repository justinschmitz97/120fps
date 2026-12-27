/** What modules that the frameworks import know of them: from `index.ts` they would import themselves. */
export interface Facts {
  /** Of files with script and markup. */
  ending?: string;
  /** Whether no script holds a component. */
  hasOnlyMarkup?: boolean;
  /** Says that a script holds a component. */
  marks?: RegExp;
  /** Files that only an app built with it starts from. */
  entries?: string[];
  /** The framework's own packages, whose time is not anyone's to fix. */
  core: RegExp;
}

/** The component that stands in for a file that declares its props otherwise. */
export const PROPS = "Props__";

export const REACT = { core: /^(react|react-dom|scheduler)$/ } satisfies Facts;
export const VUE = { ending: "vue", entries: ["{,app/}app.vue"], core: /^(vue|@vue(\/.*)?)$/ } satisfies Facts;
export const LIT = {
  // Libraries pass on what they take from Lit in a module of their own; others have a `@customElement` too, but no render().
  marks:
    /\bfrom\s*["']lit(-element)?(\/[^"']*)?["'][^]*(@customElement\(|\bcustomElements\.define\(|(?<!abstract )\bclass\s+\w+\s+extends\s[^{]*Element\b[^]*\bhtml`)|^(@customElement\(\s*["'`]|(export\s+(default\s+)?)?class\s+\w+\s+extends\s[^{]*\bLitElement\b)[^]*\brender\(\)/m,
  core: /^(lit|lit-html|lit-element|@lit\/.*)$/,
} satisfies Facts;

export const SOLID = { core: /^(solid-js|@solidjs\/(web|signals))$/ } satisfies Facts;

export const SVELTE = {
  ending: "svelte",
  hasOnlyMarkup: true,
  entries: ["src/routes/+layout.svelte"],
  core: /^svelte$/,
} satisfies Facts;

export const ANGULAR = {
  marks: /@angular\/core[^]*^[ \t]*@Component\(/m,
  core: /^(@angular\/(animations|common|compiler|core|forms|platform-browser(-dynamic)?|router)|zone\.js)$/,
} satisfies Facts;

export const FACTS: Facts[] = [REACT, VUE, LIT, SOLID, SVELTE, ANGULAR];
