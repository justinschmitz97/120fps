import { type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";

const demos = import.meta.glob<ComponentType>("./*.tsx", { eager: true, import: "default" });

export function start(element: HTMLElement, name: string) {
  const root = createRoot(element);
  root.render(createElement(demos[`./${name}.tsx`]));
  return () => root.unmount();
}
