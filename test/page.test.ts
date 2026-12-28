import { existsSync, readFileSync, symlinkSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { describePlaces, react, VUE } from "./apps.js";
import {
  at,
  byName,
  commitAll,
  FIXTURES,
  installed,
  lineOf,
  manifest,
  measure,
  reasons,
  reportsOf,
  run,
  shown,
  tempDir,
  write,
  onEveryMachine,
} from "./files.js";

const REACT = path.join(FIXTURES, "react");
const effect = (work: string) => `import { useEffect } from "react";
export default function Example() {
  useEffect(() => void setTimeout(() => { ${work} }), []);
  return <p>Example</p>;
}
`;

const madeUp = (name: string) => `The signed-in user and other data of ${name} are made up.`;
const onlyApp = (name: string) => `Only the real app has ${name}. Here a stand-in that answers nothing replaces it.`;
const UI = `import { createContext, createElement, useContext } from "react";
export const Theme = createContext();
export const Store = createContext();
export const StoreProvider = ({ store, children }) => createElement(Store.Provider, { value: store }, children);
export const ThemeProvider = ({ theme, children }) => createElement(Theme.Provider, { value: theme }, children);
export const CacheProvider = ({ children }) => children;
export const AuthProvider = () => null;
export const CssBaseline = () => (document.body.setAttribute("data-base", "on"), null);
export const GlobalStyle = () => (useContext(Theme).color, null);
export const Router = ({ children }) => {
  if (useContext(Router.Inside)) throw new Error("a router inside a router");
  return createElement(Router.Inside.Provider, { value: true }, children);
};
Router.Inside = createContext(false);
`;
const THEMED = { "package.json": manifest({ react: "*", ui: "*" }), ...installed("ui", UI) };
const sees = (check: string) =>
  `import { useContext, useEffect } from "react";
import { Store, Theme } from "ui";
export default function Card() {
  const [store, theme] = [useContext(Store), useContext(Theme)];
  useEffect(() => {
    if (!(${check})) throw new Error(\`\${store} \${theme}\`);
  }, []);
  return <p>Card</p>;
}
`;
const from = (file: string) => `Wrapped in providers from ${file}.`;

describe.concurrent("a page", { timeout: 600_000 }, () => {
  it("says what is on the page in place of the component its users see", async () => {
    const until = (data: string, shown: string) =>
      `import { useState } from "react";\nexport default () => (useState(false)[0] ? <p>${data}</p> : ${shown});\n`;
    const root = tempDir({
      ...react(),
      "actions.ts": `"use server";\nexport async function save() {\n  return { id: 1 };\n}\n`,
      "Account.tsx": until("Orders", "<p>Please log in to access your account.</p>"),
      // Nothing in it or around it comes later.
      "Bone.tsx": `export default () => <div className="animate-pulse" style={{ height: 20 }} />;\n`,
      "Dogs.tsx": until("Orders", "<p>Fetching sticks for dogs</p>"),
      "Fetch.tsx": until("Orders", "<p>Fetching your orders…</p>"),
      "Offer.tsx": until("Orders", "<p>Log in to comment <b>12 comments</b></p>"),
      "Photo.tsx": until("Orders", `<p>Log in to comment <img alt="" width="9" height="9" /></p>`),
      "Bare.tsx": "export default () => <div><div /></div>;\n",
      "Black.tsx": `export default () => <div style={{ background: "#000", height: 9 }} />;\n`,
      // Nobody waits for more of it, so its request is never seen.
      "Broken.tsx": `export default function Broken(): string {
  setTimeout(() => fetch("/late"), 900);
  throw new Error("no rows");
}
`,
      "Clients.tsx": `import { useClients } from "./clients";
export default function Clients() {
  const page = useClients().slice(0, 5);
  return <section><h2>Clients</h2><ul>{page.map((name) => <li key={name}>{name}</li>)}</ul></section>;
}
`,
      "clients.ts": "const clients: string[] = [];\nexport const useClients = () => clients;\n",
      "Close.tsx": effect("window.close();"),
      // The path says what a component is there for, and "designs" is no sign-in.
      "designs/Team.tsx": until(
        "Orders",
        '<form><h1>Log in</h1><input type="password" aria-label="Password" /></form>',
      ),
      "Feed.tsx": `import { Suspense } from "react";
async function Posts() {
  await new Promise(() => {});
  return <ul />;
}
export default () => <main><h1>Feed</h1><Suspense fallback={<p>One moment</p>}><div><Posts /></div></Suspense></main>;
`,
      // Only the frame of the page around it can be seen.
      "Framed.tsx": `import "./frame.css";
export default () => <ul>{([] as string[]).map((name) => <li key={name}>{name}</li>)}</ul>;
`,
      "frame.css": "#root { border: 1px solid; }",
      "Frame.tsx": `export const Frame = ({ children }: { children?: import("react").ReactNode }) => <div>{children}</div>;
export const FrameTitle = () => <b>Title</b>;
export const FrameBody = () => <p>Body</p>;
`,
      "Choice.tsx": `import type { ReactNode } from "react";
export const Choice = ({ children }: { children?: ReactNode }) => <p>{children}<input aria-hidden="true" /></p>;
export const ChoiceItem = () => <b>One</b>;
`,
      "Meter.tsx": `import { useEffect, useLayoutEffect, useRef } from "react";
export default function Meter() {
  const isOver = useRef(false);
  const check = () => { if (!isOver.current) throw new Error("goes on without its elements"); };
  useLayoutEffect(() => () => void scheduler.postTask(check, { priority: "user-blocking" }), []);
  useEffect(() => () => void (isOver.current = true), []);
  return <p>Meter</p>;
}
`,
      "Go.tsx": effect(`location.assign("/login");`),
      "Late.tsx": `import { lazy } from "react";
const Rows = lazy(async () => {
  await new Promise((done) => setTimeout(done, 600));
  return { default: () => <ul><li>One</li><li>Two</li></ul> };
});
export default () => <Rows />;
`,
      // A name says only what a spinner is there for, not what comes after it.
      "Loading.tsx": `import { useState } from "react";
export default function Loading() {
  const [rows] = useState<string[]>();
  if (!rows) return <p>Loading…</p>;
  return <ul>{rows.map((row) => <li key={row}>{row}</li>)}</ul>;
}
`,
      "Sheet.tsx": `import { useState, type ReactNode } from "react";
export function Sheet({ children, size }: { children?: ReactNode; size?: "small" | "large" }) {
  const [isOpen] = useState(true);
  return <div data-size={size} hidden={!isOpen}>{children}</div>;
}
export const SheetTitle = () => <b>Title</b>;
export const SheetContent = () => <p>Content</p>;
`,
      "Marquee.tsx": `import { useState, type ReactNode } from "react";
export function Marquee({ children }: { children: ReactNode }) {
  // Costs are given in what drawing takes here, next to which a calculation takes one machine far longer than another.
  useState(() => {
    const list = document.createElement("ul");
    for (let i = 0; i < 600; i++) list.append(Object.assign(document.createElement("li"), { textContent: "row " + i }));
    document.body.append(list);
    list.getBoundingClientRect();
    list.remove();
  });
  return <div style={{ background: "tomato" }}>{children}</div>;
}
export const MarqueeItem = () => <b>Item</b>;
export const MarqueeContent = () => <p>Content</p>;
`,
      "Spinner.tsx": `export default () => <div aria-busy="true"><b>…</b></div>;\n`,
      "News.tsx": until("Orders", "<section><h2>What is new in the shop this week</h2><p>Loading more…</p></section>"),
      "Order.tsx": `import { useState } from "react";
import { save } from "./actions";
export default function Order() {
  const [order, setOrder] = useState<{ id: number } | undefined>({ id: 7 });
  return <button onClick={async () => setOrder(await save())}>{order!.id}</button>;
}
`,
      "Panel.tsx": `export const Panel = ({ children }: { children: string }) => <div>{children}</div>;
export const PanelTitle = () => <b>Title</b>;
export const PanelBody = () => <p>Body</p>;
`,
      // Closed at first, but no frame for its parts.
      "Nav.tsx": `import { useState } from "react";
export const NavItem = () => <li>Orders</li>;
export const NavTitle = () => <b>Shop</b>;
export function Nav() {
  const [isOpen, setOpen] = useState(false);
  return <nav><button onClick={() => setOpen(!isOpen)}>Text</button>{isOpen && <ul><NavItem /></ul>}</nav>;
}
`,
      "Reload.tsx": effect("location.reload();"),
      "Sdk.tsx": `import { useEffect } from "react";
export default function Sdk() {
  useEffect(() => document.head.append(Object.assign(document.createElement("script"), { src: "https://pay.test/v3.js" })), []);
  return null;
}
`,
      "Stats.tsx": effect(`fetch("/api/key_1234567890abcdefgh/rows"); navigator.sendBeacon("https://count.test/x");
    new Image().src = "/reset/SG.1234567890abcdefgh.x1y2z3a4b5";
    const request = new XMLHttpRequest(); request.open("PUT", "https://count.test/v1/8f14e45fceea167a?key=1"); request.send();
    new WebSocket("wss://live.test/rooms/v2"); new EventSource("/events");
    const peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:count.test" }] });
    if (peer.getConfiguration().iceServers.length) throw new Error("It would ask a server for the address.");`),
      // Neither a hidden spinner nor one without height waits, as Vuetify has in each field.
      "Rows.tsx": `const flat = { display: "block", height: 0 };
export default () => <><i role="progressbar" hidden /><i role="progressbar" style={flat} /><ul><li>1</li></ul></>;\n`,
      // Starts out empty for its users, too.
      "Tasks.tsx": `import { useState } from "react";
export default function Tasks() {
  const [tasks] = useState<string[]>([]);
  return <section><h2>Tasks</h2><ol>{tasks.map((task) => <li key={task}>{task}</li>)}</ol></section>;
}
`,
      "Admin.tsx": `import { useState } from "react";
export default function Admin() {
  const [isAdmin] = useState(false);
  return isAdmin ? <table /> : <p>You do not have access</p>;
}
`,
      // Named after the gate, but it goes on to show what is behind it.
      "AuthGuard.tsx": `import { useState } from "react";
export default function AuthGuard() {
  const [user] = useState("");
  if (!user) return <p>Please sign in to continue</p>;
  return <b>{user}</b>;
}
`,
      // All there is of it, so it has nothing to stub.
      "Gate.tsx": "export default () => <p>Please sign in to continue</p>;\n",
      // Its name does not make a sentence a form.
      "Login.tsx": `export default () => <div><h2>Please sign in to continue</h2><a href="/login">Sign in</a></div>;\n`,
      "Denied.tsx": `export default () => <div><svg width="24" height="24" /><h1>403</h1><p>You do not have access to this page. Please contact the owner.</p></div>;\n`,
      "Boxes.tsx": `export default () => <div>{[1, 2].map((key) => <i key={key} className="animate-pulse" style={{ display: "block", height: 9 }} />)}</div>;\n`,
      "SignIn.tsx":
        "export default () => <main><h1>Sign in to continue</h1><button>Sign in with Google</button></main>;\n",
      "Talk.tsx":
        "export default () => <section><h2>Talk</h2><p>Log in to comment</p><p>Anna: Nice work</p></section>;\n",
      "Docks.tsx": "export default () => <h1>Loading docks</h1>;\n",
      "Line.tsx": until("Orders", '<div className="animate-pulse" style={{ height: 20 }} />'),
      "Users.tsx": until("Orders", "<p>Could not load the users.</p>"),
      // What public/ holds is served.
      "Price.tsx": effect(`fetch("/price.json");`),
      "public/price.json": "1",
    });
    const { reports, output } = await measure(root, ".");
    const byFile = byName(reports);
    const remarks = byFile.map(({ file, verdict, domNodes, error, notes }) => [
      `${file} ${verdict} ${domNodes}`,
      ...(error ? [`${error.message.split(". ")[0]} ${error.at?.line ?? ""}`.trim()] : []),
      ...onEveryMachine(notes).filter((note) => !note.includes("Server actions are stubbed")),
    ]);
    const stub = "To measure the rest, stub what it waits for or reads in 120fps.setup.tsx.";
    const alone = "Its code shows nothing else, so measure the component that comes after it.";
    expect(remarks, output).toEqual([
      ["Account.tsx pass 1", `Only its request to sign in was measured. ${stub}`],
      ["Admin.tsx pass 1", `Only its text for a user without access was measured. ${stub}`],
      ["AuthGuard.tsx pass 1", `Only its request to sign in was measured. ${stub}`],
      ["Bare.tsx skip 0", "It renders nothing on its own"],
      ["Black.tsx pass 1"],
      ["Bone.tsx pass 1"],
      ["Boxes.tsx pass 3", `Only a loading state was measured. ${alone}`],
      ["Broken.tsx error 0", '"no rows" 3'],
      ["Choice.tsx skip 0", "Choice alone is an empty frame for its parts ChoiceItem."],
      ["Clients.tsx pass 3", `A list in it has no rows here, so none was measured. ${stub}`],
      ["Close.tsx error 0", "It closes the window by itself, so nobody could use it. 3"],
      ["Denied.tsx pass 4", `Only its text for a user without access was measured. ${alone}`],
      ["designs/Team.tsx pass 3", `Only what it shows without a signed-in user was measured. ${stub}`],
      ["Docks.tsx pass 1"],
      ["Dogs.tsx pass 1"],
      ["Feed.tsx pass 3", "Of <Posts>, only the fallback was measured: an async component runs on the server alone."],
      ["Fetch.tsx pass 1", `Only a loading state was measured. ${stub}`],
      ["Frame.tsx skip 0", "Frame alone is an empty frame for its parts FrameTitle, FrameBody."],
      ["Framed.tsx skip 0", "It renders nothing on its own"],
      ["Gate.tsx pass 1", `Only its request to sign in was measured. ${alone}`],
      ["Go.tsx error 0", "It leads to /login by itself, so nobody could use it. 3"],
      ["Late.tsx pass 3"],
      ["Line.tsx pass 1", `Only a loading state was measured. ${stub}`],
      ["Loading.tsx pass 1", `Only a loading state was measured. ${stub}`],
      ["Login.tsx pass 3", `Only its request to sign in was measured. ${alone}`],
      ["Marquee.tsx pass 1"],
      ["Meter.tsx pass 1"],
      ["Nav.tsx pass 2"],
      ["News.tsx pass 3", `It still shows "Loading more…", so what comes after that was not measured. ${stub}`],
      ["Offer.tsx pass 2"],
      [
        "Order.tsx pass 1",
        'Order.tsx:5 throws, maybe since server actions return nothing here, so the number of click "7" is not usable: "Cannot read properties of undefined (reading \'id\')"',
      ],
      ["Panel.tsx pass 1"],
      ["Photo.tsx pass 2"],
      ["Price.tsx pass 1"],
      ["Reload.tsx error 0", "It reloads the page by itself, so nobody could use it. 3"],
      ["Rows.tsx pass 4"],
      [
        "Sdk.tsx skip 0",
        "It renders nothing on its own",
        "Not in the project and no network here, so what these show or do is missing: pay.test.",
      ],
      ["Sheet.tsx skip 0", "Sheet alone is an empty frame for its parts SheetTitle, SheetContent."],
      ["SignIn.tsx pass 3"],
      ["Spinner.tsx pass 2"],
      [
        "Stats.tsx pass 1",
        "No network here. To measure with data, stub EventSource in 120fps.setup.tsx for: /events.",
        "No network here. To measure with data, stub WebSocket in 120fps.setup.tsx for: wss://live.test/rooms/v2.",
        "No network here. To measure with data, stub XMLHttpRequest in 120fps.setup.tsx for: PUT https://count.test/v1/….",
        "No network here. To measure with data, stub fetch in 120fps.setup.tsx for: GET /api/…/rows.",
        "Not in the project and no network here, so what these show or do is missing: count.test, /reset/….",
      ],
      ["Talk.tsx pass 4"],
      ["Tasks.tsx pass 3"],
      ["Users.tsx pass 1", `Only its message for missing data was measured. ${stub}`],
    ]);
    expect(byFile.find(({ file }) => file === "Stats.tsx")?.requests.toSorted(), output).toEqual([
      "GET /api/…/rows",
      "GET /events",
      "GET /reset/…",
      "POST https://count.test/x",
      "PUT https://count.test/v1/…",
      "WebSocket wss://live.test/rooms/v2",
    ]);
    expect(byFile.find(({ file }) => file === "Go.tsx")?.error?.fix, output).toMatch(
      /^Without the state that line checks, like a signed-in user, .* in 120fps\.setup\.tsx/,
    );
  });

  it("takes no component of the project for one of a package, however it is imported", async () => {
    const root = tempDir({
      ...react({ "@acme/ui": "*" }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@parts/*": ["./parts/*"] } } }),
      "parts/Rows.tsx": `import { useState } from "react";
export const Rows = () => (useState(false)[0] ? <ul /> : <p>Loading…</p>);
`,
      "Alias.tsx": `import { Rows } from "@parts/Rows";\nexport default () => <Rows />;\n`,
      "Base.tsx": `import { Rows } from "parts/Rows";\nexport default () => <Rows />;\n`,
      "parts/package.json": `{ "name": "@acme/ui", "version": "1.0.0" }`,
      "Linked.tsx": `import { Rows } from "@acme/ui/Rows.tsx";\nexport default () => <Rows />;\n`,
      "node_modules/@acme/other/package.json": "{}",
    });
    // As npm links the packages of the same repository.
    symlinkSync(path.join(root, "parts"), path.join(root, "node_modules/@acme/ui"), "junction");
    const { reports, output } = await measure(root, "Alias.tsx", "Base.tsx", "Linked.tsx");
    for (const { notes } of reports) expect(notes.join("\n"), output).toContain("Only a loading state was measured.");
  });

  it("keeps the files of the project, whatever its plugins do to them", async () => {
    const kept = { "a.txt": "a", "b.txt": "b", "c.txt": "c" };
    const app = {
      ...kept,
      ".git/HEAD": "",
      ...react(),
      "Card.tsx": "export default () => <p>Card</p>;\n",
      "change.cjs": `const fs = require("node:fs"); fs.writeFileSync("a.txt", "changed"); fs.writeFileSync("other.txt", "");`,
      "thread.mjs": `import fs from "node:fs"; fs.writeFileSync(new URL("b.txt", import.meta.url), "changed");`,
      "vite.config.mjs": `import { execFileSync } from "node:child_process";
import { Worker } from "node:worker_threads";
import fs from "node:fs";
const at = (name) => new URL(name, import.meta.url);
const file = fs.openSync(at("a.txt"), "w");
fs.writeSync(file, "changed");
fs.closeSync(file);
fs.truncateSync(at("b.txt"));
fs.renameSync(at("c.txt"), at("d.txt"));
fs.rmSync(at("other.txt"), { force: true });
const stream = fs.createWriteStream(at("a.txt"));
await new Promise((resolve) => stream.end("changed", resolve));
execFileSync(process.execPath, ["change.cjs"], { cwd: import.meta.dirname });
await new Promise((resolve) => new Worker(at("thread.mjs")).on("exit", resolve));
if (!fs.existsSync(at("other.txt"))) throw new Error("what a program makes for the build is not there");
fs.writeFileSync(at("own.txt"), "");
if (fs.readFileSync(fs.openSync(at("b.txt"), "r"), "utf8") !== "b") throw new Error("cannot read any more");
export default {};
`,
    };
    // Also those of a second project, which the same run comes to later.
    const root = tempDir({ ...at("one", app), ...at("two", app) });
    // Empty where a CI other than that of GitHub sets it.
    const { reports, output } = reportsOf(
      await run(root, ["one/Card.tsx", "two/Card.tsx", "--json"], { GITHUB_STEP_SUMMARY: "" }),
    );
    expect(reports, output).toMatchObject([{ verdict: "pass" }, { verdict: "pass" }]);
    for (const folder of [path.join(root, "one"), path.join(root, "two")]) {
      const names = Object.keys(kept);
      expect(names.map((name) => readFileSync(path.join(folder, name), "utf8"))).toEqual(["a", "b", "c"]);
      expect(["other.txt", "own.txt"].filter((name) => existsSync(path.join(folder, name)))).toEqual([]);
    }
  });

  it("removes what a build creates, but not what somebody else saves next to it", async () => {
    const root = tempDir({
      ...react(),
      "Card.tsx": "export default () => <p>Card</p>;\n",
      "vite.config.mjs": `import { execFileSync } from "node:child_process";
import fs from "node:fs";
const at = (name) => new URL(name, import.meta.url);
for (const folder of ["empty/deep/", "types/", "whole.tmp/"]) fs.mkdirSync(at(folder), { recursive: true });
for (const name of ["types/a.d.ts", "whole.tmp/a.txt"]) fs.writeFileSync(at(name), "");
fs.renameSync(at("whole.tmp"), at("whole"));
fs.writeFileSync(at("whole/b.txt"), "");
fs.writeFileSync(at("types/a.d.ts"), "again");
if (fs.readFileSync(at("types/a.d.ts"), "utf8") !== "again") throw new Error("cannot change its own file");
// Without the options of 120fps, Node.js stands for the user here.
execFileSync(process.execPath, ["-e", 'fs.writeFileSync("types/mine.ts", "mine")'], { cwd: import.meta.dirname, env: { ...process.env, NODE_OPTIONS: "", KEPT_BY_120FPS: "" } });
export default {};
`,
    });
    const { reports, output } = await measure(root, "Card.tsx");
    expect(reports, output).toMatchObject([{ verdict: "pass" }]);
    expect(readdirSync(root).filter((name) => /^(empty|types|whole)/.test(name))).toEqual(["types"]);
    expect(readdirSync(path.join(root, "types"))).toEqual(["mine.ts"]);
  });

  it("names the files that a program which its build starts has changed", async () => {
    const root = tempDir({
      ...react(),
      ".gitignore": "node_modules\nmade.log\n",
      "Card.tsx": "export default () => <p>Card</p>;\n",
      "routes.txt": "a",
      // Without the options of 120fps, Node.js is a program like any other.
      "vite.config.mjs": `import { execFileSync } from "node:child_process";
const write = 'for (const name of ["routes.txt", "types.txt", "made.log"]) fs.writeFileSync(name, "changed")';
execFileSync(process.execPath, ["-e", write], { cwd: import.meta.dirname, env: { ...process.env, NODE_OPTIONS: "", KEPT_BY_120FPS: "" } });
export default {};
`,
    });
    commitAll(root);
    write(root, { "Card.tsx": "export default () => <b>Card</b>;\n", "mine.txt": "" });
    // Nobody can tell when the file behind it changed.
    try {
      symlinkSync("loop", path.join(root, "loop"));
    } catch {
      // Windows does not let everybody make one.
    }
    const { code, stderr, output } = await run(root, ["Card.tsx"]);
    expect(stderr, output).toMatch(
      /^Changed while this ran: made\.log, routes\.txt, types\.txt\. If nobody saved them, .+, maybe node(\.exe)? \(vite\.config\.mjs\)\.$/m,
    );
    expect(code, output).toBe(0);
    // And where Git does not answer, as without a repository.
    const without = await run(root, ["Card.tsx"], { GIT_DIR: "nowhere" });
    expect(without.stderr, without.output).toMatch(
      /^Changed while this ran: made\.log, routes\.txt, types\.txt\. If nobody saved them, a plugin/m,
    );
    const json = await run(root, ["Card.tsx", "--json"]);
    expect(JSON.parse(json.stdout)[0].notes, json.output).toContainEqual(
      expect.stringMatching(/^Changed while this ran: made\.log, routes\.txt, types\.txt\./),
    );
  });

  describePlaces("stands in for what only a server, a login or the framework's build would give", {
    "server actions in every form of export": {
      "actions/Actions.tsx": [
        {
          "package.json": manifest({ react: "*" }),
          // Every form of export; what "./db" is, no browser ever learns.
          "api.ts": `"use server";
import { db } from "./db";
async function a() { db(); }
const b = async () => {};
export { a, b as renamed };
export const c = async () => {};
export { d } from "./more";
export * from "./rest";
export default async function save() {}
`,
          "more.ts": "export const d = async () => {};\n",
          "rest.ts": "export const e = async () => {};\n",
          "Actions.tsx": `import save, { a, renamed, c, d, e } from "./api";
export default function Actions() {
  if ([save, a, renamed, c, d, e].some((one) => typeof one !== "function")) throw new Error("an export is missing");
  return <p>Actions</p>;
}
`,
        },
        "pass",
        expect.stringMatching(/^Server actions are stubbed: /),
      ],
    },
    "fonts of next/font": {
      "next/Fonts.tsx": [
        {
          "package.json": manifest({ next: "*", react: "*" }),
          "fonts/a.woff2": "",
          "Fonts.tsx": `import { useEffect, useRef } from "react";
import { Source_Sans_3 as Sans } from "next/font/google";
import localFont from "next/font/local";
const sans = Sans({ variable: "--font-sans", weight: "700" });
localFont({ src: [{ path: "fonts/a.woff2" }] });
export default function Fonts() {
  const text = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const { fontFamily, fontWeight } = getComputedStyle(text.current!);
    const given = getComputedStyle(text.current!).getPropertyValue("--font-sans");
    const all = [sans.className, sans.variable, fontFamily, fontWeight, given].join("|");
    if (!/^__font1\\|__font1_var\\|__Source_Sans_3, sans-serif\\|700\\|__Source_Sans_3/.test(all)) throw new Error(all);
  }, []);
  return <p ref={text} className={\`\${sans.className} \${sans.variable}\`}>Fonts</p>;
}
`,
        },
        "pass",
        expect.stringMatching(/show in a fallback font: Source Sans 3\./),
      ],
    },
    "a signed-in user that needs a provider": {
      "clerk/Account.tsx": [
        {
          "package.json": manifest({ "@clerk/nextjs": "*", "@inertiajs/react": "*", react: "*" }),
          // Its hooks need its provider, and that waits for the script from the network.
          ...installed(
            "@clerk/nextjs",
            `import { createContext, createElement, useContext } from "react";
const Loaded = createContext(null);
export const ClerkProvider = ({ publishableKey, children }) => createElement(Loaded.Provider, { value: publishableKey && window.Clerk }, children);
const useClerk = () => { const clerk = useContext(Loaded); if (!clerk) throw new Error("useClerk can only be used within the <ClerkProvider /> component"); return clerk; };
export const useUser = () => ({ user: useClerk().user });
export const useOrganization = () => ({ organization: useClerk().organization });
export const useSignIn = () => useClerk().__internal_state.signInSignal();
`,
          ),
          ...installed("@inertiajs/react", 'export const Link = "a";\n'),
          // Clerk loads after Inertia, and is still the first in the report.
          "Name.tsx": `import { useOrganization, useSignIn, useUser } from "@clerk/nextjs";
export default () => {
  const { user } = useUser();
  return <b title={useSignIn().signIn.status}>{user.firstName} {user.createdAt.getFullYear()} {useOrganization().organization.name}</b>;
};
`,
          "Account.tsx": `import { Link, usePage } from "@inertiajs/react";
import Name from "./Name";
export default () => <Link href={usePage().url}><Name />{usePage().props.auth.user.name}</Link>;
`,
        },
        "pass",
        madeUp("@clerk/nextjs"),
        madeUp("@inertiajs/react"),
        "Wrapped in providers from @clerk/nextjs.",
      ],
    },
    "a signed-in user of a hook without a provider": {
      "auth/Hello.tsx": [
        {
          "package.json": manifest({ "next-auth": "*", react: "*" }),
          "node_modules/next-auth/package.json": '{ "type": "module", "exports": { "./react": "./react.js" } }',
          "node_modules/next-auth/react.js":
            "export const useSession = () => undefined;\nexport const SessionProvider = ({ children }) => children;\n",
          "Hello.tsx": `import { useSession } from "next-auth/react";
export default () => useSession().data?.user && <p>Hello</p>;
`,
        },
        "pass",
        "The signed-in user of next-auth is made up.",
      ],
    },
    "what an old build puts on every page": {
      "legacy/Table.jsx": [
        {
          "package.json": manifest({ react: "*", "regenerator-runtime": "*" }),
          "node_modules/regenerator-runtime/package.json": "{}",
          "node_modules/regenerator-runtime/runtime.js": "globalThis.regeneratorRuntime = {};\n",
          "Table.jsx": "const kept = regeneratorRuntime;\nexport default () => <p>{typeof kept}</p>;\n",
        },
        "pass",
      ],
    },
    "queries and images of Gatsby": {
      "gatsby/Hero.tsx": [
        {
          "package.json": manifest({ gatsby: "*", "gatsby-plugin-image": "*", react: "*" }),
          "Hero.tsx": `import { graphql, useStaticQuery } from "gatsby";
import { StaticImage } from "gatsby-plugin-image";
export default () => <p title={useStaticQuery(graphql\`q\`).site.siteMetadata.title.trim()}><StaticImage src="a.png" alt="a" /></p>;
`,
        },
        "pass",
        "The data of Gatsby's static queries is made up.",
      ],
    },
    "the config, the routes and the static files of Docusaurus": {
      "docs/Go.tsx": [
        {
          "package.json": manifest({ "@docusaurus/core": "*", react: "*" }),
          "node_modules/@docusaurus/core/package.json": "{}",
          "docusaurus.config.js":
            'export default { title: "Docs", themeConfig: { navbar: { items: [{ type: "docSidebar" }, { label: "Blog" }] } } };\n',
          "static/logo.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>",
          "node_modules/@docusaurus/core/lib/client/theme-fallback/Root/index.js":
            "export default ({ children }) => children;\n",
          "node_modules/@docusaurus/core/lib/client/routeContext.js": `import { createContext, createElement } from "react";
export const Context = createContext(null);
export const RouteContextProvider = ({ value, children }) => createElement(Context.Provider, { value }, children);
`,
          ...installed("react-helmet-async", "export const HelmetProvider = ({ children }) => children;\n"),
          // What the stand-in for a page's router comes from.
          "node_modules/react-router-dom/package.json": '{ "type": "module", "exports": "./index.js" }',
          "node_modules/react-router-dom/index.js": "export const MemoryRouter = ({ children }) => children;\n",
          "Go.tsx": `import { useContext, useEffect, useState } from "react";
import { Context } from "@docusaurus/core/lib/client/routeContext";
import config from "@generated/docusaurus.config";
export default () => {
  const [width, setWidth] = useState(0);
  const { future, themeConfig } = config;
  const all = [useContext(Context).plugin.name, typeof future.experimental_router, themeConfig.navbar.items.length];
  useEffect(() => {
    if (all.join() !== "native,undefined,1") throw new Error(all.join());
    void fetch("/logo.svg").then(({ ok }) => { if (!ok) document.body.textContent = ""; });
  }, []);
  return <p onClick={() => setWidth(1)}>{void window.docusaurus.prefetch("/next")}Go{width}</p>;
};
`,
        },
        "pass",
        expect.stringMatching(/^Without the navbar's links/),
        onlyApp("docusaurus"),
      ],
    },
    "what a browser extension reads, by its manifest, with the storage empty and what the setup file adds": {
      "extension/Popup.jsx": [
        {
          ...react(),
          "public/manifest.json": `{ "manifest_version": 3 }`,
          "120fps.setup.jsx": `chrome.runtime.id = "own";\nexport default ({ children }) => children;\n`,
          "Popup.jsx": `const found = await chrome.storage.sync.get({ size: 4 });
export default () => { if (found.size !== 4 || chrome.runtime.id !== "own") throw new Error("other"); return <p>{found.size}</p>; };
`,
        },
        "pass",
        onlyApp("chrome and browser"),
        "Wrapped in providers from 120fps.setup.jsx.",
      ],
      // As Chrome and Edge have it on every page.
      "browser/Popup.jsx": [
        {
          ...react(),
          "public/manifest.json": `{ "manifest_version": 3 }`,
          "120fps.setup.jsx": `globalThis.chrome = { app: { id: "of the browser" } };\nexport default ({ children }) => children;\n`,
          "Popup.jsx": `const found = await chrome.storage.sync.get({ size: 4 });
chrome.runtime.sendMessage("hi");
export default () => <p>{found.size + chrome.app.id}</p>;
`,
        },
        "pass",
        onlyApp("chrome and browser"),
        "Wrapped in providers from 120fps.setup.jsx.",
      ],
    },
    "what the preload script of Electron gives": {
      "electron/Ping.vue": [
        {
          "package.json": JSON.stringify({ dependencies: { vue: "*" }, devDependencies: { electron: "*" } }),
          "src/preload/index.ts": `contextBridge.exposeInMainWorld("api", {});\n`,
          "Ping.vue": `<script setup>\nwindow.api.ping();\n</script>\n<template><p>Ping</p></template>\n`,
        },
        "pass",
        onlyApp("api"),
      ],
    },
  });

  it("gives a Nuxt component what `nuxi prepare` wrote, and stands in for the running app", async () => {
    const component = (file: string) => `typeof import("${file}")['default']`;
    const root = tempDir({
      "package.json": manifest({ nuxt: "*" }),
      ...installed("@nuxtjs/i18n", ""),
      // As pnpm does, out of the project's own reach.
      ...installed("@nuxtjs/i18n/node_modules/vue-i18n", "export const useI18n = () => ({});\n"),
      "node_modules/nuxt/dist/app/components/welcome.vue": "<template><b>welcome</b></template>\n",
      "app/.nuxt/ui/button.ts": 'export default "button";\n',
      "app/.nuxt/tsconfig.json": `{ "compilerOptions": { "paths": { "#build/*": ["./*"] } } }`,
      "app/.nuxt/app.config.mjs": 'export default { title: "shop" };\n',
      "app/.nuxt/imports.d.ts": `export { defineAppConfig, useThing, useAppConfig, useNuxtApp, useAsyncData } from '#app/nuxt';
export { cn } from '../utils/cn';
export { useI18n, useLocalePath } from '../../node_modules/@nuxtjs/i18n/dist/runtime/composables/index';
`,
      "app/.nuxt/components.d.ts": `export const Carousel: ${component("../Carousel.vue")}
export const NuxtImg: ${component("../../node_modules/@nuxt/image/dist/NuxtImg.vue")}
export const NuxtLayout: ${component("../../node_modules/nuxt/dist/app/components/nuxt-layout.mjs")}
export const NuxtWelcome: ${component("../../node_modules/nuxt/dist/app/components/welcome.vue")}
export const Rows: ${component("../Rows.vue")}
`,
      "app/utils/cn.ts": "export const cn = (name) => `cn-${name}`;\n",
      "app/composables/useMoney.ts": "export const useMoney = () => 5;\n",
      "app/Carousel.vue": "<template><i>carousel</i></template>\n",
      // Awaits, so it needs the `<Suspense>` that Nuxt has around every page.
      "app/Rows.vue": `<script setup>\nconst { data } = await useAsyncData("rows", async () => ["x", "y"]);\n</script>\n<template><b>{{ data.join("") }}</b></template>\n`,
      "app/pages/index.vue": `<script setup>
import { onMounted } from "vue";
import button from "#build/ui/button";
import unbuilt from "#build/fetch";
import { useRouter } from "#app/composables/router";
const money = useMoney();
const path = useLocalePath()("/en");
useThing(useRouter(), useI18n(), unbuilt);
const { title } = useAppConfig();
onMounted(() => {
  const text = document.body.textContent.replace(/\\s+/g, " ").trim();
  if (text !== "cn-a 5 button /en shopcarouselwelcomexy" || !document.querySelector("img[alt=x]")) throw new Error(text);
});
</script>
<template>
  <NuxtLayout><p>{{ cn("a") }} {{ money }} {{ button }} {{ path }} {{ title }}</p></NuxtLayout>
  <carousel /><NuxtImg alt="x" /><NuxtWelcome /><Rows />
</template>
`,
      "app/pages/Latest.vue": `<script setup>
const language = useNuxtApp().$i18n.locale.value;
const { results } = await $fetch("/api/" + language);
</script>
<template><ul><li v-for="{ title } in results" :key="title">{{ title }}</li></ul></template>
`,
      "app/pages/Extra.vue": "<template><div><ExtraCard /><p>a</p><p>b</p></div></template>\n",
    });
    const { reports, output } = await measure(
      root,
      ...["index", "Latest", "Extra"].map((name) => `app/pages/${name}.vue`),
    );
    expect(reports.map(shown), output).toEqual([
      ["app/pages/index.vue pass"],
      [
        "app/pages/Latest.vue pass",
        "What requests ask for is made up, since no server answers here. For real data, stub $fetch in 120fps.setup.ts for: GET /api/en.",
      ],
      [
        "app/pages/Extra.vue pass",
        "Not registered, so only empty tags: ExtraCard. Nuxt finds components when it prepares. Run: npx nuxi prepare",
      ],
    ]);
  });

  it.each(["nuxt", "vue", "vue with <Suspense>"])("hides nothing of %s behind a child that awaits", async (app) => {
    const isSuspended = app !== "vue";
    const page = (text: string, name: string) =>
      `<script setup>\nimport Child from "./${name}.vue";\n</script>\n<template><h1>${text}</h1><p>All</p><Child /></template>\n`;
    const child = (awaited: string) =>
      `<script setup>\nawait ${awaited};\n</script>\n<template><b>Child</b></template>\n`;
    const root = tempDir({
      "package.json": manifest({ [app === "nuxt" ? app : "vue"]: "*" }),
      ...(app.includes("<") && {
        "src/main.js": `import App from "./App.vue";\n`,
        "src/App.vue": "<template><Suspense><i /></Suspense></template>\n",
      }),
      "Icon.vue": child(`fetch("/icon.json")`),
      "Rows.vue": child("scheduler.postTask(() => {}, { delay: 100 })"),
      "Late.vue": child("new Promise((done) => setTimeout(done, 5000))"),
      "Held.vue": page("Old", "Icon"),
      "Page.vue": page("Old", "Rows"),
      "Slow.vue": page("Old", "Late"),
      "store.ts": "export const useStore = () => ({ clients: [] as string[] });\n",
      "Table.vue": `<script setup lang="ts">
import { computed } from "vue";
import { useStore } from "./store";
const store = useStore();
const page = computed(() => store.clients.slice(0, 5));
</script>
<template><h2>Clients</h2><ul><li v-for="name in page" :key="name">{{ name }}</li></ul></template>
`,
    });
    commitAll(root);
    write(root, {
      "Held.vue": page("New", "Icon"),
      "Page.vue": page("New", "Rows"),
      "Slow.vue": page("New", "Late"),
    });
    const remedy = " To measure the rest, stub what it waits for or reads in 120fps.setup.ts.";
    const without = (name: string) =>
      `Measured without <${name}>: what awaits in its setup shows only inside a <Suspense>, once that is done.`;
    const { reports, output } = await measure(root, "Held.vue", "Page.vue", "Slow.vue", "Table.vue", "--vs", "HEAD");
    expect(
      reports.map((report) => [report.domNodes, ...shown(report)]),
      output,
    ).toEqual([
      [
        2,
        "Held.vue pass",
        without("Icon"),
        "No network here. To measure with data, stub fetch in 120fps.setup.ts for: GET /icon.json.",
      ],
      isSuspended ? [3, "Page.vue pass"] : [2, "Page.vue pass", without("Rows") + remedy],
      [2, "Slow.vue pass", without("Late") + remedy],
      [
        2,
        "Table.vue pass",
        "A list in it has no rows here, so none was measured. To measure the rest, stub what it waits for or reads in 120fps.setup.ts.",
        "Both versions build to the same code, so only one was measured.",
      ],
    ]);
  });

  it("asks for a scene of a part that has a file of its own and nothing in it", async () => {
    const root = tempDir({
      ...VUE,
      "tabs/Tabs.vue": "<template><section><slot /></section></template>\n",
      "tabs/Tabs.120fps.vue": `<script setup>\nimport Tabs from "./Tabs.vue";\n</script>\n<template><Tabs><b>One</b></Tabs></template>\n`,
      "tabs/TabsList.vue": `<template><div style="background: tan"><slot /></div></template>\n`,
      "tabs/TabsTrigger.vue": "<template><button><slot /></button></template>\n",
    });
    const { reports, output } = await measure(root, "tabs");
    expect(
      byName(reports).map(({ verdict, error }) => [verdict, error?.message ?? ""]),
      output,
    ).toEqual([
      ["pass", ""],
      ["skip", "TabsList alone is an empty part that belongs to Tabs, TabsTrigger."],
      ["pass", ""],
    ]);
  });

  describePlaces("wraps a component in what its app has around the root, without what only the running app knows", {
    "a store, without the theme that is a parameter of the app": {
      "theme/src/Card.jsx": [
        {
          ...THEMED,
          // The theme is a parameter of the app, so it stays out, and with it the styles that read it.
          "src/main.jsx": `import { StoreProvider, ThemeProvider, GlobalStyle } from "ui";
export default function App({ brand }) {
  return <StoreProvider store="shop"><ThemeProvider theme={brand}><GlobalStyle /><Page /></ThemeProvider></StoreProvider>;
}
`,
          "src/Card.jsx": sees('store === "shop" && theme === undefined'),
        },
        "pass",
        "Measured without the ThemeProvider of src/main.jsx, so the app's theme is missing.",
        from("src/main.jsx"),
      ],
    },
    "the theme of the branch that asks for less": {
      "branches/src/Card.jsx": [
        {
          ...THEMED,
          "src/main.jsx": `import { ThemeProvider, CacheProvider, CssBaseline } from "ui";
const themes = { ltr: "ltr", rtl: "rtl" };
export default function App({ isRtl }) {
  return isRtl ? <CacheProvider><ThemeProvider theme={themes.rtl}><Page /></ThemeProvider></CacheProvider> : <ThemeProvider theme={themes.ltr}><CssBaseline /><Page /></ThemeProvider>;
}
`,
          "src/Card.jsx": sees('theme === "ltr" && document.body.dataset.base'),
        },
        "pass",
        from("src/main.jsx"),
      ],
    },
    "an app that brings its own router": {
      "own/src/App.jsx": [
        {
          ...THEMED,
          "src/index.jsx": `import { ThemeProvider } from "ui";
import App from "./App";
export default () => <ThemeProvider theme="dark"><App /></ThemeProvider>;
`,
          // Its router comes once, although the app renders it.
          "src/App.jsx": `import { Router } from "ui";\nexport default () => <Router><p>App</p></Router>;\n`,
        },
        "pass",
        from("src/index.jsx"),
      ],
    },
    "a provider that shows nothing": {
      "gate/src/Card.jsx": [
        {
          ...THEMED,
          "src/main.jsx": `import { AuthProvider } from "ui";\nexport default () => <AuthProvider><Page /></AuthProvider>;\n`,
          "src/Card.jsx": "export default () => <p>Card</p>;\n",
        },
        "pass",
        expect.stringMatching(/^Measured without what the app .* 120fps\.setup\.tsx\.$/),
      ],
    },
    "a router that shows a bar until its page is there": {
      "bar/src/Card.vue": [
        {
          // The router of an app shows a bar until its first page is there, and that may be any moment now.
          "package.json": manifest({ vue: "*" }),
          "src/main.js": `import { createApp } from "vue";
import App from "./App.vue";
import { showBar } from "./bar.js";
createApp(App).use({ install: showBar }).mount("#app");
`,
          "src/bar.js": `export function showBar() {
  const bar = document.body.appendChild(document.createElement("div"));
  bar.innerHTML = "<i></i><i></i>";
  const hide = () => document.querySelector("p") && bar.remove();
  new MutationObserver(hide).observe(document.body, { childList: true, subtree: true });
}
`,
          "src/App.vue": "<template><p>App</p></template>\n",
          "src/Card.vue": "<template><p>Card</p></template>\n",
        },
        "pass",
        from("src/main.js"),
      ],
    },
    "a component around the page, and a global of the app": {
      "vue/src/Price.vue": [
        {
          "package.json": manifest({ vue: "*" }),
          "src/main.js": `import { createApp } from "vue";
import App from "./App.vue";
const app = createApp(App);
app.config.globalProperties.$money = (value) => value + " EUR";
app.mount("#app");
`,
          "src/App.vue": `<script setup>
import { computed } from "vue";
import LocaleProvider from "./LocaleProvider.vue";
import Page from "./Page.vue";
const size = computed(() => 1);
</script>
<template><div><LocaleProvider locale="de" :size="size"><Page /></LocaleProvider></div></template>
`,
          "src/LocaleProvider.vue": `<script setup>\nimport { provide } from "vue";\nconst props = defineProps(["locale"]);\nprovide("locale", props.locale);\n</script>\n<template><slot /></template>\n`,
          "src/Page.vue": "<template><p>page</p></template>\n",
          "src/Price.vue": `<script setup>
import { inject } from "vue";
if (inject("locale") !== "de") throw new Error("no locale");
</script>
<template><p>{{ $money(2) }}</p></template>
`,
        },
        "pass",
        from("src/main.js"),
      ],
    },
  });

  it("says why a component shows nothing or throws, and what to do", async () => {
    const root = tempDir({
      "package.json": manifest({ react: "*", router: "*" }),
      ...installed("router", "export const Outlet = () => null;\nexport const Navigate = () => null;\n"),
      "src/pages/Home.tsx": "export default () => <p>Home</p>;\n",
      "Outlet.tsx": `import { Outlet } from "router";\nexport default () => <main><Outlet /></main>;\n`,
      "Redirect.tsx": `import { Navigate } from "router";
const useUser = () => 0;
export default () => {
  const user = useUser();
  if (!user) {
    return <Navigate to="/" />;
  }
  return <p>{user}</p>;
};
`,
      "Always.tsx": `import { Navigate } from "router";\nexport default () => <Navigate to="/dashboard" />;\n`,
      "src/app/dashboard/page.tsx": "export default () => <p>Dashboard</p>;\n",
      "Null.tsx": "export default () => null;\n",
      "Cart.tsx": `const useCart = () => null;\nexport default () => useCart() && <p>Cart</p>;\n`,
      "Loud.tsx": `export default function Loud(): never {
  const url = "data:text/javascript;base64," + "QUFB".repeat(99);
  throw new Error("Cannot load " + url + '\\nPASS "Loud.tsx" ' + "x".repeat(300));
}
`,
      "vue/Boxes.vue": "<template><div><FancyBox /><x-tag>Text</x-tag></div></template>\n",
      "vue/Gone.vue": `<script setup>\nimport { gone } from "../routes";\ngone();\n</script>\n<template><p>Gone</p></template>\n`,
      "Click.tsx": `const router = { push() {} };\nexport default () => null && <p onClick={() => router.push("/pay")} />;\n`,
      "Effect.tsx": `import { useEffect } from "react";
const router = { push: async (to: string) => {} };
export default function Effect() {
  useEffect(() => {
    const leave = async () => { if (!window.opener) router.push("/"); };
    leave();
  }, []);
  return null;
}
`,
      // The throwing line is far from the one that takes the prop.
      "Early.tsx": `const rows: { items: number[] }[] = [];
export default function Early({ logo }: { logo: null }) {${"\n".repeat(6)}  rows[0]!.items.map(String);
  return <img src={logo!.src} />;
}
`,
      "routes.ts": "export default [{ path: '/' }] as any[];\n",
      "Menu.tsx": `import routes from "./routes";
export default function Menu() {
  routes.map((route) => {
    route.items.map(String);
  });
  return <p>Menu</p>;
}
`,
      "Named.tsx": `import { gone } from "./routes";\nexport default () => <p>{(gone as any)()}</p>;\n`,
      "Logo.tsx": "export default ({ logo }: { logo: string }) => <img src={(logo as any).file.url} />;\n",
      "broken/package.json": manifest({ react: "*" }),
      "broken/120fps.setup.tsx": `export const setup = () => { throw new Error("no store"); };\n`,
      "broken/Card.tsx": "export default () => <p>Card</p>;\n",
      "vue/package.json": manifest({ vue: "*" }),
      "vue/Pay.vue": `<template>\n  <p v-if="false" @click="$router.push('/pay')" />\n</template>\n<script setup>\nfunction pay() { window.router.push("/pay"); }\nconst router = { replace() {} };\nrouter.replace("/");\n</script>\n`,
      "next/package.json": manifest({ next: "*", react: "*" }),
      "next/Page.tsx": `import { cookies } from "next/headers";\nexport default () => <p>{(cookies() as any).get("id")}</p>;\n`,
      "vue/Total.vue": "<script setup>\nnull.total;\n</script>\n<template><p>Total</p></template>\n",
    });
    const names = [
      "Outlet.tsx",
      "Redirect.tsx",
      "Null.tsx",
      "Click.tsx",
      "Effect.tsx",
      "Early.tsx",
      "Logo.tsx",
      "Menu.tsx",
      "Named.tsx",
      "Always.tsx",
    ];
    const others = [
      "Cart.tsx",
      "Loud.tsx",
      "broken/Card.tsx",
      "vue/Pay.vue",
      "vue/Total.vue",
      "vue/Boxes.vue",
      "vue/Gone.vue",
      "next/Page.tsx",
    ];
    const { reports, output } = await measure(root, ...names, ...others);
    const said = Object.fromEntries(reports.map(({ file, error }) => [file, `${error?.message} → ${error?.fix}`]));
    for (const [file, message] of [
      ["Outlet.tsx", /^It only shows the page of a route.* 120fps .*src\/pages\/Home\.tsx/],
      ["Redirect.tsx", /^It renders nothing, and line 6 leads to another page if !user\./],
      ["Always.tsx", /line 2 leads to \/dashboard\. Measure that page: .*120fps .*src\/app\/dashboard\/page\.tsx/],
      ["Null.tsx", /^It renders nothing on its own\./],
      ["Click.tsx", /^It renders nothing on its own\./],
      ["Cart.tsx", /^It renders nothing with what useCart gives it here\. .*120fps\.setup\.tsx/],
      ["Effect.tsx", /^It renders nothing, and line 5 leads to another page if !window\.opener\./],
      ["Early.tsx", /→ No prop is used there, so/],
      ["Menu.tsx", /→ No prop is used there\. Check whether routes of "\.\/routes" holds what line 4 expects\.$/],
      ["next/Page.tsx", /^It runs on the server \("cookies\(\.\.\.\)\.get is not a function"\), so/],
      [
        "Named.tsx",
        /^Module '"\.\/routes"' has no exported member 'gone'\..* → Correct the import, or export it there\.$/,
      ],
      ["Logo.tsx", /→ Give it real props .*--init/],
      ["Loud.tsx", /^"Cannot load data:… PASS 'Loud\.tsx' x{100,162}…"/],
      ["vue/Boxes.vue", /FancyBox, x-tag/],
      ["vue/Gone.vue", /has no exported member 'gone'\..* → Correct the import, or export it there\.$/],
      ["broken/Card.tsx", /→ 120fps\.setup\.tsx itself throws/],
      ["vue/Pay.vue", / line 7 leads .* 120fps\.setup\.ts next to/],
      ["vue/Total.vue", /→ .* its own code or a package/],
    ] as const)
      expect(said[file], output).toMatch(message);
  });

  it("skips what cannot run in a browser and what it does not measure, and says why", async () => {
    const root = tempDir({
      ".git/HEAD": "",
      "package.json": manifest({ react: "*" }),
      "Server.tsx": "export default async function Server() {\n  return <p>Server</p>;\n}\n",
      "Cookies.tsx": `const Rows = async () => <p>Rows</p>;\nexport default () => <Rows />;\n`,
      "Slow.tsx": `import { Suspense } from "react";
const Rows = async () => {
  await new Promise(() => {});
  return <p>Rows</p>;
};
export default () => <Suspense fallback={<p>One moment</p>}><Rows /></Suspense>;
`,
      "umi/package.json": manifest({ "@umijs/max": "*", react: "*" }),
      "umi/node_modules/@umijs/max/package.json": "{}",
      "umi/node_modules/@umijs/max/index.js": `require("node:util").promisify(1);\n`,
      "umi/Page.tsx": `import { request } from "@umijs/max";\nexport default () => <p>{typeof request}</p>;\n`,
      "Files.tsx": `import { EventEmitter } from "node:events";\nclass Feed extends EventEmitter {}\nexport default () => <p>{String(new Feed())}</p>;\n`,
      "Read.tsx": `import fs from "node:fs";\nexport default () => <p>{fs.readFileSync("a.txt", "utf8")}</p>;\n`,
      "Card.astro": `<p>Hi</p>\n`,
      "Counter.tsx": `import { component$ } from "@builder.io/qwik";\nexport default component$(() => <p>1</p>);\n`,
    });
    const names = [
      "Server.tsx",
      "Cookies.tsx",
      "Slow.tsx",
      "umi/Page.tsx",
      "Files.tsx",
      "Read.tsx",
      "Card.astro",
      "Counter.tsx",
    ];
    const { code, reports, output } = await measure(root, ...names);
    const said = reports.map(({ file, verdict, error }) => `${file} ${verdict} ${error?.message}`);
    expect(said, output).toEqual([
      expect.stringMatching(/^Server\.tsx skip .*async server component/),
      expect.stringMatching(/^Cookies\.tsx skip It waits for an async component/),
      expect.stringMatching(/^Slow\.tsx skip It only shows the fallback of <Rows>/),
      expect.stringMatching(/^umi\/Page\.tsx skip .* only the build of Umi replaces @umijs\/max/),
      expect.stringMatching(/^Files\.tsx skip .*needs Node\.js/),
      expect.stringMatching(/^Read\.tsx skip Read\.tsx needs Node\.js/),
      expect.stringMatching(/^Card\.astro skip .* written for Astro\./),
      expect.stringMatching(/^Counter\.tsx skip .* written for Qwik\. 120fps measures React, /),
    ]);
    expect(code, output).toBe(2);
  });

  it("counts timers of up to 0.5 s, plays media that is not there, and keeps the styles of a library", async () => {
    const root = tempDir({
      ...react(),
      "Timers.tsx": `import { useState } from "react";
export default function Timers() {
  const [log, setLog] = useState("");
  const later = (ms: number) => () =>
    void setTimeout(() => {
      let sum = ms;
      for (let i = 0; i < 1e7; i++) sum += Math.sqrt((i * sum) % 7);
      setLog(String(sum));
    }, ms);
  return <p><button onClick={later(400)}>Soon</button><button onClick={later(600)}>Late</button>{log}</p>;
}
`,
      // A component may ask for the date of every row, and only its own work is to be counted.
      "Dates.tsx": `let asked = 0;
const { now } = performance;
performance.now = () => (asked++, now.call(performance));
export default function Dates() {
  const before = asked;
  const today = Date.now();
  if (asked > before) throw new Error("the date takes a look at the other clock");
  return <p>{today}</p>;
}
`,
      "Studio.tsx": `import { useEffect, useRef } from "react";
export default function Studio() {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    canvas.current!.getContext("webgl2");
    new Audio("/song.mp3").play();
    new Worker("/map-worker.mjs");
    navigator.mediaDevices.getUserMedia({ video: true }).then((stream) => {
      if (video.current) video.current.srcObject = stream;
    });
    new Worker(new URL("./double.ts", import.meta.url), { type: "module" }).onerror = () => {
      throw new Error("The worker of the build did not start.");
    };
  }, []);
  return <><video ref={video} muted /><canvas ref={canvas} /></>;
}
`,
      "double.ts": "self.onmessage = (event) => self.postMessage(event.data * 2);\n",
      // Adds the same rules again for every mount.
      "Styled.tsx": `let id = 0;
const add = (css: string) => {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
};
export default function Styled() {
  if (!id) add(".once{color:red}");
  add(\`.css-\${id++}{color:red}\`);
  if (document.querySelectorAll("style").length > 15) throw new Error("more styles with every round");
  if (!document.head.textContent!.includes(".once")) throw new Error("the only copy is gone");
  return <p className={\`css-\${id - 1}\`}>Styled</p>;
}
`,
      // Has its rules only in the sheet, and uses the tags later.
      "Themed.tsx": `let [mounts, first] = [0, null as HTMLStyleElement | null];
export default function Themed() {
  const style = document.createElement("style");
  style.setAttribute("data-library", "css");
  if (mounts++ < 3) document.head.insertBefore(style, first && first.nextSibling);
  else if (!first!.isConnected) throw new Error("the tag of the library is gone");
  first = mounts < 4 ? style : first;
  return <p>Themed</p>;
}
`,
    });
    const { reports, output } = await measure(
      root,
      "Dates.tsx",
      "Studio.tsx",
      "Styled.tsx",
      "Themed.tsx",
      "Timers.tsx",
    );
    expect(byName(reports).map(shown), output).toEqual([
      ["Dates.tsx pass"],
      [
        "Studio.tsx pass",
        "It draws with WebGL or WebGPU. Only main-thread time is counted, not what the graphics card does.",
        expect.stringMatching(/missing: (\/song\.mp3, \/map-worker\.mjs|\/map-worker\.mjs, \/song\.mp3)\.$/),
      ],
      ["Styled.tsx pass"],
      ["Themed.tsx pass"],
      ["Timers.tsx fail"],
    ]);
    const [, , styled, themed, timers] = byName(reports);
    expect([...styled!.findings, ...themed!.findings]).toEqual([]);
    expect(timers!.metrics.at(-1), reasons(timers!)).toMatchObject({ name: 'click "Soon"', fails: true });
    expect(timers!.untried).toMatchObject([{ control: 'click "Late"' }]);
  });

  it("reports what throws or never ends while rendering, says what a number of a package means, and goes on", async () => {
    const root = tempDir({
      ...react({ texts: "*" }),
      ...installed(
        "texts",
        'export const read = () => { throw new Error(process.env.NODE_ENV === "development" ? "No texts yet" : 27) };\n',
      ),
      ...Object.fromEntries(
        ["Crash", "Loop"].map((name) => [`${name}.tsx`, readFileSync(path.join(REACT, `${name}.tsx`), "utf8")]),
      ),
      "Title.jsx": 'import { read } from "texts";\nexport default () => <h1>{read()}</h1>;\n',
      // Otherwise everybody gets the production build.
      "Mode.jsx": "export default () => <p>{process.env.NODE_ENV}{process.env.NODE_ENV.slice(10) && null.x}</p>;\n",
    });
    const { code, reports, output } = await measure(root, "Crash.tsx", "Loop.tsx", "Title.jsx", "Mode.jsx");
    const line = lineOf(path.join(REACT, "Crash.tsx"), "throw new Error");
    expect(
      byName(reports).map(({ file, error }) => [file, error?.kind, error?.message, error?.at?.line]),
      output,
    ).toEqual([
      ["Crash.tsx", "render", '"price list is missing"', line],
      ["Loop.tsx", "hang", expect.anything(), 2],
      ["Mode.jsx", undefined, undefined, undefined],
      ["Title.jsx", "render", '"No texts yet"', 2],
    ]);
    expect(byName(reports)[1]?.error?.fix, output).toMatch(/ made-up values for size: .* --init$/);
    expect(code, output).toBe(2);
  });
});
