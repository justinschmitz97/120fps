import { createContext, memo, useContext } from "react";

const Unit = createContext({ unit: "" });

const Item = memo(function Item({ label }: { label: number }) {
  const { unit } = useContext(Unit);
  let sum = label;
  for (let step = 0; step < 300; step++) sum += Math.sqrt(sum * step);
  return (
    <li>
      {Math.round(sum)} {unit}
    </li>
  );
});

export default function Context() {
  return (
    <Unit.Provider value={{ unit: "kg" }}>
      <ul>
        {Array.from({ length: 500 }, (_, index) => (
          <Item key={index} label={index} />
        ))}
      </ul>
    </Unit.Provider>
  );
}
