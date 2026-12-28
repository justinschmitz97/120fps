import { useState } from "react";

const People = () => ["Ada", "Grace"].map((name) => <p key={name}>{name}</p>);

export default function Selects() {
  const [open, setOpen] = useState("");
  return (
    <div tabIndex={-1} onClick={(event) => event.target === event.currentTarget && setOpen("")}>
      <input readOnly aria-label="Assignee" aria-haspopup="listbox" onClick={() => setOpen("assignee")} />
      {open === "assignee" && <People />}
      <div tabIndex={-1} onClick={() => setOpen("reviewer")}>
        <span>Reviewer</span>
        <input readOnly role="combobox" style={{ opacity: 0 }} />
      </div>
      {open === "reviewer" && <People />}
      <input readOnly type="color" aria-label="Color" />
    </div>
  );
}
