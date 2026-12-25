import { useEffect, useState } from "react";

function Item({ label }: { label: number }) {
  let sum = label;
  for (let step = 0; step < 3000; step++) sum += Math.sqrt(sum * step);
  return <li>{Math.round(sum)}</li>;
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
