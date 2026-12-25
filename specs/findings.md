# findings

## rules

- metric cause: ≥ 5 % of metric, and
  - metric passes: ≥ 25 % of its budget, at least 5 ms, at most 10 ms
  - metric fails: ≥ 1 ms
- causes searched for: every failing metric, mount, update, 2 slowest
  interactions
  - `--vs`: failing metrics only
  - share of a function near that limit: up to 4× the samples
- same cause in several metrics: one finding, its metric is the one it costs
  the most
  - function: same file and name, whatever its slowest line
- cost of a slow function: charged to components calling it, never to others
  that render beside it
- no place known: none shown, never line 1 instead
- place: in project, never inside package
- slow function: line of the pattern to change, if it holds > 20 % of the time
  or no line holds > 40 %; else line with > 40 %, else call into package, else
  first line
  - search in a list that belongs to the item of the loop: no pattern
- library call: charged to project function making it, place: the call
- callback without name: charged to named function, effect or `useMemo`
  around it
- failing metric, causes explain less than half
  - every package with ≥ 25 % of the metric, at the largest part, else import
  - no such package: component that is ≥ 40 % of all components and elements,
    at its JSX
  - note with split into script, layout, painting and what to try for the
    largest; node count alone explains nothing

## ids

| id | means |
|---|---|
| `hot-function` | function takes the time, or a package behind one import |
| `layout-thrash` | > 10 layouts, > 15 % of the time, in a function that reads sizes |
| `style-injection` | slow function that adds style rules |
| `wasted-renders` | same output rendered again: new prop, context value or parent |
| `remount` | component defined while rendering, key changes for same data, list ≥ 10 without keys |
| `cascade` | effect of the project sets state, so it renders again |
| `large-dom` | > 1,500 nodes |
| `superlinear` | exponent of time or of script alone ≥ 1.35 over last step of 50, 200, 800 items, ≥ 20 ms |
| `leak` | interval or `window`/`document` listener left by each of 4 mounts |
| `idle-work` | > 100 ms per second busy (at most 1,000), or page changed > 30 times per second, without input |
| `heavy-import` | ≥ 300 kB (unminified): package that runs ≥ 5 ms on load, or file of the project |
| `error` | step throws; note instead: asks for provider or parent, rejects a value as invalid, no project code in stack |
| `hang` | update or interaction never ends |

- `wasted-renders`, `cascade`: React only
  - prop: place is where it is written, past wrappers of packages
  - context: place is the `value` of the provider
  - component of a package without `memo()`: not reported
  - failing update, nothing else explains it: `memo()` around the component, if
    that saves ≥ 25 %
- `remount` by keys: 0 ms, fails only if new with `--vs`
  - place: element in the loop, React; new key each time in a template, Vue
- `large-dom`: place is the item of the longest list, else its component
- `cascade`: place is the effect; cost is what rendered a second time
  - advice by what effect reads (browser, storage, subscription) and by where
    else the state is set
  - effect reads a ref or the page: keep it, `useLayoutEffect` or CSS
  - effect sets a flag to `true`: keep it, `memo()` what renders alike
- `layout-thrash`: advice reads what a write changes after that write
- `heavy-import`: place is the import statement, `* as` before others, never
  a type import; cost is its code running once
  - `await import()` only if every use is in a handler or async function, else
    a lazy component
  - import by name only if `* as` or the default is used as a whole
- `leak` left by a package: update it, or call it once for the app
- `idle-work`: place is where project code asks for the timer or frame that
  comes most often, else what the browser calls
- search for causes fails: numbers stay, note
- `superlinear`: needs list or count prop; not for self-rendering scenes
  - counts stop once one takes > 500 ms
  - script alone: only with project function that takes ≥ half of what is
    beyond linear growth
- fix text follows code: `styled()` in render, `Intl`, deep clone, nested search,
  sort, styles
  - Vue: `computed`, `onUnmounted`; slow expression of a template: its line
    - setup, watcher, effect: own words; tracking of reactive data: `shallowRef`
  - function called for every frame: draw less, only on change
  - `useMemo` only where there is none; time in a package: no pattern counts
