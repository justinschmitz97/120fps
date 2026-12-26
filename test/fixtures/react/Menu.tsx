import { useState } from "react";

export default function Menu() {
  const [chosen, setChosen] = useState("");
  const item = (name: string) => (
    <button key={name} onClick={() => setChosen(name)}>
      {name}
    </button>
  );
  // In two groups: more than 8 equal siblings would count as one list.
  return (
    <div>
      <div>{["File", "Edit", "View", "Insert", "Format"].map(item)}</div>
      <div>{["Tools", "Window", "Help", "Close"].map(item)}</div>
      {chosen === "File" && <div role="menu">{item("Delete")}</div>}
      {chosen}
    </div>
  );
}
