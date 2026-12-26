import { useEffect } from "react";

export default function Ranking() {
  useEffect(() => {
    window.addEventListener("resize", () => {});
  }, []);
  const freeze = () => {
    for (;;);
  };
  const print = () => {
    const end = performance.now() + 150;
    while (performance.now() < end);
  };
  const end = performance.now() + 80;
  while (performance.now() < end);
  return (
    <p>
      {/* First: a hang uses up the time for the controls after it. */}
      <button onClick={print}>Print</button>
      <button onClick={freeze}>Freeze</button>
    </p>
  );
}
