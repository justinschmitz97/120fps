import { useState } from "react";

export default function Start() {
  const [label] = useState(() => {
    const end = performance.now() + 200;
    while (performance.now() < end);
    return "started";
  });
  return <p>{label}</p>;
}
