# props

## where scenes come from

First match wins:

1. sidecar `X.120fps.tsx` beside `X.tsx`, default export:
   - component, or props object laid over made up props
2. `X.stories.tsx`: every story
   - React: `args`, `render`, decorators, `parameters`, `loaders`; Vue: `args`
   - loader without answer after 1 s (`LOADERS_MS`): story goes on with what
     is loaded
3. made up from prop types by TypeScript checker

- `Table.tsx#Row`: looks for `Row.120fps.tsx` and `Row.stories.tsx`
  - `#default`: files are named after the component's file

- `preview.meta().story()` of Storybook 10 like story objects
- array exports, exports in `excludeStories`: no stories
- preview's decorators, loaders, `initialGlobals`: not run, with note
- broken story: skipped; none renders → made up props, with note
- made up props throw or render nothing → required props only → every
  optional boolean `true` → optional errors set
- `--json` `given`: excerpt of props used, ≤ 1 kB; absent when scene is component
- `Card` shows no text and nothing painted, file has ≥ 2 more exports
  `Card…`: put together as in the file of the project that uses most of them
  - parts, plain elements, texts, literal props; `value` gets one value,
    `open` and its kind are on
  - other components: their content; below `asChild` a button
    - imports of this file only, not of another with its name
    - `scripts/`, `templates/`, `fixtures/` only if there is no other
  - `props` names that file; note names parts that do not show at first
  - no such file, or it throws: `skip`, names parts + file to write
  - `.vue`: parts are the files of the folder that start with its name, like
    `tabs/TabsList.vue`
- same when a lone made-up `ReactNode` text is all it shows and parts are named
  `…Content`, `…Item`, `…Header`, `…Title`, `…Trigger`, `…Fallback`
  - whatever else it is given; a control or an image on the page: measured,
    unless `aria-hidden`
  - mount ≥ 10 ms: measured

## made up values

- strings and numbers follow prop name: `email`, `year`, `createdAt`, `uuid`,
  `zipCode`, `ipAddress`, `version`, …
  - snake_case reads like camelCase
  - `query`, `search`, `filter`, `keyword` text: empty, so rows stay
  - `amount`, `price`, `total`, `cost`, `balance`, `qty`, `min`, `max` as
    text: a number
  - `month`: `2024-03`; `href`: absolute URL, `link`, `path`, `to`: `#`
  - `from` and `to` in one object, both text: dates
- lists: 20 entries, also in an object; 3 in another list,
  a package type, > 2 types deep; ids, links and URLs unique
- references to another entry (`authorId`, map keys, `order`): existing ids
- self-containing type: 1 level deep
- depth limit 5, below: value that answers any property
- optional fields left out from depth 3
- union: first string or number member, else the one with most lists
  - passed over: `0` outside enums, `""`, `none`, `empty`, `loading`, `pending`,
    `idle`, `error`, `hidden`, `disabled`, `closed`, by value or enum name
  - all of them like that: the first
- `keyof` a known type: its field names
- type parameter that names no fields: value that answers any property
- callbacks: do nothing, return value matching return type
- filters and `can|has|is` callbacks: return `true`
- library's own objects: made by library itself, once, outside measured time
  - `Dayjs`, `Moment`
  - classes of RxJS and Angular's forms, by where the type is declared, not by
    its name; also from a package that pnpm hides; not found: plain object
  - `@tanstack/react-table` 8 and 9: table, column, row, cell, header; one column
    per field of row type, else `id`, `name`, `status`; version 9 with project's
    exported `features`
- component types: small svg icon; `ReactNode`: text
- global `JSX.Element`, `React.ReactElement`: an element, whatever `jsx` says
- `labels` of a package type is filled, as charts draw nothing without it
- Sanity `_ref`: an image reference
- `open`, `visible`, `show`, `expanded`, `openPopover`, `is…Open`: `true`
- optional booleans and literal unions: not set, see variants
- never set if optional: `ref`, `key`, `as`, `className`, `class` that takes text, `style`, `error`,
  `*Error`, `*ErrorMessage`, `aria-*`, `data-*`
- optional props declared by package: left out, except `children`
- optional prop with default in code: default stays
  - except `[]`, `{}`, `""`, `null`, `open` and its kind
  - list: stays with entries, also as a constant, import, JSON,
    `Array.from({…})` or call with a number
  - also from `const { x = 1 } = props` in the body

## without types

- names come from destructuring, `props.x` and `const { x } = props`
  - JSDoc in JavaScript: its types; what it leaves out by these rules
- code of `memo()` and `forwardRef()` components is read through the wrapper
- use decides shape: call, list method, component tag, field access
- `Object.keys|values|entries(x)`: object with 20 entries
- compared literals are given: `x === "a"`, `switch (x) { case "a": }`,
  `xs.includes("a")` for a plural name
  - list items take them in turn; blank ones and `id`, `key`, `length` not
- file with `@shopify/hydrogen`: `<Money data={x} />` and amounts of a cart are
  objects, amount as text, `USD`
- rest: guessed from name, else value that answers any property
  - list items do both: `message 1` as text, and any field that is read
  - field `entries` of such a value: a list, not the method of arrays
  - lists in it: 20 entries, 3 inside another list, none from fourth level on
  - `given`: fields that were read, else its text when it was rendered

## which export

- default, else name of file, else first that is no provider
- `Route` of TanStack Router: component its options name, else `shellComponent`
  - none → skip
- function returning function or plain object literal: no component

## variants

- made up props only: one scene per boolean and per literal of union
  - ≤ 6 literals per prop, ≤ 12 scenes
- props that are union: member with most lists first, others one scene each
  - same for prop whose type is union with discriminant
- optional prop in `if (x) return`, `x ? <A /> : …` or `x ?? <A />`: one scene
  without it
- scene with > 2 times the elements of the first: takes its place
- `other values`, with note: only if nothing throws and nothing shows, with
  made-up data neither, and no parts are named
  - second value of each union, but no failed or empty state; boolean fields
    on; optional props with a default; `"a"` of `x !== "a"`
- slowest scene measured when > 1.25 times first scene + 4 ms

## vue

- `defineProps` with types or runtime options, `defineModel`, `props:` option
  - also of plain options that a `.js` | `.ts` file exports, also by a name
- defaults: `withDefaults`, destructuring, `default:`
- slots without content of their own: text, as prop `v-slots`
  - no template: slots that code calls, `slots.x()`
