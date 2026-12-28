import { useEffect, useState } from "react";

const ROWS = Array.from({ length: 9 }, (_, index) => index);

export default function Controls({ title }: { title: string }) {
  const [log, setLog] = useState(title);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "k" && setLog("shortcut");
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  return (
    <div>
      <input
        aria-label="Filter"
        onChange={(event) => setLog(event.target.value)}
        onKeyDown={(event) => setLog(event.key)}
      />
      <input type="date" aria-label="Day" onChange={(event) => setLog(event.target.value)} />
      <button onClick={() => setLog("open")}>Open</button>
      <button>Dead</button>
      <div style={{ position: "relative" }}>
        <button onClick={() => setLog("covered")}>Covered</button>
        <div style={{ position: "absolute", inset: 0 }} />
      </div>
      <p draggable>Card</p>
      <ul>
        {ROWS.map((row) => (
          <li key={row}>
            <button onClick={() => setLog("row")}>Row</button>
          </li>
        ))}
      </ul>
      {log}
    </div>
  );
}
