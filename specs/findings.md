# findings

## rules

- metric cause: ≥ 5 % of metric, and
  - metric passes: ≥ 25 % of its budget, at least 5 ms, at most 10 ms,
    in a quiet round (lower quartile) too
  - metric fails, or, without old version, passes with ≥ 80 % of its budget:
    ≥ 1 ms, or ≥ half of it
    - passes: listed only, `style-injection` as in any metric that passes
  - never more than the metric; what one function made (`styled()`, factories)
    shares its time
  - framework's share: without the round where it is highest, if several
- causes searched for: every failing metric, mount, update, 2 slowest
  interactions; of those within 10 % of the slowest left, the one tried first
  - with old version: see comparing
  - share of a function near that limit, or < 30 samples: up to 4× the samples
- same cause in several metrics: one finding, its metric is the one it costs
  the most
  - function: same file and name, whatever its slowest line, one advice
  - several cost almost the same there: metric in which causes cost most
- order: errors and hangs; certain bugs, causes of failing metrics and, next to
  one, of those with ≥ 80 % of their budget; others; `heavy-import`
  - in there by cost, `large-dom` at a quarter of its own: a mistake that costs
    a quarter as much comes first
  - within 10 % or 1 ms of the dearest left: what one line ends first (styles,
    layout in a loop, `remount`, `cascade`, `wasted-renders`), then functions, nodes;
    same kind: by file and line
- cost of a slow function: charged to components calling it, never to others
  - time on a line that calls another slow function by name: that function's
    that render beside it
  - component that renders for nothing: `wasted-renders` only
- cost of a render: its part of the script time React itself took; time that
  belongs to no function and not to React is charged to nobody
- no place known: none shown; > 50,000 nodes: line 1 of the file
- place: in project, never inside package
  - several with the same code: the one kept in a variable of that name
- advice: only what the code proves, else names the condition
- slow function, place: first that applies
  - effect without a dependency list: that effect
  - line of the pattern to change, if it holds > 20 % of the time
    - time on the statement after it counts, unless that one loops or calls
      something that is not about its result
  - line with > 40 %
  - call into package, else first line
- library or browser call: charged to project function making it, place: the
  call
- callback without name: charged to named function, effect or `useMemo`
  around it; one kept in a variable, also inside `memo()`: that name
- never a variable that only React Compiler made, such as `t1`
- function has no pattern in > 20 % of its time: general advice
- failing metric, causes explain less than half
  - first, longest list with > 100 (`LONG_LIST`) items and ≥ half of
    what is rendered, drawn
    or removed in that step, ≥ 25 % of metric: `large-dom`, however few nodes
    - cost: its part of framework, layout and painting, plus its items' code
      in packages; not displayed: no layout or painting
    - its part: smaller one of its share of components and of elements on the
      page, 80 characters of text counting as one element
  - every package with ≥ 25 % of the unexplained time
    - place: its element the page has most of, in the measured file | in
      another one, else its import
      - several files wrap parts of it, also `<X.Root>`: the one with most of
        the page; never a provider
    - element inside a shared wrapper: the wrapper in the measured file
    - interaction: give it less to show, not "only once it is open"
    - element that is all its component shows: never "render once in view",
      give it less, in what is passed to it and put inside
      - `<Row>`, `<Stack>` and the like: a `<div>` with CSS instead
    - prop like `data` or `options`: named as what to pass less in
    - no element, no import: not reported
  - note with split into script, layout, painting and what to try for the
    largest; node count alone explains nothing

## ids

| id                | means                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------ |
| `hot-function`    | function takes the time, or a package behind one import                                                            |
| `layout-thrash`   | > 10 layouts (`THRASHING.layouts`), > 15 % (`THRASHING.share`) of the time, in a function that reads sizes         |
| `style-injection` | function of the project spends > 10 % (`STYLES_SHARE`) of the JavaScript on adding style rules, each time          |
| `wasted-renders`  | same output rendered again: new prop, context value or parent                                                      |
| `remount`         | component defined while rendering, key changes for same data, list ≥ 10 without keys (not in server components)    |
| `cascade`         | effect of the project sets state, so it renders again                                                              |
| `large-dom`       | > 1,500 (`LARGE_DOM`) nodes, or list that takes the time                                                           |
| `superlinear`     | exponent of time or of script alone ≥ 1.35 over last step of 50, 200, 800 items, ≥ 20 ms                           |
| `leak`            | interval or `window`/`document` listener left by each of 4 (`LEAK_CYCLES`) mounts, or a loop of frames or timeouts |
| `idle-work`       | > 100 ms (`IDLE_LIMIT_MS`) per second busy (at most 1,000), or > 30 (`IDLE_CHANGES`) changes a second       |
| `heavy-import`    | ≥ 300 kB (`HEAVY.bytes`) unminified: package that runs ≥ 5 ms (`HEAVY.ms`), or file of the project                 |
| `error`           | step throws; note instead: asks for provider or parent, rejects a value as invalid, no project code in stack       |
| `hang`            | update or interaction takes over 15 s (`HANG_MS`) or never ends                                                    |

- `cascade`: React only
- `wasted-renders`, Vue: one prop gets the same new value in all rows, at least
  half of them show the same as before; place is the prop
- `wasted-renders`, React:
  - prop: place is where it is written, past wrappers of packages
  - context: place is the `value` of the provider
  - something below shows other content, or state asked for it: not wasted
  - handler made in a loop: one above it that gets the item
  - advice that adds `memo()`: replace shown data, never change it in place
  - component of a package without `memo()`: not reported
  - failing update, nothing else explains it: `memo()` around the component, if
    that saves ≥ 25 %: time of React and of what rendered, not of frames
    - others in there: only with ≥ 25 % of the update
    - has `memo()` already, or did not render: not reported
- `remount` of a component defined while rendering: also inside a wasted
  render; cost includes its part of layout and painting
  - by keys, too, unless the items moved: those have to be drawn anyway
  - `styled()` in a component: place is that call
- `remount` by keys: 0 ms for a list without keys
  - new key each time, like `Math.random()`: share of elements built anew × metric
  - place: element in the loop (React), `:key` in the template (Vue)
  - `id ?? Math.random()` in React: not reported by its text
  - keys made only once, like in a `useMemo`: an update builds nothing anew, not
    reported
- `large-dom`: place is the item of the longest list, else its component
  - longest: most items of all lists with ≥ half the nodes of the largest
  - several elements could be the item: the one whose attributes it has, else
    its component
  - `SelectItem` of a library: also written `<Select.Item>`
  - list made inside a package: first component in the markup
  - not visible yet: advice is to render it once it is open
    - closed native `<select>`: counts as visible
  - element of a library that the list is rendered in, same props in the markup:
    advice names what it offers, in doubt nothing
    - types have `virtual`, `virtualized` or `virtualScroll…`, not set yet, items
      are no plain elements of the project
    - list not visible: `lazyMount`, if not set; `keepMounted` or `forceRender`
      that is set: leave it out
  - cost: painting, one layout; for mount also React's time for that list
- `cascade`: place is the effect; cost: its later renders as timed in one
  recorded round, their share of layout and painting
  - advice by what effect reads (browser, storage, subscription) and by where
    else the state is set
  - effect reads a ref or the page: keep it, `useLayoutEffect` or CSS
  - effect sets a flag to `true`: keep it, `memo()` what renders alike
- `style-injection`: rule inserted, `<style>` made or its whole text written;
  place is the one of these lines that takes the most time
  - timed in the page, without the longest call: one sheet per step is none
  - added by a package: not reported
- `layout-thrash`: advice reads what a write changes after that write
- `heavy-import` helps no measured step: listed only with no other finding and
  no failing metric; `--vs`: `new` and `fixed` always
  - component, hook or load-time use, which nothing shows without: only `--vs`
- `heavy-import`: place is the import statement, `* as` before others, never
  a type import; cost is its code running once
  - `await import()` in a handler or async function; for rendering, a lazy
    component in a file of its own, in React inside `<Suspense>`
    - component, hook, or used while the file loads: lazy component only
    - capitalized, a method of it called: `await import()` as well
    - several components with an import each from the package: all named
  - `* as` used as a whole: import by name; looked up by variable: own object
    for every name that can be looked up, also
    through an alias, else lazy component
  - only lower-case calls while the file loads, like `tv()`: cannot load later
  - package without an import in the project: not reported
  - package has a file of that name: import from it
- `leak` left by a package: end it by what it offers, else update it
  - loop: one per mount, starts itself again for 5 s after the last unmount,
    with frames running; ends sooner: an animation
  - a loop that was there before: not counted, keeps running
- `idle-work`: renders with animations and frames paused, then lets them run
  - advice names the function that the line hands to a frame or timer
  - quiet twice in a row within 5 s: not reported
  - only attributes change, ≤ 100 ms per second: `ms` 0, does not fail
  - timers and frames stopped by where they started, up to 4 (`MAX_STOPPED`),
    those that run most often first; place is the one that calms the page
  - else function with > 40 % of the time, else none
- search for causes fails: numbers and what it found until then stay, note
- `superlinear`: needs list or count prop; not for self-rendering scenes
  - counts stop once one takes > 500 ms
  - script alone: only with project function that takes ≥ half of what is
    beyond linear growth
    - Chrome counts less than half of what is no layout as script, as with
      Vue: all but layout
- fix text follows code: `Intl`, deep clone, nested search, sort, styles
  - `Intl.Collator` only for `localeCompare()` with options, else sort once
  - effect of React without a list of dependencies: says so, also for `cascade`
  - Vue: `computed`, `onUnmounted`; slow expression of a template: its line
    - time in reading all a deep `watch()` watches: its line, if the
      whole output has only one, packages included
    - setup, watcher, effect: own words; tracking of reactive data: `shallowRef`
  - function called for every frame: draw less, only on change
  - `useMemo` only where the component has none, else what runs outside of it;
    never around a hook
  - "call once": only for a function that returns something and neither sets
    state, writes to a field, waits, nor calls anything for its effect
    - on a list, Map or object it has made itself: no effect
  - first value of `useState` made on that line: pass a function
  - time in a package: no pattern counts, except `cloneDeep`
  - Map or Set: search for an equal value, in a list all items share
    - list from a parameter: only if it is long
    - list grows in the loop: kept next to it
    - no loop in the function: only if it runs for many items
