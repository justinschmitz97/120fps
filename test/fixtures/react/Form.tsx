import { useState } from "react";

const FIELDS = ["Mail", "Name", "City"];

export default function Form() {
  const [log, setLog] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setLog("sent");
      }}
    >
      {FIELDS.map((field) => (
        <div key={field} className="field">
          <input aria-label={field} onChange={(event) => setLog(event.target.value)} />
        </div>
      ))}
      <button type="button" onClick={() => {}}>
        Noop
      </button>
      <button type="button" onClick={() => setLog("closed")}>
        <svg width="16" height="16">
          <title>Close</title>
        </svg>
      </button>
      <button type="button" disabled onClick={() => setLog("gone")}>
        Delete
      </button>
      <a href="/help">Help</a>
      <p draggable onDragEnd={() => setLog("moved")}>
        Card
      </p>
      <button>Create account</button>
      {log}
    </form>
  );
}
