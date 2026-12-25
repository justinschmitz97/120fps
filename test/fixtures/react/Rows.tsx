import { useState } from "react";

const ROWS = Array.from({ length: 30 }, (_, id) => ({ id, name: `Row ${id}` }));

function Row({ name }: { name: string }) {
  const end = performance.now() + 4;
  while (performance.now() < end);
  return <li>{name}</li>;
}

export default function Rows() {
  const [picked, setPicked] = useState(0);
  return (
    <div>
      <button onClick={() => setPicked(picked + 1)}>Pick {picked}</button>
      <ul>
        {ROWS.map((row) => (
          <Row key={row.id} name={row.name} />
        ))}
      </ul>
    </div>
  );
}
