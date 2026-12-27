import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectCauses } from "./apps.js";
import { byName, commitAll, manifest, measure, run, shown, tempDir, write, type Files } from "./files.js";

const PROJECT = path.join(import.meta.dirname, "frameworks/lit");
const isInstalled = existsSync(path.join(PROJECT, "node_modules/lit"));

/** A folder with these files and the packages of the project for Lit, each by itself, so that a test can add one. */
function project(files: Files, version = "."): string {
  const root = tempDir({ ...LIT, ...files });
  const packages = path.join(PROJECT, version, "node_modules");
  mkdirSync(path.join(root, "node_modules"), { recursive: true });
  for (const name of readdirSync(packages).filter((name) => !name.startsWith(".")))
    symlinkSync(path.join(packages, name), path.join(root, "node_modules", name), "junction");
  return root;
}

const LIT: Files = {
  "package.json": manifest({ lit: "*" }),
  "tsconfig.json": JSON.stringify({
    compilerOptions: { target: "ES2022", experimentalDecorators: true, useDefineForClassFields: false },
  }),
};
const IMPORTS = `import { LitElement, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
`;
/** Slow on any machine, in an element with a `sum`. */
const LOOP = "for (let i = 0; i < 3_000_000; i++) this.sum += Math.sqrt((i * this.sum) % 7);";
/** Shows its JSON when that is what the test expects, else throws it. */
const sees = (seen: string, expected: unknown) => `render() {
    const seen = JSON.stringify(${seen});
    if (seen !== ${JSON.stringify(JSON.stringify(expected))}) throw new Error(seen);
    return html\`<p>\${seen}</p><slot></slot>\`;
  }`;

const saidOf = async (root: string, ...targets: string[]) =>
  Object.fromEntries(
    (await measure(root, ...targets)).reports.map((one) => [
      one.file,
      [
        one.component,
        ...shown(one)
          .slice(1)
          .map((note) => `${note}`.replace(/ → null$/, ""))
          .filter((note) => !note.startsWith("Not measured: ")),
      ],
    ]),
  );

// CI sets PROJECT in the job that installs the packages.
describe.skipIf(!isInstalled && process.env.PROJECT !== "lit").concurrent("Lit", { timeout: 600_000 }, () => {
  it("takes the props from the reactive properties, however they are declared", async () => {
    const root = project({
      "decorated.ts": `${IMPORTS}
type Size = "small" | "large";
@customElement("x-decorated")
export class Decorated extends LitElement {
  @property({ type: Array }) rows: { id: number; name: string }[] = [];
  @property({ attribute: false }) user!: { email: string };
  @property() size: Size = "large";
  @property() note?: string;
  @property({ type: Boolean }) dense = false;
  @property() private secret = "own";
  @state() private open = "own";
  ${sees("[this.rows.length, this.rows[1].id, this.user, this.size, this.note, this.dense, this.secret, this.open]", [20, 2, { email: "user@example.com" }, "large", "Note", false, "own", "own"])}
}
`,
      "listed.js": `import { LitElement, html } from "lit";
class Listed extends LitElement {
  static get properties() {
    return { rows: { type: Array }, label: { type: String }, count: { type: Number }, step: { type: Number }, open: { state: true }, _shown: { type: Array } };
  }
  constructor() {
    super();
    this.rows = [];
    this.label = "Clicks";
  }
  ${sees("[this.rows.length, this.label, this.count, this.step, this.open, this._shown]", [20, "Clicks", 20, 1, undefined, undefined])}
}
customElements.define("x-listed", Listed);
`,
      "base.ts": `import { LitElement } from "lit";
import { property } from "lit/decorators.js";
type Constructor = new (...args: any[]) => LitElement;
export const Labelled = <Base extends Constructor>(base: Base) => {
  class WithLabel extends base {
    @property() label?: string;
  }
  return WithLabel as unknown as new (...args: any[]) => LitElement & { label?: string };
};
export abstract class Tagged extends Labelled(LitElement) {
  @property({ attribute: false }) tags: string[] = [];
}
`,
      "inherited.ts": `import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { Tagged } from "./base.js";
@customElement("x-inherited")
export class Inherited extends Tagged {
  @property() city?: string;
  ${sees("[this.label, this.tags.length, this.city]", ["Label", 20, "City"])}
}
`,
      // Files that import from the index that exports them too, and a base class with a decorator above `export default`.
      "kit/index.ts": `export * from "./card.js";\nexport { default as Base } from "./base.js";`,
      "kit/base.ts": `${IMPORTS}
@customElement("x-base")
export default class Base extends LitElement {
  @property() size?: string;
  @property({ attribute: false }) list!: string[];
  render(): unknown { return html\`<p>base</p>\`; }
}`,
      "kit/card.ts": `import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { Base } from "./index.js";
const Sized = Base;
@customElement("x-kit-card")
export class KitCard extends Sized {
  constructor() {
    super();
    this.size = "small";
    this.addEventListener("click", () => { this.list = []; });
  }
  ${sees("[this.size, this.list.length]", ["small", 20])}
}`,
      "rows-base.js": `import { LitElement } from "lit";
class Rows extends LitElement { static properties = { rows: { type: Array } }; }
export default Rows;`,
      "rows.js": `import { html } from "lit";
import Rows from "./rows-base.js";
customElements.define("x-rows", class extends Rows { ${sees("this.rows.length", 20)} });`,
      "nameless.ts": `${IMPORTS}
interface Row { id: number; name: string }
@customElement("x-nameless")
export default class extends LitElement {
  @property({ attribute: false }) rows = [] as Row[];
  ${sees("this.rows.map((one) => typeof one)", [])}
}`,
      "standard/tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" } }),
      "standard/fields.ts": `${IMPORTS}
@customElement("x-fields")
export class Fields extends LitElement {
  @property({ type: Array }) accessor rows: string[] = [];
  @state() accessor open = "own";
  ${sees("[this.rows.length, this.open]", [20, "own"])}
}
`,
      "accessors.ts": `${IMPORTS}
@customElement("x-accessors")
export class Accessors extends LitElement {
  #total = 0;
  @property({ type: Number }) set total(value: number) { this.#total = value * 2; }
  get total() { return this.#total; }
  ${sees("[this.total]", [40])}
}
`,
    });
    expect(await saidOf(root, ".")).toEqual({
      "accessors.ts": ["Accessors"],
      "decorated.ts": ["Decorated"],
      "kit/base.ts": ["base"],
      "kit/card.ts": ["KitCard"],
      "inherited.ts": ["Inherited"],
      "listed.js": ["x-listed"],
      "nameless.ts": ["nameless"],
      "rows.js": ["x-rows"],
      "standard/fields.ts": ["Fields"],
    });
  });

  it("takes a file for Lit that has it from a module of the project, and one with JSX only when it holds an element", async () => {
    const root = project({
      "package.json": manifest({ react: "*", lit: "*" }),
      "base/index.ts": `export * from "lit"; export * from "lit/decorators.js";`,
      "tagged.ts": `import { html, customElement } from "./base/index.js";
import { Box } from "./box.js";
@customElement("x-tagged")
export class Tagged extends Box { render() { return html\`<p>Tagged</p>\`; } }`,
      "box.ts": `import { LitElement } from "./base/index.js";
export abstract class Box extends LitElement {}`,
      "named.ts": `import { LitElement, html } from "./base/index.js";
export class Named extends LitElement { render() { return html\`<p>Named</p>\`; } }`,
      "example.ts": `/**
 * class Mine extends LitElement {}
 */
export const example = 1;`,
      // Of another library, with templates that look the same.
      "fast.ts": `import { FASTElement, customElement, html } from "@microsoft/fast-element";
@customElement({ name: "x-fast", template: html\`<p>Fast</p>\` })
export class Fast extends FASTElement {}`,
      // Shows how others write one.
      "sample.js": `import { useState } from "react";
const code = \`
@customElement("x-mine")
class Mine extends LitElement { render() { return null; } }\`;
export default function Sample() { return <pre>{useState(code)[0]}</pre>; }`,
      // Shows a part made with React inside.
      "both.ts": `import { createElement } from "react";
import { LitElement, html } from "lit";
export class Both extends LitElement { part = createElement("i"); render() { return html\`<p>Both</p>\`; } }`,
      "styled.tsx": `import { css } from "lit";
export const styles = css\`p { color: red }\`;
export default function Styled() { return <p>Styled</p>; }`,
    });
    expect(await saidOf(root, ".")).toEqual({
      "both.ts": ["Both"],
      "named.ts": ["Named"],
      "tagged.ts": ["Tagged"],
      "sample.js": ["sample"],
      "styled.tsx": ["styled"],
    });
    expect(await saidOf(root, "named.ts")).toEqual({ "named.ts": ["Named"] });
  });

  it("finds the element of a file by its class or tag, exported or not, and defines one that has no tag", async () => {
    const element = (name: string, rest = "") =>
      `class ${name} extends LitElement { render() { return html\`<p>${name}</p>\`; } }\n${rest}`;
    const root = project({
      "my-list.ts": `${IMPORTS}
@customElement("my-row") ${element("MyRow")}
@customElement("my-list") ${element("MyList")}`,
      "plain.ts": `${IMPORTS}export default ${element("Plain")}`,
      "tag.ts": `import Late from "./late.js";
Late.define("x-tag");
export * from "./late.js";`,
      "late.ts": `${IMPORTS}
export default class Late extends LitElement {
  static define(tag: string) { customElements.define(tag, this); }
  @property({ type: Array }) rows: string[] = [];
  ${sees("this.rows.length", 20)}
}`,
      "gone.ts": `${IMPORTS}
@customElement("x-gone")
export class Gone extends LitElement {
  render() { return html\`<p>Gone</p>\`; }
  disconnectedCallback() { super.disconnectedCallback(); queueMicrotask(() => this.parentNode!.removeChild(this)); }
}`,
      "two.ts": `${IMPORTS}
@customElement("x-row") ${element("Row")}
@customElement("x-two") export default class Two extends LitElement { @state() private times = 0; render() { return html\`<button @click=\${() => this.times++}>Two</button> \${this.times}\`; } }`,
      "button.ts": `${IMPORTS}
const TAG = "x-button";
export class PressEvent extends Event {}
@customElement("x-icon-button") export ${element("IconButton")}
@customElement(TAG) ${element("Button")}`,
      "helpers.ts": `import { html } from "lit"; export const row = (text: string) => html\`<p>\${text}</p>\`;`,
    });
    expect(await saidOf(root, ".", "tag.ts")).toEqual({
      "button.ts": ["x-button"],
      "gone.ts": ["Gone"],
      "two.ts": ["two"],
      "late.ts": ["late"],
      "my-list.ts": ["my-list"],
      "plain.ts": ["plain"],
      "tag.ts": ["x-tag"],
    });
    expect(await saidOf(root, "my-list.ts#my-row", "my-list.ts#MyRow")).toEqual({ "my-list.ts": ["my-row"] });
    const { reports } = await measure(root, "two.ts", "two.ts#x-row");
    expect(reports.map(({ metrics }) => metrics.map(({ name }) => name))).toEqual([
      ["mount", "update", 'click "Two"'],
      ["mount", "update"],
    ]);
  });

  it("fills slots, and takes scenes from stories, a sidecar and a setup file", async () => {
    const box = (tag: string, expected: string) => `${IMPORTS}
@customElement("${tag}")
export class Box extends LitElement {
  @property() label = "none";
  render() { return html\`<b>\${this.label}</b><slot @slotchange=\${(event: Event) => event.type}></slot><slot name="end"></slot><slot name="own">own</slot>\`; }
  updated() {
    const seen = this.label + "|" + this.textContent!.replace(/\\s+/g, " ").trim() + "|" + (this.parentElement!.id || this.parentElement!.className);
    if (seen !== "${expected}") throw new Error(seen);
  }
}
`;
    const root = project({
      "slots.ts": box("x-slots", "none|TextText|root"),
      "props.ts": box("x-props", "mine|Hi end|root"),
      "props.120fps.ts": `import { html } from "lit";
export default { label: "mine", children: { default: html\`<i>Hi</i> \`, end: "end" } };`,
      "view.ts": box("x-view", "view|inside|wide"),
      "view.120fps.ts": `import { html } from "lit";
export default () => html\`<div class="wide"><x-view label="view">inside</x-view></div>\`;`,
      "node_modules/ui-kit/package.json": JSON.stringify({ name: "ui-kit", main: "index.js", types: "index.d.ts" }),
      "node_modules/ui-kit/index.js": `import { LitElement, html } from "lit";
export class Chip extends LitElement { render() { return html\`<slot></slot>\`; } }`,
      "node_modules/ui-kit/index.d.ts": `import { LitElement } from "lit"; export declare class Chip extends LitElement {}`,
      "chip.ts": `import { css } from "lit";
import { customElement } from "lit/decorators.js";
import { Chip } from "ui-kit";
@customElement("x-chip")
export class MyChip extends Chip { static styles = css\`:host { color: red; }\`; }`,
      "told.ts": box("x-told", "story||frame"),
      "told.stories.ts": `import { html } from "lit";
export default { component: "x-told", decorators: [(story: () => unknown) => html\`<div class="frame">\${story()}</div>\`] };
export const One = { args: { label: "story" } };
export const Two = { render: ({ label }: { label: string }) => html\`<x-told .label=\${label}></x-told>\`, args: { label: "story" } };`,
    });
    expect(await saidOf(root, ".")).toEqual({
      "chip.ts": ["MyChip"],
      "props.ts": ["Box"],
      "slots.ts": ["Box"],
      "told.ts": ["Box"],
      "view.ts": ["Box"],
    });
  });

  it("names the line of a slow function, and advises in the words of Lit", async () => {
    const element = (members: string, before = "") => `${IMPORTS}import { repeat } from "lit/directives/repeat.js";
const busy = (rounds: number, sum = 1) => {
  for (let i = 0; i < rounds * 100_000; i++) sum += Math.sqrt((i * sum) % 7);
  return sum;
};
${before}
@customElement("x-card")
export class Card extends LitElement {
  @property({ type: Array }) rows: { id: number; name: string }[] = [];
  ${members}
}
`;
    const item = `@customElement("x-item")
class Item extends LitElement {
  @property({ attribute: false }) options!: { id: number };
  @property({ attribute: false }) pick?: () => number;
  @property({ type: Number }) size = 1;
  private sum = 0;
  willUpdate() { this.sum = busy(0.05); }
  render() { return html\`<p>\${this.options?.id} \${this.sum}</p>\`; }
}`;
    await expectCauses(
      LIT,
      {
        Render: [
          element("sum = 1;\n  render() {\n    " + LOOP + "\n    return html`<p>${this.sum}</p>`;\n  }"),
          [
            [
              "hot-function",
              LOOP,
              /Card\.render is slow.*willUpdate\(\), only if \(!this\.hasUpdated \|\| changed\.has/,
            ],
          ],
          [["hot-function", "", /useMemo|computed|memo\(/]],
        ],
        Will: [
          element("sum = 1;\n  willUpdate() {\n    " + LOOP + "\n  }\n  render() { return html`<p>${this.sum}</p>`; }"),
          [["hot-function", LOOP, /Card\.willUpdate is slow.*It runs before every update/]],
        ],
        Guarded: [
          element(
            'sum = 1;\n  willUpdate(changed: Map<string, unknown>) {\n    if (!changed.has("rows")) return;\n    ' +
              LOOP +
              "\n  }\n  render() { return html`<p>${this.sum}</p>`; }",
          ),
          [["hot-function", LOOP]],
          [["hot-function", "", /changed\.has/]],
        ],
        Setup: [
          element(
            "sum = 1;\n  constructor() {\n    super();\n    " +
              LOOP +
              "\n  }\n  render() { return html`<p>${this.sum}</p>`; }",
          ),
          [["hot-function", LOOP, /module of its own.*firstUpdated/]],
          [["hot-function", "", /onMounted/]],
        ],
        Leaks: [
          element(`connectedCallback() {
    super.connectedCallback();
    window.addEventListener("resize", () => this.requestUpdate());
    setInterval(() => this.requestUpdate(), 1000);
  }
  render() { return html\`<p>\${this.rows.length}</p>\`; }`),
          [
            ["leak", "window.addEventListener", /"resize" listener.*In disconnectedCallback\(\)/],
            [
              "leak",
              "setInterval",
              /In disconnectedCallback\(\), or hostDisconnected\(\) of a controller, call clearInterval/,
            ],
          ],
        ],
        Cleans: [
          element(`#timer = 0;
  #onResize = () => this.requestUpdate();
  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("resize", this.#onResize);
    this.#timer = window.setInterval(this.#onResize, 1000);
  }
  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("resize", this.#onResize);
    clearInterval(this.#timer);
  }
  render() { return html\`<p>\${this.rows.length}</p>\`; }`),
          [],
          ["leak"],
        ],
        Rows: [
          element(`render() {
    return html\`<h1>All</h1>\${Array.from({ length: 4000 }, (_, i) =>
      html\`<li>Row \${i}</li>\`)}\`;
  }`),
          [["large-dom", "html`<li>", /4,000 <li>/]],
        ],
        Waste: [
          element(
            `@state() private open = false;
  render() {
    return html\`<button @click=\${() => (this.open = !this.open)}>Open</button>\${repeat(
      this.rows,
      ({ id }) => id,
      ({ id }) => html\`<x-item .size=\${2} .options=\${{ id }}
        .pick=\${() => id}></x-item>\`,
    )}\`;
  }`,
            item,
          ),
          [
            [
              "wasted-renders",
              ".options=",
              /x-item re-renders 20× with nothing new to show: Card passes a new `options`, `pick` each time.*one by one.*Keep one function for `pick` in a field of the class, and have <x-item> call it/,
            ],
          ],
          [["wasted-renders", "", /memo|useCallback/]],
        ],
        Closed: [
          element(
            `@state() private big = false;
  render() {
    return html\`<button @click=\${() => (this.big = !this.big)}>Big</button><x-drawn .draw=\${(n: number) => html\`<b>\${this.big ? n : 0}</b>\`}></x-drawn>\`;
  }`,
            `@customElement("x-drawn")
class Drawn extends LitElement {
  @property({ attribute: false }) draw!: (n: number) => unknown;
  render() { return html\`\${this.draw(1)}\${busy(1)}\`; }
}`,
          ),
          [["wasted-renders", ".draw=", /If <x-drawn> calls it to render, also pass it `big`/]],
        ],
        Drawn: [
          element(
            `private drawn = 0;
  render() {
    this.drawn++;
    return html\`<button @click=\${() => this.requestUpdate()}>Next</button><x-plot .isOn=\${(n: number) => n === this.drawn % 2}></x-plot><x-pick .isOn=\${(n: number) => n === this.drawn % 2}></x-pick>\`;
  }`,
            `@customElement("x-plot")
class Plot extends LitElement {
  @property({ attribute: false }) isOn!: (n: number) => boolean;
  updated() { for (let i = 0; i < 9; i++) if (this.isOn(i)) this.renderRoot.querySelector("canvas")!.getContext("2d")!.fillRect(i, 0, 1, 9); }
  render() { return html\`<canvas></canvas>\${busy(1)}\`; }
}
@customElement("x-pick")
class Pick extends LitElement {
  @property({ attribute: false }) isOn!: (n: number) => boolean;
  render() { return html\`<input type="checkbox" .checked=\${this.isOn(1)}>\${busy(1)}\`; }
}`,
          ),
          [],
          ["wasted-renders"],
        ],
        Own: [
          element(
            `updated() { window.dispatchEvent(new Event("ping")); }
  render() { return html\`<x-own></x-own>\`; }`,
            `@customElement("x-own")
class Own extends LitElement {
  @state() private box = { width: 0 };
  private measure = () => { this.box = { width: 0 }; };
  connectedCallback() { super.connectedCallback(); window.addEventListener("ping", this.measure); }
  disconnectedCallback() { super.disconnectedCallback(); window.removeEventListener("ping", this.measure); }
  render() { return html\`<b>\${this.box.width} \${busy(1)}</b>\`; }
}`,
          ),
          [],
          ["wasted-renders"],
        ],
        Kept: [
          element(
            `private options = { id: 1 };
  render() { return html\`<x-item .options=\${this.options}></x-item>\`; }`,
            item,
          ),
          [],
          ["wasted-renders"],
        ],
      },
      undefined,
      project,
    );
  });

  it("names a context without a value, and answers it from the setup file", async () => {
    const theme = `import { createContext } from "@lit/context";
export const theme = createContext<{ color: string }>("theme");`;
    const card = `${IMPORTS}import { consume } from "@lit/context";
import { theme } from "./theme.js";
@customElement("x-card")
export class Card extends LitElement {
  @consume({ context: theme, subscribe: true })
  @state()
  private theme!: { color: string };
  render() {
    return html\`<p>\${this.theme.color}</p>\`;
  }
}`;
    const missing = project({ "theme.ts": theme, "card.ts": card });
    const { reports } = await measure(missing, "card.ts");
    expect(reports[0]!.error).toMatchObject({ kind: "render", at: { file: "card.ts", line: 11 } });
    expect(reports[0]!.error!.fix).toContain("Nothing here provides theme of theme.ts.");
    expect(reports[0]!.error!.fix).toContain("export const contexts = new Map([[theme, { color: FILL_IN }]]);");
    const given = project({
      "theme.ts": theme,
      "card.ts": `const BUILD = __BUILD__;\n${card}`.replace(
        "return",
        `if (this.theme.color + this.parentElement!.className !== "redapp") throw new Error("no");\n    return`,
      ),
      "120fps.setup.ts": `import { html } from "lit";
import { theme } from "./theme.js";
(globalThis as any).__BUILD__ = "1";
export const contexts = new Map([[theme, { color: "red" }]]);
export default (content: unknown) => html\`<div class="app">\${content}</div>\`;`,
    });
    expect(await saidOf(given, "card.ts")).toEqual({
      "card.ts": ["Card", "Wrapped in providers from 120fps.setup.ts."],
    });
  });

  it("draws the element again for an update, compares versions, and writes a sidecar", async () => {
    const list = (rounds: number) => `${IMPORTS}
@customElement("x-list")
export class List extends LitElement {
  @property({ attribute: false }) rows: { id: number; name: string }[] = [];
  render() {
    let sum = 0;
    for (let i = 0; i < ${rounds}_000_000; i++) sum += Math.sqrt((i * sum) % 7);
    return html\`<p>\${sum}</p>\${this.rows.map(({ name }) => html\`<li>\${name}</li>\`)}\`;
  }
  shouldUpdate(changed: Map<string, unknown>) { return changed.has("rows"); }
}
`;
    const root = project({ "list.ts": list(1), "same.ts": list(1).replaceAll("x-list", "x-same") });
    commitAll(root);
    write(root, { "list.ts": list(6), "same.ts": `${list(1).replaceAll("x-list", "x-same")}// changed` });
    const { reports } = await measure(root, "list.ts", "same.ts", "--vs", "HEAD");
    expect(byName(reports)).toMatchObject([
      {
        file: "list.ts",
        metrics: [
          { name: "mount", change: "slower" },
          { name: "update", change: "slower" },
        ],
        findings: [{ id: "hot-function", at: { file: "list.ts", line: 9 } }],
      },
      {
        file: "same.ts",
        metrics: [
          { name: "mount", change: "same" },
          { name: "update", change: "same" },
        ],
      },
    ]);
    const update = reports.find(({ file }) => file === "list.ts")!.metrics.find(({ name }) => name === "update")!;
    expect(update.total).toBeGreaterThan(20);
    expect((await run(root, ["list.ts"])).output).toContain("update (full render)");

    await run(root, ["list.ts", "--init"]);
    expect(readFileSync(path.join(root, "list.120fps.ts"), "utf8")).toBe(
      `// Props for list. What you leave out is made up.
export default {
  rows: Array.from({ length: 20 }, (_, i) => ({ id: i + 1, name: \`Name \${i}\` })),
};
`,
    );
  });

  it("measures Lit 2 as well", async () => {
    const root = project(
      {
        "child.ts": `${IMPORTS}
@customElement("x-child")
export class Child extends LitElement {
  @property({ attribute: false }) item = {};
  render() { return html\`<b>child</b>\`; }
}`,
        "card.ts": `import "./child";
${IMPORTS}
@customElement("x-card")
export class Card extends LitElement {
  @property({ attribute: false }) rows: { id: number; name: string }[] = [];
  private sum = 1;
  willUpdate() {
    ${LOOP}
  }
  render() { return html\`<ul>\${this.rows.map(({ name }) => html\`<li>\${name}</li>\`)}</ul><x-child .item=\${{ a: 1 }}></x-child>\`; }
}`,
      },
      "version-2",
    );
    const { reports } = await measure(root, "card.ts");
    expect(reports).toMatchObject([
      { given: { rows: expect.anything() }, verdict: "fail", findings: [{ id: "hot-function", at: { line: 10 } }] },
    ]);
  });

  it("calls setConfig(), and says what to do for lit-element 2 and for an element that shows nothing", async () => {
    const card = (call: string) => `${IMPORTS}
class Base extends LitElement {
  @state() protected config?: { title: string };
  ${call}(config: { title: string }) { this.config = config; }
}
@customElement("x-card")
export class Card extends Base {
  @property({ attribute: false }) unit!: { name: string };
  render() {
    if (!this.config) return "";
    const seen = this.config.title + this.unit.name;
    if (seen !== "TitleName") throw new Error(seen);
    return html\`<p>\${seen}</p>\`;
  }
}`;
    const waiting = project({
      "waits.ts": card("setConfig"),
      "other.ts": card("load"),
      // A value where the default is a function that gives one.
      "either.ts": `${IMPORTS}
@customElement("x-either")
export class Either extends LitElement {
  @property() label: string | (() => string) = () => "None";
  ${sees("this.label", "Given")}
}`,
      "either.120fps.ts": `export default { label: "Given" };`,
    });
    write(waiting, {
      "parts.ts": `${IMPORTS}
@customElement("x-parts")
export class Parts extends LitElement {
  render() { return html\`<x-row></x-row><p>One</p><p>Two</p>\`; }
}`,
    });
    expect(await saidOf(waiting, ".")).toEqual({
      "waits.ts": ["Card"],
      "either.ts": ["Either"],
      "other.ts": [
        "Card",
        "It renders nothing with made-up values for unit. Measure a component that uses it, or give it props that show something: npx 120fps other.ts --init",
      ],
      "parts.ts": [
        "Parts",
        'Not registered, so only empty tags: x-row. Register them in 120fps.setup.ts next to your package.json: export const setup = () => import("FILL_IN"); with the file that defines <x-row>',
      ],
    });
    await run(waiting, ["waits.ts", "--init"]);
    expect(readFileSync(path.join(waiting, "waits.120fps.ts"), "utf8")).toContain('setConfig: { title: "Title" },');

    const parts = tempDir({
      "package.json": manifest({ "lit-html": "^3.3.0" }),
      "part.js": `import { html, render } from "lit-html";
customElements.define("x-part", class extends HTMLElement { connectedCallback() { render(html\`<p>Part</p>\`, this); } });`,
    });
    expect((await run(parts, ["part.js"])).output).toContain("This project has lit-html ^3.3.0, but not lit.");
    const old = tempDir({
      "package.json": manifest({ "lit-element": "^2.5.1" }),
      "old.js": `import { LitElement, html } from "lit-element";
customElements.define("x-old", class extends LitElement { render() { return html\`<p>Old</p>\`; } });`,
    });
    expect((await run(old, ["old.js"])).output).toContain(
      "This project has lit-element ^2.5.1, but not lit. 120fps needs Lit 2.",
    );
  });
});
