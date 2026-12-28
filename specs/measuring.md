# measuring

## page

- Windows: Chrome sandbox on, so a killed run leaves no process
- `CHROME_PATH`, else Playwright Chromium, Chrome, Edge, installed Chromium
  - none: Chromium downloaded once; progress line every 4 s
  - no download: one error with reason and next step, exit 2
    - Linux: command that adds the browser's system libraries, exact version
  - died | opened > 60 pages (`MAX_PAGES`): new one before next page
  - `CHROME_PATH` does not start: note with path, reason, browser used
- fonts not loaded within 2 s (`FONTS_MS`): note that fallback fonts were
  measured
- production build, one page per version
- frames drawn as fast as possible, not at 60 Hz
- animations, except during idle check:
  - CSS animations + transitions paused
  - finite ones finished before next sample
  - `requestAnimationFrame` callbacks: only in the 2 frames after each step
- idle check counts busy time, and page changes: reported if > 30 per second, or
  in 90 % of the frames of a `requestAnimationFrame` loop
  - looks for 250 ms and 3 frames, at most 2.5 s
  - first look 50 ms when no timer, animation, video, sound or iframe is left to
    run and nothing ever used a worker, socket, request, idle callback or
    `postTask`; busy in it: looks again for 250 ms
- no network beyond build and `public/`:
  - other images answered with pixel, videos and sounds with silence, fetch and
    WebSocket never answered, rest 404
  - `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource` without answer: a note
    each says what to stub, up to 3 addresses; also on `skip` and `error`
  - made-up answers: note names up to 3 requests or queries they are for
  - files, workers, iframes not loaded, beacons: named in note
  - JSON `requests`: all of them with method and address
  - no query; part of path with ≥ 20 characters and digits, ≥ 10 that go back
    and forth between digits and letters, or ≥ 9 digits: `…`
- language `en-US`, whatever the machine uses
- offline by browser flag as well: no name resolves, no preconnect
- WebRTC: no ICE servers, no remote candidates
- media play without a click; camera and microphone: fake, never the real ones
- workers of the build run
- WebGL or WebGPU: note that graphics card time is not counted
- page > 1.5 GB (`PAGE_BYTES`), ArrayBuffers included, or crashed twice:
  `error`, page closed
  - < 1.5 times over it: garbage collected, looked at once more
  - page busy > 0.4 s: size as system reports it
- shows nothing, or only spinner, skeleton or "Loading": ≤ 1.5 s (`LAZY_PARTS_MS`)
  more for lazy parts, unless something threw or a request is open
  - 0.5 s after the last file, if no timer, animation or connection is due by then
- Vue, `<Suspense>` pending: mount counts once it is done,
  ≤ 0.3 s (`HELD_MS`)
  - spinner without height, single pulsing block ≤ 60 px wide: not one
- then one note, first that fits; with open request: remedy in note of its own
  - part of a `<Suspense>` still missing; async component: name, runs on server
    - nothing around the fallback: `skip`
  - only a request to sign in or an access-denied text, whatever the path says
    - one sentence, at most with title, icon, help and links that lead on
    - no field and no other button: not "Sign in with Google"
  - unless path says so, such as `Skeleton.tsx`: only a loading state, login
    form, or message that data is missing or failed to load
    - loading or login form in a file with state or auth hook and several
      branches, and no password field: always
  - file without condition, state and hook that imports nothing but styles and
    packages, none linked from the same repository: only a gate, denied,
    "Loading…" line or empty placeholders; remedy: measure what comes after it
    - "Loading docks", or a login text beside link or button: no note
  - "fetching orders…": only as all there is
  - unless path or file says so: `Loading…` line, spinner or skeleton beside the
    rest
  - no list has a row, and one is filled by a store, a hook or a request
    - not by own state without a request; not errors, toasts, selections, fields
  - frame around app root: nothing of the component
- navigation, new tabs and iframes blocked; no `document.startViewTransition`
- `location.reload()`, `window.close()`, other page without an action: exception
  with line and state to set up; by an action: that one not timed, with address
- exception with "undefined" after a stubbed server action: note with line
- exception from package alone, after component was removed: ignored
- `120fps.setup.tsx`: exported `setup()` runs before first render
  - Vue: exported `install(app)` gets app

## report

- `fail`: metric clearly over budget, `error`, `hang`, `leak`,
  `style-injection`, or `idle-work` with a line of the project and a cost
  - with `--vs`: metric slower, or new finding that no metric stands for
- JSON `environment.browserVersion`: of the browser that measured
- over budget by ≤ 10 % of it: `pass`
- 80 to 125 % of budget: note that another run may decide otherwise
  - not for metrics compared with an old version

## cost

- main-thread CPU ms of script, style, layout and paint until page idle
  - no waiting for compositor, GPU or other programs
  - with timers ≤ 500 ms (`STEPPED_TIMERS_MS`) that step sets, such as
    debounce:
    run right after step, `Date.now()` + `performance.now()` jump ahead
  - without: longer timers, timers set by timers, idle callbacks
- multiplied by device factor: fixed workload against mid-range phone
  - workload: list of 270 rows built, laid out, removed; a busy machine slows it
    down as much as components, JSON or sums much less
  - runs before and after every sample
  - a run counts as 1.5 times (`STOOD_STILL`) the median at most: a virtual machine
    may be stopped for a moment
  - one factor for all rounds of a step, both versions: mean of the runs since 4
    samples before it, so versions differ by the component alone
  - follows load, not clock speed: same machine, idle ~3.6, all processors
    busy ~1.9
  - JSON `deviceFactor`: mean of last 8 runs
  - in a process started together with that of the page: Windows runs one almost
    twice as fast in its first 3 s
- empty step subtracted
- `<style>` that a mount adds once more, digits aside: removed with the component
  - not one with attributes or without text, a library still uses it

## metrics

- mount: into empty page, median of 12 (`ROUNDS.mount`) rounds after
  2 (`WARMUP_ROUNDS`) warm-ups
- update: parent renders again with equal props, 12 (`ROUNDS.update`) rounds
  - Next.js file in `app` without `"use client"`, hook or handler: left out, note
- interaction: click, key press, drag, scroll or hover, 5 (`ROUNDS.interaction`)
  rounds, fresh mount
  each time; first one runs cold and only counts with `--vs`
- spread: width of middle half of rounds
  - > 4 ms and > 40 % of number, ≥ 4 rounds that count: note
- other programs took > 70 % (`BUSY_SHARE`) of the processors meanwhile: no note about
  spread;
  instead one that says so, if a number is > 80 % of its budget, or with `--vs`
  if one spreads that far
- failing, but < 2 times the budget: measured again, lowest number counts
  - < 1.5 times: up to 3 times
- no more rounds after 3, not with `--vs`:
  - below 5 ms and 1/8 of budget
  - over 2 times the budget, or interaction < 1/4 of it; spread < 10 % or 1 ms
- one round > 2 s (`FAR_TOO_SLOW`): no other one, not with `--vs`
- > 50,000 (`MAX_NODES`) nodes: `large-dom` fails at once, nothing else measured
- mount and update stop early after 4 s each, with ≥ 3 rounds (`--vs`: ≥ 5)

## interactions

- choice depends on page only: same page → same controls, every run
- open shadow roots: what is inside counts, gets named, watched, clicked like
  rest of page; closed root: unseen
- web component and button in it: both clicked, in doubt twice the same; only
  the button when it leaves no place to click beside it, but a rim of 10 % or 4 px
- select in a web component: opened by its field, once; not again by its label,
  nor by component or box around it that says nothing but name, hint and what
  the field opened
  - disabled field: the box is clicked
- order: clicks that open a popup, submit, typing, other clicks,
  `<select>`, arrow keys, drag, Enter and Escape, scrolling, late ones, hovers
  - late: every button after the 5th, not submit, not the last one
  - late: same action, code, element, input type and tags around as an earlier
    one, such as days of calendar, text fields of form
  - `<select>`: next option, `input` + `change` event; no key, same on every system
  - arrow keys: `listbox`, `menu`, `tablist`, `combobox`, `tab`, `menuitem` with
    key handler
  - dialog: Escape; `listbox`, `menu`, `tablist`: Escape too
- first 8 (`TRIED.first`) measured, then ≤ 6 (`TRIED.revealed`) new ones per
  action that reveals them, ≤ 12 (`TRIED.all`) in all
  - what action opened before what only got other text; one per action in turn
- after 60 s (`TRIED.latestMs`): rest not tried
- page has other number of nodes after remount than at start, such as toast of
  earlier control: new page first, on both sides; not when new page differs too
- same control in every row of list counts once, before any limit; so do > 8
  siblings; other code behind it: another control
  - rows: > 8 siblings, or ≥ 3 with same class and number of children
  - fields: only with same name; checkbox ≠ radio button
  - row where it changes nothing, like the chosen one: next row instead
- one control may get several actions: click, scroll and hover
- hover: elements with a `mouseenter`, `mouseover` or `mousemove` handler, or its
  pointer event, of project; what it reveals is not tried
  - second round < 10 ms and < 1/4 of budget, no `--vs`: only that one counts
  - at a point where nothing covers it, like a click
- clicks: only where control or something around it listens; at point where
  nothing covers it
- hidden checkbox or radio: its visible label; transparent combobox: box around it
  that listens
- click < 10 ms on free space of a wide element, no change: on its first child
  - never on a button or link in it: `covers it`
- label without field, with a handler: clicked
- read-only field: click, no typing; color field: listed, picker is not in page
- text fields: first letter, or third if that shows more nodes, or as many and
  costs more, and field keeps focus until then, in old version too; then, with key handler or form's submit handler: Enter, Escape
  - key handler around it that names Enter: Enter, ranked like typing
- date and time fields: hold valid value, then ArrowUp
- submit and Enter: fields of form filled first until browser accepts them:
  required boxes and lists, `min`, `max`, simple `pattern`
  - no value fits: left out, names field
  - empty ones too, by type, name and label: mail address, password, phone
- key on a list or dialog that cannot have focus: field or button in it has it
- drag: draggable or SortableJS element, by pointer to first of its list; first
  one to last; dropped after a frame
- scrolling: vertical containers; page and horizontal ones with scroll listener
- before clicking into what opened: its transitions finished
- all but scrolling: without effect, within budget and 100 ms, not slower than
  old version: not timed; one round is enough, not with `--vs`
  - effect: text or elements drawn, even if back at once; attributes, values,
    storage, cookies, requests
  - code of the project on control or around it counts as one if it takes ≥ 10 ms
    of script (≥ 1/4 of a smaller budget), or page has a canvas or moves by itself
    - not: empty body, field that took no letter, such as a full one
  - does not: what changes without it, ripple, page scroll, focus after a click
- every control left out: in `untried` with name and reason
  - no listener, disabled, repeated row, covered, beyond limits, no effect,
    button without content that has no size,
    drop target, hover of a library, upload, keyboard shortcuts of project,
    its double-clicks, context menus, wheel and touch events
- name: accessible name ≤ 40 chars, else name of its icon in an icon set, else
  tag or role and `file:line` of handler
  - without a word, such as `-` or `10`, or a handler of the project: first words
    around it
  - dialog and list: never named by their content
  - 20 characters or more without a letter (calendar cells, pager): no name
  - several of one name: `(2nd)`, `(3rd)`, …
- found again by place and text, words with digits aside, and enabled; else
  tried on new page; still not there: left out
- new after an action: other text or handler, so `Next` → `Finish` counts
  - in rows of list, hovered or without text: other place or handler
- `untried`: 200 at most

## when a component does not mount

In this order, until one works:

1. with providers around app root, see build; then without
   - without them, since they throw or nothing shows with them: note
2. empty or minified error: development build, then production again
3. provider named by error message (router, query, …)
   - router: made up loader data, again after each navigation
4. React, Solid: provider or parent component named by error message
   - one that is there already, needed by one added after it: goes around it
5. made up props instead of stories
6. made-up data, see build

- else `error` with message, `file:line` and next step
  - renders nothing, throws nothing, no sidecar: `skip`
    - names global of real app, open request or hooks that gave nothing
    - same for elements without text, media, color, border or icon
  - file exports ≥ 2 parts, no scene: `skip` names the parts and the sidecar to
    write
  - same with providers around app root, throws without them: `skip`
- hang: no answer within 15 s (`HANG_MS`), whether it ends later or not
  - counted: processor time of the page; clock only if it waits while ≥ 10 % of
    the processors are free
  - in any case after 60 s
  - code of the component's files that never ends while loading: `error` of kind
    `hang`
  - located with debugger; between two rounds of an effect that sets state each
    time: component with profiler, ≤ 6 looks of 300 ms, advice names effect
    and timer
  - in one scene of several: scene left out, with note
  - names made-up props as possible cause
- 120 s (`MAX_QUIET_SECONDS`) without progress: run ends, component
  `error` of kind `hang` with name
  of step, those after it `skip`
  - progress: new step, file built, answer of a page
  - not counted: computer asleep or busy with one calculation; start and
    download of the browser, which have limits of their own
- Vue component nobody registered (tag browser does not know): note names it;
  nothing else rendered: `error`
