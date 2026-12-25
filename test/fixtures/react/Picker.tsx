import { useState } from "react";

export default function Picker() {
  const [log, setLog] = useState("");
  return (
    <div>
      <input
        role="combobox"
        aria-label="Country"
        aria-expanded="true"
        onChange={(event) => setLog(event.target.value)}
        onKeyDown={(event) => setLog(event.key)}
      />
      <ul role="listbox" tabIndex={0} onKeyDown={(event) => setLog(`list ${event.key}`)}>
        <li>Austria</li>
        <li>Belgium</li>
      </ul>
      <div style={{ height: 40, overflow: "auto" }} onClick={() => setLog("picked")}>
        <p style={{ height: 400 }}>History</p>
      </div>
      {log}
    </div>
  );
}
