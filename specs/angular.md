# angular

`frameworks/angular.ts`, `angular-app.ts`, `angular-compiler.ts`,
`angular-props.ts`, `runtime/angular.ts`

- version: Angular ≥ 17; older: `error` with installed version
- compiler: project's `@angular/compiler-cli`; none installed: `error` with
  install command

## building

- each own file compiled alone (`experimental-local`), without types
  - whole program instead: `@defer`, error in the file alone
  - result kept on disk until file, template, stylesheet or a file it imports,
    settings or versions change
- packages: Angular's linker, result kept on disk
- `angular.json` | Nx `project.json`: configuration `production`, whatever its
  `defaultConfiguration` says
  - entry: `browser` | `main`; missing file: as without setting
  - `{projectRoot}`, `{workspaceRoot}` of Nx replaced
  - `fileReplacements`, `styles`, `polyfills`, `stylePreprocessorOptions`,
    `inlineStyleLanguage`, `tsConfig`
  - component of another framework in the workspace: none of these
  - `assets`: served at their addresses
  - library: app that imports it, also through other libraries; none: first one
- `--vs`: templates, stylesheets from `includePaths`, children of the version
  before, also renamed or deleted ones; its results are not kept when one of its
  stylesheets or templates changed
- Sass from packages: also files that `exports` does not name
- helpers of decorators: in each file, whatever `noEmitHelpers` says
- `async` and object spread lowered with project's esbuild; `async` only with
  Zone.js
  - no esbuild with Zone.js: note for a file with `await`
- routes: pages and guards blanked, so no page is in the bundle
- errors with file and line: TypeScript syntax, template syntax, also of a child

## component

- exported class with `@Component`: name of file, else first one
- inputs: `@Input`, `input()`, `input.required()`, `model()`, with alias, also
  those of a class it extends in the project
  - named in `inputs: […]` of the decorator, passed on by `hostDirectives`
  - `Observable`, `Subject`, `BehaviorSubject`, `FormControl`, `FormGroup`:
    real ones
  - `TemplateRef`, `ViewContainerRef`: `null`
  - default `<ng-content>`: text
- component of a module: its module is loaded for what the template uses
  - first one that imports the class from this file, relative or by `paths`;
    else by name of the class, nearest first in the workspace
  - `--vs`: version before with its own module, also a deleted one; per folder
    what is there first, then what is gone, changed files of other folders last
- sidecar `Card.120fps.ts`: inputs, or component around it

## measuring

- `createApplication()` once, `createComponent()` per mount
- with Zone.js: default of the Angular version and what the app provides;
  without: zoneless
- step: inside `NgZone`, which checks once; without Zone.js: tick
- update: component marked for check, inputs unchanged
- `value` + `valueChange`: written back into input

## providers

- `bootstrapApplication(App, …)`: its providers; `bootstrapModule(…)`: those of
  the module
- app initializers: go on after 1 s (`STARTED_AFTER_MS`),
  since requests stay open
- router: no navigation; `ActivatedRoute` with address of route that shows the
  component, each parameter `1`
- `HttpClient`, animations: provided when asked for
- service without `providedIn`: provided, note
- `…Ref`, `…ActiveModal`, `…ActiveOffcanvas` of a package: stand-in; token of a
  package: made up; note names both
- setup file: `providers`, `setup()`
- else `error` with line for the setup file; token that is a text: in quotes

## findings

- names: method, else `The template of`, `A handler in the template of`,
  `The constructor of`, `The fields of a class in`
- kinds: `computed`, `linkedSignal` → computed; `effect`, `after…Render`,
  `ngAfter…Init` → effect; constructor, fields, `ngOnInit` → setup
- long list: line of `@for` | `*ngFor`, also around the component of the row

## limits

- no finding about needless change detection
- component whose only content is `<router-outlet>`: shows no page
- not used: `scripts` of `angular.json`, `customWebpackConfig`
- stories: only their `args`
- setup file: default export ignored
- named slots of `<ng-content select>`: empty
