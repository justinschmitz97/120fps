import type { ComponentType } from "react";
import Chat from "../demos/Chat";
import SlowChat from "../demos/Chat.before";
import CustomerSearch from "../demos/CustomerSearch";
import SlowCustomerSearch from "../demos/CustomerSearch.before";
import Gallery from "../demos/Gallery";
import SlowGallery from "../demos/Gallery.before";
import GuestList from "../demos/GuestList";
import SlowGuestList from "../demos/GuestList.before";
import IconPicker from "../demos/IconPicker";
import SlowIconPicker from "../demos/IconPicker.before";
import OrderForm from "../demos/OrderForm";
import SlowOrderForm from "../demos/OrderForm.before";

const scans = import.meta.glob<string>("./scans/*", { query: "?raw", import: "default", eager: true });

function measured(component: ComponentType, scan: string) {
  const output = scans[`./scans/${scan}.txt`].trim();
  const [, ms] = output.match(/^ {2}(?:type|press|click) .*? {2,}([\d.]+) ms/m)!;
  return { component, output, ms: Number(ms) };
}

const demo = (
  file: string,
  slow: ComponentType,
  fast: ComponentType,
  text: Record<"title" | "task" | "cause", string>,
) => ({
  ...text,
  command: `npx 120fps src/components/${file}.tsx`,
  place: scans[`./scans/${file}.before.txt`].match(/src\/\S+:\d+/)![0],
  fix: scans[`./scans/${file}.fix.diff`].trimEnd(),
  before: measured(slow, `${file}.before`),
  after: measured(fast, `${file}.after`),
});

export type Demo = ReturnType<typeof demo>;

export const search = demo("CustomerSearch", SlowCustomerSearch, CustomerSearch, {
  title: "Search",
  task: "Type a name",
  cause: "Each letter sorts 2,700 names again, and every single comparison sets up the alphabet from scratch.",
});

export const demos = [
  demo("Gallery", SlowGallery, Gallery, {
    title: "Gallery",
    task: "Drag the slider",
    cause: "An effect measures a cover, resizes it, then measures the next. The browser lays out the page 241 times.",
  }),
  search,
  demo("GuestList", SlowGuestList, GuestList, {
    title: "Guest list",
    task: "Hide the duplicates",
    cause: "To find duplicates, all names are cleaned up again for each of the 600 guests.",
  }),
  demo("IconPicker", SlowIconPicker, IconPicker, {
    title: "Icon picker",
    task: "Open the icons",
    cause: "All 1,500 icons are built at once, although only a few rows are in view.",
  }),
  demo("Chat", SlowChat, Chat, {
    title: "Chat",
    task: "Type a message",
    cause:
      "Each letter draws all 500 old messages again and formats every date anew, although nothing in them changed.",
  }),
  demo("OrderForm", SlowOrderForm, OrderForm, {
    title: "Order form",
    task: "Add all guests",
    cause:
      "Subtotal, discount, tax and total each wait for an effect of their own. One click draws all 500 tickets five times.",
  }),
];

export const commands = [
  { title: "Measure one component", command: "npx 120fps src/Table.tsx" },
  { title: "Measure a folder", command: "npx 120fps src/components" },
  { title: "Compare with the last commit", command: "npx 120fps" },
  { title: "Compare with main", command: "npx 120fps --vs origin/main" },
];

export const benefits = [
  {
    title: "Nothing to set up",
    text: "Props come from your stories or are made up from your types. The providers and global styles of your app are picked up.",
  },
  {
    title: "A line to change",
    text: "Each finding has the file and line, what it costs in milliseconds, and what to do about it.",
  },
  {
    title: "Phone times on a laptop",
    text: "It runs a production build in a real browser and converts the times to those of a mid-range phone.",
  },
  {
    title: "Proof that the fix worked",
    text: "With --vs it measures the old and the new version in turns and only reports a difference that is larger than the noise.",
  },
];

const agentNote = `After changing a component, run \`npx 120fps <file> --vs HEAD\`.
Fix findings at the file:line they name, until it exits 0.`;

export const ciStep = `- uses: actions/checkout@v7
  with:
    fetch-depth: 0
- uses: actions/setup-node@v7
  with:
    node-version: 24
- run: npm ci
- run: npx 120fps --vs origin/\${{ github.base_ref }}`;

export const automatic = [
  {
    title: "Let your agent run it",
    text: "Two lines in CLAUDE.md or AGENTS.md. The agent fixes the line, measures again, and stops when it is fast.",
    where: "CLAUDE.md or AGENTS.md",
    file: "CLAUDE.md",
    code: agentNote,
  },
  {
    title: "Let the pull request run it",
    text: "Add these steps to a job that runs on pull requests. A slower component fails it, and the report names the line.",
    where: "GitHub Actions",
    file: "Steps for the pull request",
    code: ciStep,
  },
];

export const github = "https://github.com/justinschmitz97/120fps";
