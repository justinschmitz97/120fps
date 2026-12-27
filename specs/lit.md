# Lit

- Lit ≥ 2, same code for both majors; `lit-element`, `lit-html` or
  `@lit/reactive-element` without `lit`: `error`, names it with version
- no compiler, no plugin
- decorators: `experimentalDecorators` of tsconfig, else those of the standard,
  also on `accessor`

## which element

- file: imports `lit` and has `@customElement`, `customElements.define` or
  `class … extends …Element` with `` html` ``
  - without that import, as where a module of the project passes Lit on:
    `render()` and `class … extends LitElement` or `@customElement("…")`
  - `.ts`, `.js` like that: Lit, whatever else project has, unless it imports
    another framework; `.tsx`, `.jsx`: only like that, else import of `lit` says
    nothing
- several: the asked one (`file.ts#my-row`, `file.ts#MyRow`) → default export →
  named most like the file → first exported with tag → first exported → first
- not one: `extends …Event`, `…Error`, `…Controller`
- not exported: taken by its tag; no tag: gets one
- file that only defines imported class (`Button.define("my-button")`): that class
- mixins and abstract classes: none of their own

## props

- `@property()`, `static properties`, also of base classes and mixins of project
- types: field, setter, JSDoc, else `type:` of the options
- not given: `@state()`, `state: true`, private, protected, `_name`, `@consume`,
  what every HTML element has, like `id` and `title`
- field's or constructor's value: its default, like that of a React prop
- `children`: text for default slot and each named slot without content of its own
  - sidecar: text or template for default slot | object by slot name
- set as properties before the element is on the page, as a template does
- method `set…(x)` that sets a field which `render()` tests, like `setConfig()` of
  cards of Home Assistant: called first, with a value from the type of `x`
  - property whose default is a function: set

## scenes

- sidecar: props | function | template; stories: `args`, `render`, decorators
- setup file
  - default export: `(content) => html`, around the element
  - `contexts`: `Map` of context → value for `@consume`, `ContextConsumer`
  - `setup()` as in React

## measuring

- mount: element on the page, all updates done
- update: `requestUpdate()` on the element, on all in a scene of its own; label
  `update (full render)`
  - Lit skips equal values, so a parent that passes them again costs nothing
  - own `shouldUpdate()`: told that all properties have changed
- open shadow roots: nodes, controls, listeners, text and styles count
  - closed ones: not looked into

## findings

- needless update: every changed property of a nested element is a new object,
  array or function that looks like the old one
  - names template that passes it; none for updates without changed property, for
    its own `@state()`, or when it then shows something else, also in a field
  - new function: none for an element with `updated()` or `firstUpdated()`, which
    may draw with it on a canvas
  - of the measured element itself: none
- advice: `willUpdate()` with `!this.hasUpdated || changed.has()`, `firstUpdated()`,
  `disconnectedCallback()`; never memo, hooks or computed
- rows: `html` in `map`, `repeat`, `Array.from`
- none: missing keys, effects that set state

## errors and notes

- tag nobody defined: as an unregistered Vue component, advice `import()` in
  `setup()`
