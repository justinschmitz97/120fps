import { useEffect, useRef } from "react";

function draw(target: HTMLElement) {
  const end = performance.now() + 8;
  while (performance.now() < end);
  target.dataset.at = String(end);
}

export default function Ticker() {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const timer = setInterval(() => draw(ref.current!), 20);
    return () => clearInterval(timer);
  }, []);
  return <p ref={ref}>Ticker</p>;
}
