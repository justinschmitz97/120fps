/** What modules that the frameworks import know of them: from `index.ts` they would import themselves. */
export interface Facts {
  /** Of files with script and markup. */
  ending?: string;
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

export const ANGULAR = {
  marks: /@angular\/core[^]*@Component\(/,
  core: /^(@angular\/(animations|common|compiler|core|forms|platform-browser(-dynamic)?|router)|zone\.js)$/,
} satisfies Facts;

export const FACTS: Facts[] = [REACT, VUE, ANGULAR];
