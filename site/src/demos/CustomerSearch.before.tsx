import { useState } from "react";
import { customers } from "./data";
import "./demos.css";

export default function CustomerSearch() {
  const [query, setQuery] = useState("");

  const hits = customers
    .toSorted((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }))
    .filter(({ name }) => name.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="demo">
      <input
        className="field"
        type="search"
        aria-label="Search customers"
        placeholder="Search customers"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <ul className="hits">
        {hits.slice(0, 5).map(({ id, name }) => (
          <li key={id}>{name}</li>
        ))}
      </ul>
      <p className="count">{hits.length} customers</p>
    </div>
  );
}
