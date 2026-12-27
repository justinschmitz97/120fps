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
- `angular.json` | Nx `project.json`: production configuration
  - `fileReplacements`, `styles`, `polyfills`, `stylePreprocessorOptions`,
    `inlineStyleLanguage`, `tsConfig`
  - library: app that imports it, also through other libraries; none: first one
- Sass from packages: also files that `exports` does not name
- `async` and object spread lowered with project's esbuild; `async` only with
  Zone.js
- routes: pages and guards blanked, so no page is in the bundle
- errors with file and line: TypeScript syntax, template syntax

## component

- exported class with `@Component`: name of file, else first one
- inputs: `@Input`, `input()`, `input.required()`, `model()`, with alias
  - `Observable`, `Subject`, `BehaviorSubject`, `FormControl`, `FormGroup`:
    real ones
  - default `<ng-content>`: text
- component of a module: its module is loaded for what the template uses
- sidecar `Card.120fps.ts`: inputs, or component around it

## measuring

- `createApplication()` once, `createComponent()` per mount
- step: inside `NgZone`, then one tick; without Zone.js: tick
- update: component marked for check, inputs unchanged
- `value` + `valueChange`: written back into input

## providers

- `bootstrapApplication(App, …)`: its providers; `bootstrapModule(…)`: those of
  the module
- app initializers: go on after 1 s, since requests stay open
- router: no navigation; `ActivatedRoute` with address of route that shows the
  component, each parameter `1`
- `HttpClient`, animations: provided when asked for
- service without `providedIn`: provided, note
- `…Ref`, `…ActiveModal`, `…ActiveOffcanvas` of a package: stand-in; token of a
  package: made up; note names both
- setup file: `providers`, `setup()`
- else `error` with line for the setup file

## findings

- names: method, else `The template of`, `A handler in the template of`,
  `The constructor of`, `The fields of a class in`
- kinds: `computed`, `linkedSignal` → computed; `effect`, `after…Render`,
  `ngAfter…Init` → effect; constructor, fields, `ngOnInit` → setup
- long list: line of `@for` | `*ngFor`, also around the component of the row

## limits

- no finding about needless change detection
- component whose only content is `<router-outlet>`: shows no page
- not loaded: `scripts` of `angular.json`
- stories: only their `args`
- setup file: default export ignored
- named slots of `<ng-content select>`: empty
