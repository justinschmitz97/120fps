import { useContext, useEffect, useState } from "react";
import { Theme } from "../theme";

export default function Themed() {
  const theme = useContext(Theme);
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    fetch("/names")
      .then((response) => response.json())
      .then(setNames);
  }, []);
  if (!theme) throw new Error("no theme");
  return (
    <ul className={theme}>
      {names.map((name) => (
        <li key={name}>{name}</li>
      ))}
    </ul>
  );
}
