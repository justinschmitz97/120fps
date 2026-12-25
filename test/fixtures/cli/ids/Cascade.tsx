import { useEffect, useState } from "react";

function Item({ label }: { label: number }) {
  return <li>{label}</li>;
}

export default function Cascade() {
  const [total, setTotal] = useState(0);
  useEffect(() => setTotal(500), []);
  return (
    <ul title={String(total)}>
      {Array.from({ length: 500 }, (_, index) => (
        <Item key={index} label={index} />
      ))}
    </ul>
  );
}
