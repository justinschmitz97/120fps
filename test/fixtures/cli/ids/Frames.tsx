import { useEffect, useState } from "react";

export default function Frames() {
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let frame = 0;
    const next = () => {
      setTurn((turn) => turn + 1);
      frame = requestAnimationFrame(next);
    };
    next();
    return () => cancelAnimationFrame(frame);
  }, []);
  return <p>turn {turn}</p>;
}
