import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  byName,
  causes,
  commitAll,
  installed,
  lineOf,
  manifest,
  measure,
  onEveryMachine,
  run,
  shown,
  tempDir,
  write,
  type Files,
  OUTSIDE,
} from "./files.js";
import type { Report } from "../src/types.js";

const PROJECT = path.join(import.meta.dirname, "frameworks/angular");
const PACKAGES = path.join(PROJECT, "node_modules");
const isInstalled = existsSync(path.join(PACKAGES, "@angular/core"));

/** The project next to this file with other files in it; `left`: packages it does not have. */
function project(files: Files, left: string[] = [], dependencies: Files = {}, parent?: string): string {
  const { dependencies: own, devDependencies } = JSON.parse(readFileSync(path.join(PROJECT, "package.json"), "utf8"));
  const all = Object.entries<string>({ ...own, ...devDependencies, ...dependencies });
  const kept = Object.fromEntries(all.filter(([name]) => !left.includes(name)));
  const root = tempDir({ "package.json": manifest(kept) }, parent);
  for (const name of ["angular.json", "tsconfig.json", "src"])
    cpSync(path.join(PROJECT, name), path.join(root, name), { recursive: true });
  mkdirSync(path.join(root, "node_modules/@angular"), { recursive: true });
  const names = readdirSync(PACKAGES).filter((name) => !/^(\.|@angular$)/.test(name));
  for (const name of [...names, ...readdirSync(path.join(PACKAGES, "@angular")).map((one) => `@angular/${one}`)])
    if (!left.includes(name)) symlinkSync(path.join(PACKAGES, name), path.join(root, "node_modules", name), "junction");
  return write(root, files);
}

interface Card {
  imports?: string;
  uses?: string;
  members?: string;
  template?: string;
  options?: string;
}

const card = ({ imports = "", uses = "", members = "", template = "<p>Card</p>", options = "" }: Card) =>
  `import * as core from "@angular/core";
import { Component, computed, inject, input, Input, model, output, signal } from "@angular/core";
${imports}

@Component({ selector: "app-card", imports: [${uses}], ${options} template: \`${template}\` })
export class Card {
  ${members}
}
`;

/** Shows its JSON when that is what the test expects, else throws it. */
const sees = (seen: string, expected: unknown, { members = "", template = "", ...rest }: Card = {}) =>
  card({
    ...rest,
    template: `<p>{{ text }}</p>${template}`,
    members: `${members}
  text = "";
  ngAfterContentInit() {
    this.text = JSON.stringify(${seen});
    if (this.text !== ${JSON.stringify(JSON.stringify(expected))}) throw new Error(this.text);
  }`,
  });

/** Longer than any budget. */
const busy = (ms = 60) => `for (const end = performance.now() + ${ms}; performance.now() < end; );`;

/** Not about speed, whatever else the machine does. */
const PATIENT = ["--budget", "mount=999,update=999,interaction=999"];
const EVERY_CAUSE = ["--budget", "mount=1,update=1,interaction=1"];

async function passAll(root: string, components: Files): Promise<Record<string, Report>> {
  write(root, components);
  const { reports } = await measure(root, ...Object.keys(components), ...PATIENT);
  const failed = reports.filter(({ verdict }) => verdict !== "pass");
  expect(failed.map((one) => [one.file, one.error])).toEqual([]);
  expect(reports).toHaveLength(Object.keys(components).length);
  return Object.fromEntries(reports.map((one) => [one.file, one]));
}

const namesOf = ({ metrics }: Report) => metrics.map(({ name }) => name);

// CI sets PROJECT in the job that installs the packages.
describe.skipIf(!isInstalled && process.env.PROJECT !== "angular")("Angular", () => {
  it("makes up inputs of every kind", { timeout: 300_000 }, async () => {
    const root = project(
      {
        "node_modules/topics/package.json": `{ "name": "topics", "types": "index.d.ts" }`,
        "node_modules/topics/index.d.ts": "export interface Subject { title: string }\n",
        "src/app/tone.ts": `import { Directive, input } from "@angular/core";
@Directive({ selector: "[appTone]" })
export class Tone {
  color = input.required<string>();
}
`,
        "src/app/field.ts": `import { Directive, input, Input } from "@angular/core";
@Directive()
export class Field {
  @Input({ required: true }) title!: string;
  hint = input.required<string>();
}
`,
      },
      [],
      { topics: "*" },
    );
    await passAll(root, {
      "src/app/Signals.ts": sees(
        `[typeof this.count(), this.rows().length > 1, typeof this.rows()[0].name, this.size(), this.open(), typeof this.label()]`,
        ["number", true, "string", "m", false, "string"],
        {
          members: `count = input.required<number>();
  rows = input.required<{ name: string }[]>();
  size = input<"s" | "m">("m");
  open = model(false);
  label = input.required<string>({ alias: "heading" });`,
        },
      ),
      "src/app/Listed.ts": sees(
        `[typeof this.title, typeof this.size, typeof this.tone.color()]`,
        ["string", "number", "string"],
        {
          imports: `import { Tone } from "./tone";`,
          options: `inputs: ["title", "size: width"], hostDirectives: [{ directive: Tone, inputs: ["color: shade"] }],`,
          members: `title!: string;\n  size!: number;\n  tone = inject(Tone);`,
        },
      ),
      "src/app/Defaults.ts": sees(`[!!this.link(), !!this.hint(), this.done()(), this.left()]`, [true, true, 7, 3], {
        members: `link = input<string | undefined>(undefined);
  hint = input("");
  done = input(() => 7);
  left = input(3);`,
      }),
      "src/app/Decorated.ts": sees(`[typeof this.user.name, this.rows.length > 1, this.size]`, ["string", true, "m"], {
        members: `@Input({ required: true }) user!: { name: string };
  @Input() rows: string[] = [];
  @Input("width") size = "m";`,
      }),
      "src/app/Objects.ts": sees(
        `[typeof this.name().value, this.form().valid, this.seen]`,
        ["string", true, ["string"]],
        {
          imports: `import { FormControl, FormGroup } from "@angular/forms";\nimport { Observable } from "rxjs";`,
          members: `name = input.required<FormControl<string>>();
  form = input.required<FormGroup>();
  words = input.required<Observable<string>>();
  seen: string[] = [];
  ngOnInit() {
    this.words().subscribe((word) => this.seen.push(typeof word));
  }`,
        },
      ),
      "src/app/Derived.ts": sees(`[typeof this.title, typeof this.hint(), this.size()]`, ["string", "string", 2], {
        imports: `import { Field as Base } from "./field";`,
        members: "size = input(2);",
      }).replace("class Card", "class Card extends Base"),
      "src/app/Slots.ts": sees(`[this.row, typeof this.topic().title]`, [null, "string"], {
        imports: `import { NgTemplateOutlet } from "@angular/common";\nimport type { Subject } from "topics";`,
        uses: "NgTemplateOutlet",
        members: `@Input({ required: true }) row!: core.TemplateRef<unknown>;\n  topic = input.required<Subject>();`,
        template: `<ng-container *ngTemplateOutlet="row" />`,
      }),
      "src/app/Filled.ts": sees(`this.host.nativeElement.querySelector("b").textContent !== ""`, true, {
        members: `host = inject(core.ElementRef);`,
        template: "<b><ng-content /></b>",
      }),
    });
  });

  it("gives a component what the app has", { timeout: 300_000 }, async () => {
    const routes = `import type { Routes } from "@angular/router";
import { Card } from "./Page";
export const orders: Routes = [{ path: "orders/:id", component: Card }];
`;
    const reports = await passAll(project({ "src/app/orders.routes.ts": routes }), {
      "src/app/Shop.ts": sees(
        `[this.currency, environment.name, getComputedStyle(this.host.nativeElement).color]`,
        ["EUR", "production", "rgb(1, 2, 3)"],
        {
          imports: `import { CURRENCY } from "./app.config";\nimport { environment } from "../environment";`,
          members: `currency = inject(CURRENCY);\n  host = inject(core.ElementRef);`,
        },
      ),
      "src/app/Page.ts": sees(
        `[this.route.snapshot.params["id"], this.route.snapshot.url.map((one) => one.path)]`,
        ["1", ["orders", "1"]],
        {
          imports: `import { ActivatedRoute, RouterLink } from "@angular/router";`,
          uses: "RouterLink",
          members: `route = inject(ActivatedRoute);`,
          template: `<a routerLink="/orders/2">Next</a>`,
        },
      ),
    });
    expect(onEveryMachine(reports["src/app/Shop.ts"]!.notes)).toEqual(["Wrapped in providers from src/main.ts."]);
  });

  it("starts from the file that angular.json names, with its production settings", { timeout: 300_000 }, async () => {
    const config = JSON.parse(readFileSync(path.join(PROJECT, "angular.json"), "utf8"));
    const { build } = config.projects.shop.architect;
    build.options.browser = "{projectRoot}/src/main.browser.ts";
    build.defaultConfiguration = "";
    build.options.assets = ["src/assets", { glob: "**/*", input: "pictures", output: "/img/" }];
    const root = project({
      "angular.json": JSON.stringify(config),
      "tsconfig.json": readFileSync(path.join(PROJECT, "tsconfig.json"), "utf8").replace(
        `"compilerOptions": {`,
        `"compilerOptions": { "noEmitHelpers": true,`,
      ),
      "src/assets/langs/en.json": `{ "title": "Corner shop" }`,
      "pictures/shop.svg": `<svg xmlns="http://www.w3.org/2000/svg" />`,
      "src/main.ts": "",
      "src/main.browser.ts": `import type { ApplicationConfig } from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import { App } from "./app/app";
bootstrapApplication(App, { providers: [{ provide: "shop", useValue: "corner" }] } as ApplicationConfig);
`,
    });
    const reports = await passAll(root, {
      "src/app/Card.ts": sees(`[this.shop, environment.name]`, ["corner", "production"], {
        imports: `import { environment } from "../environment";\nconst kept = () => (_owner: object, _name: string) => {};`,
        members: `@kept() shop = inject("shop" as never);`,
      }),
      "src/app/Title.ts": card({
        template: `@if (texts(); as all) {<h1>{{ all.title }}</h1><img src="img/shop.svg" alt="" />}`,
        members: `texts = signal<{ title: string } | undefined>(undefined);
  constructor() {
    void fetch("assets/langs/en.json").then(async (answer) => this.texts.set(await answer.json()));
  }`,
      }),
    });
    expect(onEveryMachine(reports["src/app/Title.ts"]!.notes)).toEqual([
      "Wrapped in providers from src/main.browser.ts.",
    ]);
  });

  it("leaves a component of another framework in the same workspace alone", { timeout: 300_000 }, async () => {
    const root = tempDir({
      "package.json": manifest({ react: "*", "react-dom": "*", "@angular/core": "*", "zone.js": "*" }),
      ...installed("zone.js", "globalThis.Zone = {};"),
      "angular.json": readFileSync(path.join(PROJECT, "angular.json"), "utf8").replace(
        `"browser":`,
        `"polyfills": ["zone.js"], "browser":`,
      ),
      "tsconfig.json": "{}",
      "src/styles.scss": "",
      "libs/docs.ts": `export const example = "@Component({ selector: 'x-card' })";\n`,
      "libs/hint.ts": `import { signal } from "@angular/core";\n/**\n * @Component({ selector: "x-hint" })\n */\nexport const hint = signal("");\n`,
      "libs/Card.tsx": `export default function Card() {
  if ("Zone" in globalThis) throw new Error("patched");
  return <p>Card</p>;
}
`,
    });
    const { reports } = await measure(root, "libs", ...PATIENT);
    expect(reports.map(({ file, verdict, error }) => [file, verdict, error])).toEqual([
      ["libs/Card.tsx", "pass", null],
    ]);
  });

  it("measures a component of a module, and what changes after a wait with Zone.js", { timeout: 300_000 }, async () => {
    const config = JSON.parse(readFileSync(path.join(PROJECT, "angular.json"), "utf8"));
    config.projects.shop.architect.build.options.polyfills = ["zone.js"];
    const root = project({
      "angular.json": JSON.stringify(config),
      "src/main.ts": `import { platformBrowser } from "@angular/platform-browser";
import { AppModule } from "./app/app.module";

platformBrowser().bootstrapModule(AppModule);
`,
      "src/app/app.module.ts": `import { Component, NgModule, Pipe, provideZoneChangeDetection } from "@angular/core";
import { BrowserModule } from "@angular/platform-browser";
import { List } from "./List";

@Pipe({ name: "loud", standalone: false })
export class Loud {
  transform = (text: string) => text.toUpperCase();
}

@Component({ selector: "app-row", standalone: false, template: "<i>row</i>" })
export class Row {}

@NgModule({ imports: [BrowserModule], declarations: [List, Row, Loud], providers: [provideZoneChangeDetection(), { provide: "shop", useValue: "corner" }] })
export class AppModule {}
`,
      "src/app/List.ts": `import { ChangeDetectionStrategy, Component, Inject } from "@angular/core";

@Component({
  selector: "app-list",
  standalone: false,
  changeDetection: ChangeDetectionStrategy.Eager,
  template: \`<h2>{{ shop | loud }}</h2><app-row *ngFor="let one of rows" />\`,
})
export class List {
  rows: number[] = [];
  constructor(@Inject("shop") readonly shop: string) {}
  async ngOnInit() {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await null;
    this.rows = [1, 2, 3];
  }
}
`,
    });
    write(root, {
      "src/app/Once.ts": card({
        options: "changeDetection: core.ChangeDetectionStrategy.Eager,",
        members: `checks = 0;
  constructor() {
    void Promise.resolve().then(() => this.checks);
    setTimeout(() => {
      if (this.checks !== 1) throw new Error(this.checks + " checks");
    });
  }
  ngDoCheck() {
    this.checks++;
  }`,
      }),
    });
    const { reports, output } = await measure(root, "src/app/List.ts", "src/app/Once.ts", ...PATIENT);
    expect(reports.map(shown), output).toEqual([
      ["src/app/List.ts pass", "Wrapped in providers from src/main.ts."],
      ["src/app/Once.ts pass", "Wrapped in providers from src/main.ts."],
    ]);
    // It, its heading, and three rows with an <i> each.
    expect(reports[0]!.domNodes, output).toBe(8);
  });

  it(
    "says what may be missing with Zone.js, but without the esbuild of Angular's build",
    { timeout: 300_000 },
    async () => {
      const config = JSON.parse(readFileSync(path.join(PROJECT, "angular.json"), "utf8"));
      config.projects.shop.architect.build.options.polyfills = ["zone.js"];
      const wait = "async ngOnInit() { await null; }";
      const files = {
        "angular.json": JSON.stringify(config),
        "src/app/Waits.ts": card({ members: wait }),
        "src/app/Plain.ts": card({}),
      };
      // Every folder of this repository finds an esbuild.
      const root = project(files, ["esbuild", "@angular/build"], {}, OUTSIDE);
      const { reports, output } = await measure(root, "src/app/Waits.ts", "src/app/Plain.ts", ...PATIENT);
      const notes = reports.map((one) => one.notes.filter((note) => /esbuild/.test(note)));
      expect(notes, output).toEqual([
        [expect.stringMatching(/^What comes after an await in Waits\.ts may be missing/)],
        [],
      ]);
    },
  );

  it(
    "takes the module that imports the component, not one with a class of the same name",
    { timeout: 300_000 },
    async () => {
      const config = JSON.parse(readFileSync(path.join(PROJECT, "tsconfig.json"), "utf8"));
      const area = (folder: string, from: string): Files => ({
        [`src/app/${folder}/list.ts`]: `import { Component } from "@angular/core";
@Component({ selector: "${folder}-list", standalone: false, template: "<${folder}-row /><${folder}-row />" })
export class List {}
`,
        [`src/app/${folder}/row.ts`]: `import { Component } from "@angular/core";
@Component({ selector: "${folder}-row", standalone: false, template: "<i>1</i>" })
export class Row {}
`,
        [`src/app/modules/${folder}.module.ts`]: `import { NgModule } from "@angular/core";
import { List } from "${from}/list";
import { Row } from "${from}/row";
@NgModule({ declarations: [List, Row] })
export class AreaModule {}
`,
      });
      const paths = { "@areas/*": ["./src/app/*"] };
      const root = project({
        "tsconfig.json": JSON.stringify({ ...config, compilerOptions: { ...config.compilerOptions, paths } }),
        ...area("admin", "../admin"),
        ...area("orders", "@areas/orders"),
      });
      const { reports, output } = await measure(root, "src/app/admin/list.ts", "src/app/orders/list.ts", ...PATIENT);
      expect(
        reports.map(({ domNodes }) => domNodes),
        output,
      ).toEqual([5, 5]);
    },
  );

  it(
    "stands in for what only an open dialog gets, and for a service nobody provides",
    { timeout: 300_000 },
    async () => {
      const root = project(
        {
          "node_modules/dialogs/package.json": `{ "name": "dialogs", "type": "module", "exports": "./index.js" }`,
          "node_modules/dialogs/index.js": `import { InjectionToken } from "@angular/core";
export class DialogRef {}
export const DIALOG_DATA = new InjectionToken("DialogData");
`,
          "node_modules/dialogs/index.d.ts": `export declare class DialogRef { close(): void }
export declare const DIALOG_DATA: import("@angular/core").InjectionToken<{ title: string }>;
`,
        },
        [],
        { dialogs: "*" },
      );
      const reports = await passAll(root, {
        "src/app/Confirm.ts": sees(
          `[typeof this.dialog.close, typeof this.data.title, this.cart.items]`,
          ["function", "string", [1]],
          {
            imports: `import { Injectable } from "@angular/core";
import { DialogRef, DIALOG_DATA } from "dialogs";

@Injectable()
export class Cart {
  items = [1];
}`,
            members: `dialog = inject(DialogRef);\n  data = inject(DIALOG_DATA);\n  cart = inject(Cart);`,
            template: `<button type="button" (click)="dialog.close()">Close</button>`,
          },
        ),
      });
      expect(reports["src/app/Confirm.ts"]!.notes).toEqual(
        expect.arrayContaining([
          "Wrapped in providers from DialogRef, without what whoever opens it passes.",
          "Wrapped in providers from DIALOG_DATA, without what whoever opens it passes.",
          "Wrapped in providers from Cart.",
        ]),
      );
    },
  );

  it("starts an app that waits for a server", { timeout: 300_000 }, async () => {
    const root = project({
      "src/app/app.config.ts": `import { provideAppInitializer, type ApplicationConfig } from "@angular/core";
export const config: ApplicationConfig = { providers: [provideAppInitializer(async () => void (await fetch("/api/user")))] };
`,
    });
    const reports = await passAll(root, { "src/app/Card.ts": card({}) });
    expect(reports["src/app/Card.ts"]!.notes).toContain(
      "No network here. To measure with data, stub fetch in 120fps.setup.ts for: GET /api/user.",
    );
  });

  it("compiles what needs the whole program", { timeout: 300_000 }, async () => {
    const reports = await passAll(project({ "src/app/Late.ts": card({ template: "<i>1</i><i>2</i>" }) }), {
      "src/app/Whole.ts": card({
        imports: `import { Card as Late } from "./Late";`,
        uses: "Late",
        template: "<p>Now</p>@defer (on immediate) {<app-card />}",
      }),
    });
    // It, its text, the other component and what is in that.
    expect(reports["src/app/Whole.ts"]!.domNodes).toBe(5);
  });

  it("compiles a file again when its template or a stylesheet in it changes", { timeout: 300_000 }, async () => {
    const root = project({
      "src/app/Card.html": "<p>1</p>",
      "src/app/Card.scss": `@use "sizes";\n:host { display: block; width: sizes.$width }\n`,
      "src/styles/_sizes.scss": "$width: 100px;\n",
      "src/app/Card.ts": `import { Component, ElementRef, inject, signal } from "@angular/core";
@Component({ selector: "app-card", templateUrl: "./Card.html", styleUrl: "./Card.scss" })
export class Card {
  host = inject(ElementRef).nativeElement;
  wide = signal(false);
  ngAfterViewInit() {
    this.wide.set(this.host.offsetWidth === 200);
  }
}
`,
    });
    const nodes = async () => (await measure(root, "src/app/Card.ts", ...PATIENT)).reports[0]!.domNodes;
    expect(await nodes()).toBe(2);
    write(root, { "src/app/Card.html": "<p>1</p>@if (wide()) {<p>2</p>}" });
    expect(await nodes()).toBe(2);
    write(root, { "src/styles/_sizes.scss": "$width: 200px;\n" });
    expect(await nodes()).toBe(3);
  });

  it("takes the app that uses a library", { timeout: 300_000 }, async () => {
    const app = (name: string) => ({
      [`apps/${name}/project.json`]: JSON.stringify({
        projectType: "application",
        targets: { build: { options: { tsConfig: `apps/${name}/tsconfig.json` } } },
      }),
      [`apps/${name}/tsconfig.json`]: readFileSync(path.join(PROJECT, "tsconfig.json"), "utf8"),
      [`apps/${name}/src/main.ts`]: `import { bootstrapApplication } from "@angular/platform-browser";
import { App } from "./app";
bootstrapApplication(App, { providers: [{ provide: "name", useValue: "${name}" }] });
`,
    });
    const root = project({
      ...app("first"),
      "apps/first/src/app.ts": card({}).replace("class Card", "class App"),
      ...app("second"),
      "apps/second/src/app.ts": card({ imports: `import { Page } from "@shop/page";`, uses: "Page" }).replace(
        "class Card",
        "class App",
      ),
      "libs/page/project.json": `{ "projectType": "library" }`,
      "libs/page/src/index.ts": `import { Card } from "@shop/ui";\nexport const Page = Card;\n`,
      "libs/ui/project.json": `{ "projectType": "library" }`,
      "libs/ui/src/index.ts": `export * from "./Card";\n`,
      "tsconfig.base.json": JSON.stringify({
        compilerOptions: { paths: { "@shop/page": ["libs/page/src/index.ts"], "@shop/ui": ["libs/ui/src/index.ts"] } },
      }),
    });
    for (const name of ["angular.json", "src"]) rmSync(path.join(root, name), { recursive: true });
    const members = `name = inject("name" as never);`;
    write(root, {
      "libs/ui/src/ui.module.ts": `import { Component, NgModule } from "@angular/core";
import { Old } from "./parts/Old";
@Component({ selector: "ui-row", standalone: false, template: "<i>1</i><i>2</i>" })
export class Row {}
@NgModule({ declarations: [Old, Row] })
export class UiModule {}
`,
    });
    const reports = await passAll(root, {
      "libs/ui/src/Card.ts": sees("this.name", "second", { members }),
      "libs/ui/src/parts/Old.ts": `import { Component } from "@angular/core";
@Component({ selector: "ui-old", standalone: false, template: "<ui-row />" })
export class Old {}
`,
    });
    expect(reports["libs/ui/src/parts/Old.ts"]!.domNodes).toBe(4);
  });

  it("names the cause with file and line, and what helps in Angular", { timeout: 300_000 }, async () => {
    const files = {
      "src/app/Setup.ts": card({ members: `constructor() {\n    ${busy()}\n  }` }),
      "src/app/Computed.ts": card({
        members: `sum = computed(() => {\n    ${busy()}\n    return 1;\n  });`,
        template: "<p>{{ sum() }}</p>",
      }),
      "src/app/Handler.ts": card({
        members: `n = signal(0);\n  add() {\n    ${busy()}\n    this.n.set(this.n() + 1);\n  }`,
        template: `<button type="button" (click)="add()">Add {{ n() }}</button>`,
      }),
      "src/app/Called.ts": card({
        members: `n = 0;\n  price() {\n    ${busy(20)}\n    return ++this.n;\n  }`,
        template: "<p>{{ price() }}</p>",
      }),
      "src/app/Leak.ts": card({
        members: `ngOnInit() {\n    window.addEventListener("resize", () => this.toString());\n  }`,
      }),
    };
    const { reports, output } = await measure(project(files), ...Object.keys(files), ...EVERY_CAUSE);
    const found = Object.fromEntries(reports.map((one) => [path.basename(one.file, ".ts"), one]));
    const placeOf = (name: string, text: string) => {
      const file = `src/app/${name}.ts`;
      return `${file}:${files[file as keyof typeof files].split("\n").findIndex((line) => line.includes(text)) + 1}`;
    };
    const says = (name: string) => found[name]!.findings.map(({ title, fix }) => `${title} → ${fix}`).join("\n");
    expect(causes(found["Setup"]!), output).toContain(`hot-function ${placeOf("Setup", "performance.now()")}`);
    expect(says("Setup")).toMatch(
      /The constructor of Card is slow(, mostly in now)? → It runs before the component shows/,
    );
    expect(causes(found["Computed"]!), output).toContain(`hot-function ${placeOf("Computed", "performance.now()")}`);
    expect(causes(found["Handler"]!), output).toContain(`hot-function ${placeOf("Handler", "performance.now()")}`);
    expect(causes(found["Called"]!), output).toContain(`hot-function ${placeOf("Called", "performance.now()")}`);
    // Once, as in the app.
    const update = found["Called"]!.metrics.find(({ name }) => name === "update");
    expect(update!.total / found["Called"]!.metrics[0]!.total, output).toBeGreaterThan(0.5);
    expect(says("Called")).toMatch(/on every change detection: keep the result in a computed\(\)/);
    expect(causes(found["Leak"]!), output).toContain(`leak ${placeOf("Leak", "addEventListener")}`);
    expect(says("Leak")).toMatch(/In ngOnDestroy, /);
  });

  it("points at the loop of a list that is too long", { timeout: 300_000 }, async () => {
    const template = "\n    @for (row of rows; track row) {\n      <p>{{ row }}</p>\n    }\n  ";
    const root = project({
      "src/app/Card.ts": card({ members: "rows = Array.from({ length: 3000 }, (_, i) => i);", template }),
    });
    const { reports, output } = await measure(root, "src/app/Card.ts", ...EVERY_CAUSE);
    expect(causes(reports[0]!), output).toContain(
      `large-dom src/app/Card.ts:${lineOf(path.join(root, "src/app/Card.ts"), "@for")}`,
    );
  });

  it("writes back what a two-way input gets", { timeout: 300_000 }, async () => {
    const root = project({
      "src/app/Card.ts": card({
        members: "open = input(false);\n  openChange = output<boolean>();",
        template: `<button type="button" (click)="openChange.emit(!open())">Toggle</button>@if (open()) {<p>Open</p>}`,
      }),
    });
    const { reports, output } = await measure(root, "src/app/Card.ts", ...PATIENT);
    expect(namesOf(reports[0]!), output).toEqual(["mount", "update", `click "Toggle"`]);
  });

  it("says what is wrong and where, and what to do", { timeout: 300_000 }, async () => {
    const files = {
      "src/app/Token.ts": card({
        imports: `export const API_URL = new core.InjectionToken<string>("address of the api");`,
        members: "url = inject(API_URL);",
      }),
      "src/app/Text.ts": card({ members: `url = inject("BASE_URL" as never);` }),
      "src/app/Broken.html": "<ul>\n  <li>{{ name }}</b></li>\n</ul>\n",
      "src/app/Broken.ts": `import { Component } from "@angular/core";\n@Component({ selector: "app-b", templateUrl: "./Broken.html" })\nexport class Broken { name = 1 }\n`,
      "src/app/Parent.ts": card({
        imports: `import { Broken } from "./Broken";`,
        uses: "Broken",
        template: "<app-b />",
      }),
      "src/app/Syntax.ts": card({ members: "name = ;" }),
      "src/app/Hidden.ts": card({}).replace("export class", "class"),
    };
    const root = project(files);
    const names = Object.keys(files).filter((name) => name.endsWith(".ts"));
    const { reports, output } = await measure(root, ...names, ...PATIENT);
    const errors = Object.fromEntries(reports.map(({ file, error }) => [path.basename(file, ".ts"), error]));
    expect(errors["Token"], output).toMatchObject({
      fix: expect.stringMatching(/provide: API_URL, useValue/),
    });
    expect(errors["Text"], output).toMatchObject({
      fix: expect.stringMatching(/provide: "BASE_URL", useValue/),
    });
    expect(errors["Broken"], output).toMatchObject({ at: { file: "src/app/Broken.html", line: 2 } });
    expect(errors["Parent"], output).toMatchObject({ at: { file: "src/app/Broken.html", line: 2 } });
    expect(errors["Syntax"], output).toMatchObject({
      at: { file: "src/app/Syntax.ts", line: lineOf(path.join(root, "src/app/Syntax.ts"), "name = ;") },
    });
    expect(errors["Hidden"]!.message, output).toMatch(/^Hidden\.ts does not export its component/);

    const bare = project({ "src/app/Card.ts": card({}) }, ["@angular/compiler-cli", "@angular/build"]);
    const { reports: missing } = await measure(bare, "src/app/Card.ts");
    expect(shown(missing[0]!).join("\n")).toMatch(
      /@angular\/compiler-cli is not installed.*→ .*@angular\/compiler-cli/s,
    );
  });

  it("takes values, a setup file and scenes, and writes a file with values", { timeout: 300_000 }, async () => {
    const title = { members: `title = input("none");` };
    const root = project({
      "120fps.setup.ts": `export const providers = [{ provide: "shop", useValue: "Corner" }];\n`,
      "src/app/Mine.ts": sees(`[this.title(), inject("shop" as never)]`, ["Mine", "Corner"], {
        members: `title = input("none");\n  shop = inject("shop" as never);`,
      }).replace(`inject("shop" as never)]`, "this.shop]"),
      "src/app/Mine.120fps.ts": `export default { title: "Mine" };\n`,
      "src/app/Fresh.ts": card({ ...title, template: "<p>{{ title() }}</p>" }),
      "src/app/Around.ts": sees("this.title()", "From outside", title),
      "src/app/Around.120fps.ts": `import { Component } from "@angular/core";
import { Card } from "./Around";
@Component({ selector: "app-around", imports: [Card], template: \`<section><app-card title="From outside" /></section>\` })
export default class Around {}
`,
    });
    const written = await run(root, ["src/app/Fresh.ts", "--init"]);
    expect(written.output).toMatch(/Fresh\.120fps\.ts/);
    const { reports, output } = await measure(
      root,
      "src/app/Mine.ts",
      "src/app/Fresh.ts",
      "src/app/Around.ts",
      ...PATIENT,
    );
    expect(
      byName(reports).map(({ file, verdict, props }) => [path.basename(file), verdict, props]),
      output,
    ).toEqual([
      ["Around.ts", "pass", "Around.120fps.ts"],
      ["Fresh.ts", "pass", "Fresh.120fps.ts"],
      ["Mine.ts", "pass", "Mine.120fps.ts"],
    ]);
  });

  it("compares with the version before", { timeout: 300_000 }, async () => {
    const slow = card({ members: `constructor() {\n    ${busy(30)}\n  }` });
    const root = project({ "src/app/Worse.ts": card({}), "src/app/Same.ts": card({ template: "<p>{{ 1 }}</p>" }) });
    write(root, { ".gitignore": "node_modules\n" });
    commitAll(root);
    write(root, { "src/app/Worse.ts": slow, "src/app/Same.ts": card({ template: "<p>{{ 2 }}</p>" }) });
    const { reports, code, output } = await measure(root, "--vs", "HEAD");
    expect(
      byName(reports).map(({ file, verdict }) => [path.basename(file), verdict]),
      output,
    ).toEqual([
      ["Same.ts", "pass"],
      ["Worse.ts", "fail"],
    ]);
    expect(code).toBe(1);
    expect(causes(reports.find(({ file }) => file.endsWith("Worse.ts"))!), output).toContain(
      `hot-function src/app/Worse.ts:${lineOf(path.join(root, "src/app/Worse.ts"), "performance.now()")}`,
    );
  });

  it("compares with a version that was in a module and had a template file", { timeout: 300_000 }, async () => {
    const module = (declared: string) => `import { NgModule } from "@angular/core";
import { Old } from "./Old";
import { Row } from "./row";
@NgModule({ imports: [Row], declarations: [${declared}] })
export class OldModule {}
export const all = [Old];
`;
    const root = project({
      ".gitignore": "node_modules\n",
      "src/app/row.ts": card({ template: "<i>1</i><i>2</i>" }).replace("class Card", "class Row"),
      "src/app/old.module.ts": module("Old"),
      "src/app/Old.html": "<app-card />",
      "src/app/Old.ts": `import { Component } from "@angular/core";
@Component({ selector: "app-old", standalone: false, templateUrl: "./Old.html" })
export class Old {}
`,
    });
    commitAll(root);
    rmSync(path.join(root, "src/app/Old.html"));
    write(root, {
      "src/app/old.module.ts": module(""),
      "src/app/Old.ts": `import { Component } from "@angular/core";
import { Row } from "./row";
@Component({ selector: "app-old", imports: [Row], template: "<app-card />" })
export class Old {}
`,
    });
    const { reports, output } = await measure(root, "src/app/Old.ts", "--vs", "HEAD");
    expect(
      reports.map(({ verdict }) => verdict),
      output,
    ).toEqual(["pass"]);
    expect(
      reports[0]!.metrics.map(({ before }) => typeof before),
      output,
    ).toEqual(["number", "number"]);
    expect(reports[0]!.notes.join(), output).not.toMatch(/old version|before/i);
  });

  it(
    "compares with the children and stylesheets of before, also when they are gone by now",
    { timeout: 300_000 },
    async () => {
      const parent = (
        uses: string,
        from: string,
        template: string,
        options = "",
      ) => `import { Component, ElementRef, inject } from "@angular/core";
${uses && `import { Row } from "${from}";`}
@Component({ selector: "app-parent", ${options} template: \`${template}\` })
export class Parent {
  host = inject(ElementRef);
  ngAfterViewInit() {
    setTimeout(() => {
      if (!this.host.nativeElement.querySelector("i")) throw new Error("no row");
    });
  }
}
`;
      const row = card({ template: "<i>1</i>" }).replace("class Card", "class Row");
      const toned = (color: string) =>
        sees(`getComputedStyle(this.host.nativeElement).color`, color, {
          options: `styles: \`@use "tone"; @import "my paper"; :host { color: tone.$tone; background: $paper; }\`,`,
          members: "host = inject(core.ElementRef);",
        });
      const late = (from: string) =>
        card({
          imports: `import { Row } from "${from}";`,
          uses: "Row",
          template: "<p>Late</p>@defer (on immediate) {<app-card />}",
        });
      // Two modules, each with a class of the same name.
      const area = (folder: string, version: string): Files => ({
        [`src/app/${folder}/parent.ts`]: parent("", "", `<h2>${version}</h2><${folder}-row />`, "standalone: false,"),
        [`src/app/${folder}/row.ts`]: `import { Component } from "@angular/core";
@Component({ selector: "${folder}-row", standalone: false, template: "<i>1</i>" })
export class Row {}
`,
        [`src/app/${folder}/${folder}.module.ts`]: `import { NgModule } from "@angular/core";
import { Parent } from "./parent";
import { Row } from "./row";
export const version = "${version}";
@NgModule({ declarations: [Parent, Row] })
export class AreaModule {}
`,
      });
      const before = {
        "src/styles/_tone.scss": "$tone: rgb(1, 1, 1);\n",
        "src/styles/tone.css": "p { color: red }\n",
        "src/styles/_my paper.import.scss": "$paper: white;\n",
        ...area("admin", "old"),
        ...area("orders", "old"),
        "src/app/Toned.ts": toned("rgb(1, 1, 1)"),
        "src/app/Moved.ts": parent("Row", "./row", "<app-card />", "standalone: false,").replace(
          /import . Row .*\n/,
          "",
        ),
        "src/app/moved.module.ts": `import { NgModule } from "@angular/core";
import { Moved } from "./Moved";
import { Row } from "./row";
@NgModule({ imports: [Row], declarations: [Moved] })
export class MovedModule {}
`,
        "src/app/Late.ts": late("./kid"),
        "src/app/kid.ts": row,
      };
      before["src/app/Moved.ts"] = before["src/app/Moved.ts"].replace("class Parent", "class Moved");
      const root = project({ ".gitignore": "node_modules\n", "src/app/row.ts": row, ...before });
      commitAll(root);
      rmSync(path.join(root, "src/app/moved.module.ts"));
      rmSync(path.join(root, "src/app/kid.ts"));
      write(root, {
        ...area("admin", "new"),
        ...area("orders", "new"),
        "src/styles/_tone.scss": "$tone: rgb(2, 2, 2);\n",
        "src/app/Toned.ts": toned("rgb(2, 2, 2)"),
        "src/app/Moved.ts": parent("Row", "./row", "<app-card />", "imports: [Row],").replace(
          "class Parent",
          "class Moved",
        ),
        "src/app/Late.ts": late("./child"),
        "src/app/child.ts": row,
      });
      const names = ["src/app/Toned.ts", "src/app/Moved.ts", "src/app/Late.ts", "src/app/orders/parent.ts"];
      const { reports, output } = await measure(root, ...names, "--vs", "HEAD");
      for (const { file, verdict, metrics, notes } of reports) {
        expect([file, verdict, typeof metrics[0]?.before], output).toEqual([file, "pass", "number"]);
        expect(notes.join(), output).not.toMatch(/old version|before|Syntax/i);
      }
      // What the old version was built from is not kept for the new one.
      write(root, before);
      await passAll(root, { "src/app/Toned.ts": before["src/app/Toned.ts"] });
    },
  );
});
