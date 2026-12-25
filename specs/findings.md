# findings

## rules

- metric cause: ≥ 10 % of metric, and
  - metric passes: ≥ 25 % of its budget, at most 10 ms
  - metric fails: ≥ 1 ms
- causes searched for: every failing metric, mount, update, 2 slowest
  interactions
  - `--vs`: failing metrics only
- same cause in several metrics: one finding
- no place known: none shown, never line 1 instead
- place: in project, never inside package
- slow function: line with > 40 % of its time; else line of pattern to
  change, else call into package, else its first line
  - pattern counts only near that line, if there is one
- library call: charged to project function making it, place: the call
- callback without name: charged to named function, effect or `useMemo`
  around it
- failing metric, causes explain less than half: note with split into script,
  layout, painting and what to try for the largest

## ids

| id | means |
|---|---|
| `hot-function` | function takes the time, or a package behind one import |
| `layout-thrash` | > 10 layouts, > 15 % of the time, in a function that reads sizes |
| `style-injection` | slow function that adds style rules |
| `wasted-renders` | same output rendered again: new prop, context value or parent |
| `remount` | component defined while rendering, or key changes for same data |
| `cascade` | effect of the project sets state, so it renders again |
| `large-dom` | > 1,500 nodes |
| `superlinear` | exponent of time or of script alone ≥ 1.35 over last step of 50, 200, 800 items, ≥ 20 ms |
| `leak` | interval or `window`/`document` listener left by each of 4 mounts |
| `idle-work` | > 100 ms per second busy, or page changed > 30 times per second, without input |
| `heavy-import` | package or file ≥ 300 kB (unminified) that runs ≥ 2 ms on load |
| `error` | step throws; note instead: asks for provider or parent, rejects a value as invalid, no project code in stack |
| `hang` | update or interaction never ends |

- `wasted-renders`, `remount`, `cascade`: React only
  - prop: place is where it is written, past wrappers of packages
  - context: place is the `value` of the provider
  - component of a package without `memo()`: not reported
  - failing update, nothing else explains it: `memo()` around the component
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
- `idle-work`: place is what the browser calls, not the function inside
- search for causes fails: numbers stay, note
- `superlinear`: needs list or count prop; not for self-rendering scenes
  - counts stop once one takes > 500 ms
  - script alone: only with project function that takes ≥ half of what is
    beyond linear growth
- fix text follows code: `styled()` in render, `Intl`, deep clone, nested search,
  sort, styles
  - Vue: `computed`, `onUnmounted`; slow expression of a template: its line
  - `useMemo` only where there is none; time in a package: no pattern counts
