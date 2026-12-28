import path from "node:path";
import { describe, expect, it } from "vitest";
import { describeTopics, react, VUE, working } from "./apps.js";
import { commitAll, FIXTURES, installed, lineOf, measure, onEveryMachine, reasons, tempDir, write } from "./files.js";
import type { Report } from "../src/types.js";

const REACT = path.join(FIXTURES, "react");
const NO_CHANGE = "nothing in the document changed, so there is nothing to time";
const again = (count: number) => `the same in another row (${count} alike)`;
const BEYOND = "only the first 8 are tried";
const clicks = (...names: string[]) => names.map((name) => `click "${name}"`);

/** By file: what was timed after mount and update, and what was not tried with the reason. */
type Steps = Record<string, [timed: string[], untried?: string[]]>;
const stepsOf = (reports: Report[]): Steps =>
  Object.fromEntries(
    reports.map(({ file, metrics, untried }) => [
      file,
      [
        metrics.slice(2).map(({ name }) => steady(name)),
        untried.map(({ control, reason }) => steady(`${control}: ${reason}`)),
      ],
    ]),
  );
const steady = (text: string) => text.replaceAll(/0\.\d+|xx+/g, "…");

/** What a component is, what is timed on it, and what is not tried; without that list, it does not matter here. */
type Page = [source: string, timed: string[], untried?: string[], check?: (report: Report) => void];
const describeSteps = (title: string, topics: Record<string, Record<string, Page>>, budgets?: string) =>
  describeTopics(
    title,
    topics,
    (pages) => {
      const sources = Object.fromEntries(Object.entries(pages).map(([file, [source]]) => [file, source]));
      return measure(tempDir({ ...react(), ...sources }), ".", ...(budgets ? ["--budget", budgets] : []));
    },
    ({ reports, output }, pages) => {
      for (const [file, [, timed, untried, check]] of Object.entries(pages)) {
        const report = reports.find((one) => one.file === file)!;
        const [seen, left] = stepsOf([report])[file]!;
        expect(seen, output).toEqual(timed);
        if (untried) expect(left, output).toEqual(untried);
        check?.(report);
      }
    },
  );
const onlySlow =
  (name: string) =>
  ({ metrics }: Report) =>
    expect(metrics.filter(({ total }) => total > 30).map((metric) => metric.name)).toEqual([name]);
const leavesOut = (text: string) => (report: Report) => expect(stepsOf([report])[report.file]![1]).toContain(text);
const CHANGES = "its text, its place or whether it is disabled changes with each page load";
const ICON = "<button> (Texts.tsx:11)";
const ELSE = "only left clicks, keys, hovers, drags and scrolling are tried";
const TOOLS = ["Bold", "Italic", "Code", "Link", "Quote", "Table", "Undo", "Redo", "Print", "Publish"];
const TOOL_BUTTONS = TOOLS.map((name) => `<button onClick={() => log("${name}")}>${name}</button>`).join("");

describe.concurrent("interactions", { timeout: 600_000 }, () => {
  it("use fields, keys and buttons like a person, up to 8 and the main one first, and say what they leave out", async () => {
    const { reports, output } = await measure(
      REACT,
      "Controls.tsx",
      "Form.tsx",
      "Picker.tsx",
      "Menu.tsx",
      "Selects.tsx",
    );
    const list = `<listbox> (Picker.tsx:${lineOf(path.join(REACT, "Picker.tsx"), 'role="listbox"')})`;
    expect(stepsOf(reports), output).toEqual({
      "Controls.tsx": [
        [
          'type "Filter"',
          ...clicks("Open", "Row"),
          'press ArrowUp in "Day"',
          'press Enter in "Filter"',
          'press Escape in "Filter"',
        ],
        [
          'click "Dead": nothing listens to it',
          `click "Row": ${again(8)}`,
          "keyboard shortcuts: which keys they use is not known",
          'click "Covered": div covers it',
          `drag "Card": ${NO_CHANGE}`,
        ],
      ],
      "Form.tsx": [
        [
          'click "Create account"',
          'type "Mail"',
          'click "Close"',
          'drag "Card"',
          'press Enter in "Mail"',
          'type "Name"',
          'type "City"',
        ],
        [
          'click "Delete": disabled',
          'click "Help": nothing listens to it',
          `click "Noop": ${NO_CHANGE}`,
          `press Enter in "Name": ${BEYOND}`,
          `press Enter in "City": ${BEYOND}`,
        ],
      ],
      "Picker.tsx": [
        [
          'type "Country"',
          'click "History"',
          'press ArrowDown in "Country"',
          `press ArrowDown in ${list}`,
          'press Enter in "Country"',
          'press Escape in "Country"',
          `press Escape in ${list}`,
          "scroll <div>",
        ],
        [],
      ],
      "Menu.tsx": [
        [
          ...clicks("File", "Edit", "View", "Insert", "Format", "Tools", "Window", "Help"),
          'click "File" → click "Delete"',
        ],
        [`click "Close": ${BEYOND}`],
      ],
      "Selects.tsx": [clicks("Assignee", "Reviewer"), ['pick "Color": its colors open outside of the page']],
    });
    const { metrics, given } = reports.find(({ file }) => file === "Controls.tsx")!;
    expect(given).toEqual({ title: "Title" });
    const budgets = new Set(metrics.map(({ kind, budget }) => `${kind} ${budget}`));
    expect([...budgets]).toEqual(["mount 50", "update 8", "interaction 100"]);
  });

  describeSteps("find each control again on the next page, or say that they cannot", {
    "hits that a field finds": {
      "Search.tsx": [
        `import { useState } from "react";
const Field = ({ name, from, hits }: { name: string; from: number; hits: string[] }) => {
  const [text, setText] = useState("");
  const [picked, pick] = useState("");
  const found = text.length < from ? [] : hits.filter((hit) => hit.toLowerCase().includes(text));
  return (
    <div>
      <input aria-label={name} onChange={(event) => setText(event.target.value.toLowerCase())} />
      <p>{picked}</p>
      <section>{found.map((hit) => <button key={hit} onClick={() => pick(hit)}>{hit}</button>)}</section>
    </div>
  );
};
export default () => (
  <>
    <Field name="City" from={1} hits={["Paris", "Oslo", "Accra"]} />
    <Field name="Name" from={3} hits={["Hannah", "Bob"]} />
  </>
);
`,
        [
          'type "City"',
          'type "Name"',
          'type "City" → click "Paris"',
          'type "Name" → click "Hannah"',
          'type "City" → click "Accra"',
        ],
      ],
    },
    "a form that is only sent once it is filled in": {
      "Signup.tsx": [
        `import { useState } from "react";
export default function Signup() {
  const [log, setLog] = useState("");
  const send = (event: React.FormEvent) => (event.preventDefault(), setLog("sent"));
  return (
    <>
      <form onSubmit={send}>
        <label><input type="checkbox" required /> Terms</label>
        <label><input type="radio" name="plan" required /> Free</label>
        <label>Country <select required><option value="">Choose</option><option>DE</option></select></label>
        <input aria-label="Seats" type="number" min={18} max={19} />
        <input aria-label="Code" pattern="[0-9]{5}" required />
        <button>Buy</button>
      </form>
      <form onSubmit={send}>
        <input aria-label="Coupon" pattern="AB-[0-9]{2}" required />
        <button>Redeem</button>
      </form>
      {log && <p>Thanks</p>}
    </>
  );
}
`,
        [
          'click "Buy"',
          'type "Seats"',
          'type "Code"',
          'click "Terms"',
          'click "Free"',
          'choose in "Country"',
          'press Enter in "Seats"',
        ],
        undefined,
        leavesOut('click "Redeem": no made-up value fits "Coupon", so the form is not sent'),
      ],
    },
    "a click that changes a shadow root": {
      "Shadow.tsx": [
        `import { useState } from "react";
export default function Shadow() {
  const [clicks, setClicks] = useState(0);
  const draw = (host: HTMLElement | null) => {
    if (host) (host.shadowRoot ?? host.attachShadow({ mode: "open" })).innerHTML = String(clicks);
  };
  return <div><span ref={draw} /><button onClick={() => setClicks(clicks + 1)}>Go</button></div>;
}
`,
        ['click "Go"'],
        [],
      ],
    },
    "a name that is another one after each page load": {
      "Texts.tsx": [
        `import { useState } from "react";
let mounts = 0;
export default function Texts() {
  const [order] = useState(Math.random);
  const [name] = useState(() => "x".repeat(40 + mounts++));
  const [log, setLog] = useState("");
  return (
    <div>
      <button onClick={() => setLog("order")}>Order {order}</button>
      <button onClick={() => setLog("name")}>{name}</button>
      <button id={\`radix-:r\${"abcdefgh"[mounts % 8]}:\`} onClick={() => setLog("icon")}><svg width="9" height="9" /></button>
      {log}
    </div>
  );
}
`,
        ['click "Order …"', `click ${ICON}`],
        [
          `click "……": ${CHANGES}`,
          `click "Order …" → click "……": ${CHANGES}`,
          `click ${ICON} → click "……": ${CHANGES}`,
        ],
      ],
    },
    "a button in the place of the one before": {
      "Wizard.tsx": [
        `import { useState } from "react";
export default function Wizard() {
  const [step, setStep] = useState(1);
  const finish = () => setStep(3);
  return (
    <div>
      <h2>Step {step}</h2>
      {step === 1 ? <button onClick={() => setStep(2)}>Next</button> : <button onClick={finish}>Finish</button>}
    </div>
  );
}
`,
        ['click "Next"', 'click "Next" → click "Finish"'],
        [],
      ],
    },
  });

  describeSteps("try what opens a menu before more of the same, and nothing that an earlier one left on the page", {
    "what opens a menu, before days that are all alike": {
      "Calendar.tsx": [
        `import { useState } from "react";
export default function Calendar() {
  const [month, setMonth] = useState("December");
  const [isOpen, open] = useState(false);
  const [picked, pick] = useState("");
  const week = (from: number) => (
    <div>
      {Array.from({ length: 7 }, (_, day) => <button key={day} onClick={() => pick(\`\${from + day}\`)}>Day {from + day}</button>)}
    </div>
  );
  return (
    <div>
      <button onClick={() => setMonth("November")}>Previous</button>
      <h2><button onClick={() => pick(month)}>{month}</button></h2>
      {week(1)}
      {week(8)}
      <footer><button aria-haspopup="menu" onClick={() => open(true)}>View</button></footer>
      {isOpen && ["Year", "Week"].map((view) => <button key={view} onClick={() => pick(view)}>{view}</button>)}
      <p>{picked}</p>
    </div>
  );
}
`,
        [
          ...clicks("View", "Previous", "December", "Day 1", "Day 2", "Day 3", "Day 4", "Day 5"),
          'click "View" → click "Year"',
          'click "View" → click "Week"',
          'click "Previous" → click "November"',
        ],
      ],
    },
    "a page that an earlier one still changes": {
      "Pay.tsx": [
        `import { useEffect, useState } from "react";
const lock = () => document.querySelector("button")?.setAttribute("aria-disabled", "true");
export default function Pay() {
  const [times, pay] = useState(0);
  useEffect(() => () => void setTimeout(lock, 100), []);
  return <button onClick={() => pay(times + 1)}>Pay {times}</button>;
}
`,
        clicks("Pay 0"),
        [],
      ],
    },
    "a button after others that leave something behind": {
      "Mail.tsx": [
        `import { useEffect, useState } from "react";
let mounts = 0;
const wait = () => ${working(40)};
const leave = () => document.body.append(document.createElement("p"));
function send() {
  leave();
  document.addEventListener("click", wait);
}
export default function Mail() {
  const [saved, save] = useState(0);
  const [isOpen, open] = useState(false);
  useEffect(() => void mounts++, []);
  const reply = () => {
    open(mounts > 4);
    mounts = 9;
  };
  return (
    <div>
      <button onClick={send}>Send</button>
      <button aria-haspopup="dialog" onClick={reply}>Reply</button>
      <button onClick={() => (leave(), save(saved + 1))}>Save {saved}</button>
      {isOpen && <a onClick={() => save(9)}>Discard</a>}
    </div>
  );
}
`,
        [...clicks("Reply", "Send", "Save 0"), 'click "Reply" → click "Discard"'],
        [],
        onlySlow('click "Send"'),
      ],
    },
    "fields and the main button, before more of the same": {
      "Toolbar.tsx": [
        `import { useState } from "react";
export default function Toolbar() {
  const [text, log] = useState("");
  const [title, rename] = useState("");
  return (
    <div>
      ${TOOL_BUTTONS}
      <h2 onDoubleClick={() => log("rename")} onContextMenu={() => log("menu")} onTouchEnd={() => log("swipe")}>Title</h2>
      <textarea role="textbox" aria-label="Notes" style={{ width: 1, padding: 0, border: 0 }} onInput={() => log("note")} />
      <p contentEditable="plaintext-only" aria-label="Lead" onInput={() => rename("lead")} />
      {text} {title}
    </div>
  );
}
`,
        ['type "Notes"', 'type "Lead"', ...clicks("Bold", "Italic", "Code", "Link", "Quote", "Publish")],
        [
          ...clicks("Table", "Undo", "Redo", "Print").map((name) => `${name}: ${BEYOND}`),
          ...["doubleclick", "contextmenu", "touchend"].map((event) => `${event} "Title": ${ELSE}`),
        ],
      ],
    },
    "a form that a wrong entry keeps open": {
      "Login.tsx": [
        `import { useState } from "react";
let isSending = false;
export default function Login() {
  const [mail, setMail] = useState("");
  const [error, setError] = useState("");
  const [, draw] = useState(0);
  const send = (event: React.FormEvent) => {
    event.preventDefault();
    const { password } = Object.fromEntries(new FormData(event.target as HTMLFormElement));
    if (!/@.+\\./.test(mail) || String(password).length < 8) return setError("Invalid");
    isSending = true;
    draw(1);
  };
  return (
    <form onSubmit={send}>
      <input name="email" disabled={isSending} value={mail} onChange={(event) => setMail(event.target.value)} />
      <input name="password" disabled={isSending} />
      <button>{isSending ? "Sending" : "Sign in"}</button>
      {error && <button type="button" onClick={() => setError("")}>Dismiss</button>}
    </form>
  );
}
`,
        ['click "Sign in"', 'type "email"', 'type "password"', 'press Enter in "email"', 'press Enter in "password"'],
        [`click "Sign in" → click "Sending": ${NO_CHANGE}`],
      ],
    },
    "keys where a click does nothing": {
      "Tabs.tsx": [
        `import { useState } from "react";
export default function Tabs() {
  const [chosen, choose] = useState(0);
  return (
    <div role="tablist" aria-label="Views" onKeyDown={({ key }) => key === "ArrowRight" && choose(1)}>
      <button role="tab" tabIndex={-1}>{chosen ? "Day" : "Today"}</button>
    </div>
  );
}
`,
        ['press ArrowRight in "Views"'],
        [
          `press Escape in "Views": ${NO_CHANGE}`,
          'click "Today": nothing listens to it',
          'click "Day": nothing listens to it',
        ],
      ],
    },
  });

  describeSteps(
    "count only what took effect or much time, and only list what leads to another page",
    {
      "a button whose icon is missing here": {
        "Bare.tsx": [
          `import { useState } from "react";
const bare = { padding: 0, border: 0 };
export default function Bare() {
  const [text, setText] = useState("a");
  return (
    <p>
      <button aria-label="Close" style={bare} onClick={() => setText("b")}><i /></button>
      <button aria-label="Hidden" style={{ ...bare, visibility: "hidden" }} onClick={() => setText("c")} />
      {text}
    </p>
  );
}
`,
          [],
          ['click "Close": it has no size here'],
        ],
      },
      "controls without an effect on the page": {
        "Dead.tsx": [
          `import { useState } from "react";
let isFirst = true;
const typed = () => {
  // As slow as a cold handler is on a slow machine.
  if (isFirst) ${working(40)}
  isFirst = false;
};
export default function Dead() {
  const [count, setCount] = useState(0);
  return (
    <div onClick={({ target }) => (target as HTMLElement).dataset.add && setCount(count + 1)}>
      <p>{count}</p>
      <button data-add="1">Add</button>
      <button onClick={() => { if (count > 99) setCount(0); }}>Reset</button>
      <button onClick={() => localStorage.setItem("draft", "kept")}>Keep</button>
      <button onClick={() => void fetch("/send", { method: "POST" })}>Send</button>
      <input aria-label="Frozen" value="fixed" onChange={typed} />
    </div>
  );
}
`,
          clicks("Add", "Keep", "Send"),
          [`type "Frozen": ${NO_CHANGE}`, `click "0 AddResetKeepSend": ${NO_CHANGE}`, `click "Reset": ${NO_CHANGE}`],
        ],
      },
      "a click beside the panel": {
        "Drawer.tsx": [
          `import { useState } from "react";
export default function Drawer() {
  const [isOpen, setOpen] = useState(true);
  if (!isOpen) return <button onClick={() => setOpen(true)}>Open</button>;
  // Only a click beside the panel closes it.
  return (
    <div style={{ height: 300 }} onClick={({ target, currentTarget }) => target === currentTarget && setOpen(false)}>
      <p style={{ width: 90 }}>Panel</p>
    </div>
  );
}
`,
          clicks("Panel", 'Panel" → click "Open'),
          [],
        ],
      },
      "effects that end as they began, next to a spinner": {
        "Effects.tsx": [
          `import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
export default function Effects() {
  const [text, setText] = useState("Buy");
  const spinner = useRef<HTMLElement>(null);
  useEffect(() => {
    let id = 0;
    const turn = (time: number) => {
      spinner.current!.style.rotate = \`\${time}deg\`;
      id = requestAnimationFrame(turn);
    };
    turn(0);
    return () => cancelAnimationFrame(id);
  }, []);
  const blink = () => {
    flushSync(() => setText("Wait"));
    flushSync(() => setText("Buy"));
  };
  const ripple = ({ currentTarget }: React.MouseEvent) => {
    const wave = document.createElement("i");
    wave.style.pointerEvents = "none";
    currentTarget.append(wave);
  };
  return (
    <div>
      <b ref={spinner} />
      <button onClick={blink}>{text}</button>
      <button onClick={ripple}>Ripple</button>
      <input aria-label="Full" maxLength={2} defaultValue="ab" onChange={() => setText("Sell")} />
      <p style={{ height: 2000 }} />
      <a href="#" onClick={() => {}}>Top</a>
    </div>
  );
}
`,
          clicks("Buy", "Ripple"),
          [`type "Full": ${NO_CHANGE}`, `click "Top": ${NO_CHANGE}`],
        ],
      },
      "listeners around the control": {
        "Heard.tsx": [
          `import { useEffect, useRef, useState } from "react";
export default function Heard() {
  const [last, setLast] = useState("");
  const chips = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // One listener for all that it holds, and nothing for a click beside them.
    chips.current!.addEventListener("click", ({ target }) => {
      if ((target as HTMLElement).dataset.chip) setLast("chip");
    });
  }, []);
  return (
    <div>
      <p>{last}</p>
      <ul role="listbox" tabIndex={0} aria-label="Days" onKeyDown={({ key }) => key === "ArrowDown" && setLast("day")}><li>Mon</li></ul>
      <div onKeyDown={({ key }) => key === "Enter" && setLast("message")}><input aria-label="Message" /></div>
      <div ref={chips}><span data-chip="sale">Sale</span></div>
      <label onClick={() => setLast("label")}>Terms</label>
      <div><b>Amount</b><button onClick={() => setLast("less")}>-</button></div>
      <input type="color" aria-label="Paint" onChange={() => setLast("color")} />
    </div>
  );
}
`,
          [
            'type "Message"',
            ...clicks("Sale", "Terms"),
            'click "-" near "Amount"',
            'press ArrowDown in "Days"',
            'press Enter in "Message"',
          ],
          ['pick "Paint": its colors open outside of the page', `press Escape in "Days": ${NO_CHANGE}`],
        ],
      },
      "a key that takes time and changes nothing": {
        "Keys.tsx": [
          `export default function Keys() {
  const track = (name: string) => {
    ${working(20)}
    localStorage.setItem("key", name);
  };
  return <input aria-label="Tracked" onKeyDown={(event) => track(event.key)} />;
}
`,
          ['type "Tracked"', 'press Enter in "Tracked"', 'press Escape in "Tracked"'],
          [],
        ],
      },
      "drawing, sending and leaving the page": {
        "Quiet.tsx": [
          `import { useEffect, useRef } from "react";
export default function Quiet() {
  const paper = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    let id = 0;
    const turn = (time: number) => {
      box.current!.style.transform = \`rotate(\${time}deg)\`;
      id = requestAnimationFrame(turn);
    };
    turn(0);
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <form onSubmit={() => {}}>
      <canvas ref={paper} />
      <p ref={box}>Turning</p>
      <button type="button" onClick={() => paper.current!.getContext("2d")!.fillRect(0, 0, 9, 9)}>Draw</button>
      <button type="button" onClick={() => void fetch("/save", { method: "POST" })}>Save</button>
      <button type="button" onClick={() => void (box.current!.style.color = "red")}>Color</button>
      <button type="button" onClick={() => {}}>Noop</button>
      <button type="button" onClick={() => location.assign("/orders")}>Orders</button>
      <select aria-label="Language" onChange={(event) => (location.href = \`/\${event.target.value}/\`)}>
        <option>en</option>
        <option>de</option>
      </select>
    </form>
  );
}
`,
          clicks("Draw", "Save", "Color"),
          [
            `click "Noop": ${NO_CHANGE}`,
            'click "Orders": it leads to /orders',
            'choose in "Language": it leads to /de/',
          ],
        ],
      },
    },
    "interaction=2000",
  );

  it("reach, name and watch what is in open shadow roots", async () => {
    const root = tempDir({
      ...react(),
      "Panel.tsx": `import { useEffect, useRef, useState } from "react";
class Button120 extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = "<style>b { color: red }</style><button><b>!</b><slot></slot></button>";
  }
}
class List120 extends HTMLElement {
  connectedCallback() {
    const root = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    root.innerHTML = "<label for=q>Find</label><input id=q><ul>" + "<li><i>row</i></li>".repeat(30) + "</ul><p hidden>Loading…</p>";
    root.querySelector("input")!.addEventListener("input", { handleEvent: () => (root.querySelector("ul")!.textContent = "none") });
  }
}
customElements.define("button-120", Button120);
customElements.define("list-120", List120);
export default function Panel() {
  const [count, setCount] = useState(0);
  const button = useRef<HTMLElement>(null);
  useEffect(() => {
    const add = () => setCount((old) => old + 1);
    button.current!.addEventListener("click", add);
    return () => button.current?.removeEventListener("click", add);
  }, []);
  return <><list-120 /><button-120 ref={button}>Save</button-120>{count > 0 && <p>Saved</p>}</>;
}
`,
    });
    const { reports, output } = await measure(root, ".");
    expect(stepsOf(reports), output).toEqual({ "Panel.tsx": [['type "Find"', 'click "!Save"'], []] });
    expect(reports[0], output).toMatchObject({ verdict: "pass", domNodes: 69, notes: [] });
  });

  it("click a web component once, itself or the button that fills it", async () => {
    const element = (
      tag: string,
      inside: string,
      props = "",
      content = "",
      rest = "",
    ) => `import { useState } from "react";
class Element120 extends HTMLElement {
  static formAssociated = true;
  internals = this.attachInternals();
  get form() { return this.internals.form; }
  type = "";
  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = ${JSON.stringify(inside)};
    for (const one of root.querySelectorAll<HTMLElement>("[data-click]"))
      one.addEventListener("click", new Function("event", one.dataset.click!) as EventListener);
  }
}
customElements.define("${tag}", Element120);
export default function Page() {
  const [count, setCount] = useState(0);
  const add = () => setCount(count + 1);
  return <div><${tag} ${props}>${content}</${tag}><p>{count}</p>${rest}</div>;
}
`;
    const box = "width:200px;height:40px;";
    const root = tempDir({
      ...react(),
      "Card.tsx": element(
        "card-120",
        `<div style="width:300px;height:200px"><slot></slot><button>x</button></div>`,
        "onClick={add}",
        "Rome",
      ),
      // Below, the component or row has a click that its control, however big or alike, does not pass on.
      "Panel.tsx": element(
        "panel-120",
        `<style>:host{display:block;width:300px}</style><div style="width:300px;height:200px"><slot></slot><button data-click="event.stopPropagation()" style="width:300px;height:150px">more</button></div>`,
        "onClick={add}",
        "Rome",
      ),
      "Buy.tsx": element(
        "buy-120",
        `<style>:host{display:block;width:300px}</style><div style="width:300px;height:200px"><button data-click="event?.stopPropagation(); event.target.title += 'x'">Buy</button></div>`,
        "onClick={add}",
      ),
      "Link.tsx": element("link-120", `<style>:host{display:block}</style><a href="/item">Item</a>`, "onClick={add}"),
      "Order.tsx": element(
        "order-120",
        `<style>:host{display:block}</style><div role="combobox" tabindex="0" data-click="event.stopPropagation(); event.target.title += 'x'">State</div><p>Rome</p>`,
        "onClick={add}",
      ),
      "Off.tsx": element(
        "off-120",
        `<div style="padding:9px" data-click="event.currentTarget.title += 'x'"><input role="combobox" disabled aria-label="State"></div>`,
      ),
      "Photo.tsx": element(
        "photo-120",
        `<style>:host{display:block;width:300px}</style><div style="width:300px;height:200px"><button aria-label="Like" data-click="event.target.title += 'x'"><svg width="9" height="9"></svg></button></div>`,
        "onClick={add}",
      ),
      "Find.tsx": element(
        "find-120",
        `<div style="width:300px;height:200px"><slot></slot><input role="combobox" aria-label="Find"></div>`,
        `onClick={({ nativeEvent }) => nativeEvent.composedPath()[0].localName !== "input" && add()}`,
        "Rome",
      ),
      "Row.tsx": element(
        "row-120",
        `<div style="width:300px;padding:9px" data-click="event.currentTarget.title += 'x'"><div role="combobox" tabindex="0" aria-label="State" style="height:40px" data-click="event.stopPropagation(); event.target.title += 'x'">open</div><p>Rome</p></div>`,
      ),
      "Slotted.tsx": element(
        "slotted-120",
        `<button style="${box}padding:0;border:0"><slot></slot></button>`,
        "onClick={add}",
        `<b style={{ display: "block", width: 200, height: 40 }}>Save</b>`,
      ),
      "Transparent.tsx": element(
        "transparent-120",
        `<input type="checkbox" style="${box}opacity:0">`,
        `onClick={add} aria-label="Agree"`,
      ),
      "Labelled.tsx": element(
        "labelled-120",
        `<style>:host{display:inline-block}</style><label style="display:block;${box}"><input type="checkbox" style="opacity:0"><slot></slot></label>`,
        "onClick={add}",
        "Wifi",
      ),
      "Hidden.tsx": element(
        "hidden-120",
        `<button tabindex="-1" aria-hidden="true" style="${box}"></button>`,
        `role="switch" onClick={add} aria-label="Dark"`,
      ),
      "Drawn.tsx": element(
        "drawn-120",
        `<canvas></canvas><button style="${box}">Draw</button>`,
        `onClick={({ currentTarget }) => currentTarget.shadowRoot.querySelector("canvas").getContext("2d").fillRect(0, 0, 9, 9)}`,
      ),
      // The handler of the library says nothing about the one that the project gives it.
      ...installed(
        "lib",
        `import { createElement } from "react";
customElements.define("lib-120", class extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = '<button style="${box}"><slot></slot></button>';
  }
});
export const Button = ({ onPress, children }) => createElement("lib-120", { onClick: () => onPress() }, children);
`,
      ),
      "Wrapped.tsx": `import { Button } from "lib";
export default () => <Button onPress={() => { let sum = 0; for (let i = 0; i < 4e6; i++) sum += Math.sqrt((i * sum) % 7); globalThis.sum = sum; }}>Compute</Button>;
`,
      "Send.tsx": element(
        "send-120",
        `<button style="${box}"><slot></slot></button>`,
        `type="submit" onClick={add}`,
        "Send",
      ).replace(/<div>(.*)<\/div>/, "<form onSubmit={(event) => event.preventDefault()}>$1</form>"),
    });
    const { reports, output } = await measure(root, ".");
    const idle = (name: string) => `click "${name}": nothing in the document changed, so there is nothing to time`;
    const only = (name: string) => [[`click "${name}"`], []];
    expect(stepsOf(reports), output).toEqual({
      "Card.tsx": [['click "Romex"', 'click "x"'], []],
      "Buy.tsx": [['click "Buy"', 'click "Buy" (2nd)'], []],
      "Drawn.tsx": [['click "Draw"', 'click "Draw" (2nd)'], []],
      "Find.tsx": [['type "Find"', 'click "Rome"'], [idle("Find")]],
      "Hidden.tsx": only("Dark"),
      "Labelled.tsx": only("Wifi"),
      "Link.tsx": [['click "Item"'], ['click "Item" (2nd): it leads to /item']],
      "Off.tsx": [["click <div>", 'click <div> → click "x"'], ['type "State": disabled']],
      "Order.tsx": [['click "State"', 'click "State Rome"'], []],
      "Panel.tsx": [['click "Romemore"'], [idle("more")]],
      "Photo.tsx": [["click <photo-120> (Photo.tsx:18)", 'click "Like"'], []],
      "Row.tsx": [['click "State"', 'click "open Rome"'], []],
      "Send.tsx": only("Send"),
      "Slotted.tsx": only("Save"),
      "Transparent.tsx": only("Agree"),
      "Wrapped.tsx": only("Compute"),
    });
  });

  it("open the select of a web component once, by its field, and pick from what fades in", async () => {
    const root = tempDir({
      ...react(),
      "Pick.tsx": `import { useState } from "react";
class Select120 extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = \`<style>:host, .box, .field { display: block; width: 200px } .box { padding: 12px 0 }</style>
      <label id="name">Color</label>
      <div class="box"><input class="field" role="combobox" readonly aria-labelledby="name" aria-describedby="hint"></div>
      <p id="hint">The one of the door</p>
      <div role="listbox" hidden><div role="option">Red</div></div>\`;
    const [label, box, list] = ["label", ".box", "[role=listbox]"].map((css) => root.querySelector<HTMLElement>(css)!);
    label!.addEventListener("click", () => root.querySelector("input")!.focus());
    box!.addEventListener("mousedown", () => {
      list!.hidden = false;
      root.querySelector("input")!.ariaExpanded = "true";
      list!.animate([{ opacity: 0 }, { opacity: 1 }], 900);
    });
    list!.addEventListener("mouseup", () => (root.querySelector("input")!.value = "Red"));
  }
}
customElements.define("select-120", Select120);
export default function Pick() {
  const [count, setCount] = useState(0);
  return <div><select-120 onClick={() => setCount(count + 1)} /><p>{count}</p></div>;
}
`,
    });
    const { reports, output } = await measure(root, ".");
    expect(stepsOf(reports), output).toEqual({ "Pick.tsx": [['click "Color"', 'click "Color" → click "Red"'], []] });
  });

  it("read the page as before when a shadow root is closed or comes late", async () => {
    const root = tempDir({
      ...react(),
      "Late.tsx": `import { useState } from "react";
class Root120 extends HTMLElement {
  connectedCallback() {
    if (!this.shadowRoot) this.attachShadow({ mode: this.title as ShadowRootMode }).innerHTML = "<p>hint</p>";
  }
}
customElements.define("root-120", Root120);
export default function Late() {
  const [count, setCount] = useState(0);
  const [isOpen, setOpen] = useState(false);
  return <div>
    <root-120 title="closed" />
    <button onClick={() => setOpen(true)}>Hint</button>
    <button style={{ textTransform: "uppercase" }} onClick={() => setCount(count + 1)}>Save</button>
    <button onClick={() => setCount(count + 2)}>Add<br />two</button>
    <p>{count}</p>
    <details><summary>More</summary>{isOpen && <root-120 title="open" />}<p>Loading…</p></details>
  </div>;
}
`,
    });
    const { reports, output } = await measure(root, ".");
    expect(stepsOf(reports)["Late.tsx"]![0], output).toEqual(['click "Hint"', 'click "SAVE"', 'click "Add two"']);
    expect(onEveryMachine(reports[0]!.notes), output).toEqual([]);
  });

  it("know what a component of Vue and its parent both listen for", async () => {
    const root = tempDir({
      ...VUE,
      "Chat.vue": `<script setup lang="ts">
import { ref } from "vue";
import Wrapper from "./Wrapper.vue";
const sent = ref(0);
const send = (event: KeyboardEvent) => { if (event.key === "Enter") sent.value++; };
</script>
<template><Wrapper @keydown="send"><input placeholder="Message" /><p>{{ sent }}</p></Wrapper></template>
`,
      "Wrapper.vue": `<script setup lang="ts">
const leave = (event: KeyboardEvent) => { if (event.key === "Tab") event.stopPropagation(); };
</script>
<template><div @keydown="leave"><slot /></div></template>
`,
    });
    const { reports, output } = await measure(root, "Chat.vue");
    expect(stepsOf(reports)["Chat.vue"]![0], output).toContain('press Enter in "Message"');
  });

  it("count a control in thousands of rows once and still reach what comes after them", async () => {
    const root = tempDir({
      ...react(),
      "Table.tsx": `import { useState } from "react";
const ROWS = Array.from({ length: 2000 }, (_, index) => index);
export default function Table() {
  const [log, setLog] = useState("");
  return (
    <div>
      {ROWS.map((row) => (
        <p key={row}>
          <button onClick={() => setLog("edit")}>Edit {row}</button>
          <button onClick={() => setLog("delete")}>Delete {row}</button>
        </p>
      ))}
      <button onClick={() => setLog("saved")}>Save</button>
      {log}
    </div>
  );
}
`,
    });
    // Its budgets are not the subject, and looking for causes takes longer than all of the rest.
    const { reports, output } = await measure(root, "Table.tsx", "--budget", "mount=9999,update=9999,interaction=9999");
    const [timed, untried] = stepsOf(reports)["Table.tsx"]!;
    expect(timed, output).toContain('click "Save"');
    expect(untried).toEqual([`click "Edit 1": ${again(1999)}`, `click "Delete 1": ${again(1999)}`]);
  });

  it("take the next row when the first is chosen already, and hover last, in the old version too", async () => {
    const list = `import { useState } from "react";
import { Tip } from "tips";
export default function List() {
  const [chosen, choose] = useState("Ada");
  const [near, point] = useState("");
  const pointAt = (name: string) => {
    const end = performance.now() + 20;
    while (performance.now() < end);
    point(name);
  };
  return (
    <div>
      <ul>
        {["Ada", "Bob", "Cem"].map((name) => (
          <li key={name}>
            <button onClick={() => choose(name)} onMouseEnter={() => pointAt(name)}>{name}</button>
            <button onClick={() => choose(name)}>{name}</button>
            {chosen === name ? "chosen" : "free"}
          </li>
        ))}
      </ul>
      <section>{["D", "E", "F", "G", "H"].map((name) => <button key={name} onClick={() => choose(name)}>{name}</button>)}</section>
      <p>{chosen} {near}</p>
      <Tip />
    </div>
  );
}
`;
    const root = tempDir({
      ...react(),
      "tips.d.ts": `declare module "tips" { export const Tip: () => JSX.Element }`,
      "node_modules/tips/package.json": `{ "name": "tips", "type": "module", "exports": "./index.js" }`,
      "node_modules/tips/index.js": `import { createElement } from "react";
export const Tip = () => createElement("i", { onMouseEnter: () => console.log("near") }, "Tip");
`,
      "List.tsx": list,
    });
    commitAll(root);
    write(root, { "List.tsx": `// Names\n${list}` });
    const { reports } = await measure(root, "List.tsx", "--vs", "HEAD");
    expect(stepsOf(reports)).toEqual({
      "List.tsx": [
        [...clicks("Bob", "D"), 'click "Bob" (2nd)', ...clicks("E", "F", "G", "H"), 'hover "Ada"'],
        ['hover "Tip": no code of yours listens to it', `click "Ada": ${again(2)}`, `hover "Bob": ${again(2)}`],
      ],
    });
    const { metrics } = reports[0]!;
    expect(metrics.filter(({ before }) => before === null)).toEqual([]);
    expect(metrics.at(-1)!.total).toBeGreaterThan(20);
  });

  it("hover once warm, where nothing lies on top", async () => {
    // Steps and not a time: the numbers are those of the reference device, whatever the clock says here.
    const hovered = (steps: string, cover: string) => `import { useState } from "react";
let hovers = 0;
export default function Chart() {
  const [count, setCount] = useState(0);
  const point = () => {
    let sum = 0;
    for (let step = 0; step < (${steps}); step++) sum += Math.sqrt(step);
    setCount(count + (sum < 0 ? 2 : 1));
  };
  return (
    <div style={{ position: "relative", width: 200, height: 200 }}>
      <div onMouseMove={point} style={{ height: 200 }}>Sales</div>
      <header style={{ position: "absolute", ${cover} }}>{count}</header>
    </div>
  );
}
`;
    const root = tempDir({
      ...react(),
      "Center.tsx": hovered("2e7", "inset: 60"),
      "Cold.tsx": hovered("hovers++ ? 0 : 2e7", "inset: 60"),
      "Whole.tsx": hovered("2e7", "inset: 0"),
      "Save.tsx": `import { useState } from "react";
let clicks = 0;
export default function Save() {
  const [sum, setSum] = useState(0);
  const save = () => {
    let sum = 1;
    if (!clicks++) for (let step = 0; step < 2e7; step++) sum += Math.sqrt(step);
    setSum(sum);
  };
  return <div><button onClick={save}>Save</button>{sum}</div>;
}
`,
    });
    const { reports } = await measure(root, ".");
    const [center, cold, save, whole] = reports.toSorted((a, b) => a.file.localeCompare(b.file));
    const hoverOf = ({ metrics }: Report) => metrics.find(({ name }) => name === 'hover "Sales"')!;
    expect(hoverOf(center!).total, reasons(center!)).toBeGreaterThan(15);
    // The one warm round alone, so nothing it could differ from.
    expect(hoverOf(cold!).total, reasons(cold!)).toBeLessThan(15);
    expect(hoverOf(cold!).spread, reasons(cold!)).toBe(0);
    expect(stepsOf([whole!])["Whole.tsx"]![1]).toEqual(['hover "Sales": header covers it']);
    // Nor is a first click that ran cold blamed on random data.
    expect(save!.metrics.at(-1), reasons(save!)).toMatchObject({ name: 'click "Save"', fails: false });
    expect(save!.notes.filter((note) => /random data/.test(note))).toEqual([]);
    expect(onEveryMachine(save!.notes)).toEqual([]);
  });

  it("drag past at least one frame, and press Enter where it sends something, before all the buttons had their turn", async () => {
    const root = tempDir({
      ...react(),
      // Like libraries that look once per frame what lies below the pointer, and stop with the drop.
      "Cards.tsx": `import { useRef, useState } from "react";
export default function Cards() {
  const [over, setOver] = useState("");
  const frame = useRef(0);
  const look = () => { cancelAnimationFrame(frame.current); frame.current = requestAnimationFrame(() => { ${working(40)} setOver("over"); }); };
  return <div onPointerMove={look} onPointerUp={() => cancelAnimationFrame(frame.current)}><p aria-roledescription="draggable" onPointerDown={() => {}}>Plan</p><p>Build</p>{over}</div>;
}
`,
      "Search.tsx": `import { useState } from "react";
export default function Search() {
  const [sent, setSent] = useState(0);
  return <div>{["a", "b", "c", "d", "e"].map((name, index) => <button key={name} onClick={() => setSent(index + name.length)}>{name}</button>)}
    <input aria-label="Command" onKeyDown={(event) => { if (event.key === "Enter") setSent(sent + 1); }} />
    <input aria-label="Name" onChange={() => setSent(9)} /><b onClick={() => setSent(-1)}>Row</b><i onClick={() => setSent(-2)}>Last</i>{sent}</div>;
}
`,
    });
    const { reports, output } = await measure(root, "Cards.tsx", "Search.tsx");
    const [cards, search] = reports;
    expect(cards!.metrics.find(({ name }) => name === 'drag "Plan"')?.total, output).toBeGreaterThan(30);
    expect(stepsOf([search!])["Search.tsx"]![0], output).toContain('press Enter in "Command"');
  });

  it("drag what a library makes draggable only while it is pressed", async () => {
    const sortable = `<script setup>
import { onMounted, ref } from "vue";
const list = ref();
const moved = ref(0);
onMounted(() => {
  list.value.Sortable123 = {};
  list.value.addEventListener("pointerdown", ({ target }) => (target.draggable = true));
});
</script>
<template>
  <div><ul ref="list" @drop="moved++" @dragover.prevent><li>Plan</li><li>Build</li></ul>{{ moved }}</div>
</template>
`;
    const root = tempDir({ ...VUE, "Board.vue": sortable });
    const { reports, output } = await measure(root, "Board.vue");
    expect(
      reports[0]!.metrics.map(({ name }) => name),
      output,
    ).toContain('drag "Plan"');
  });
});
