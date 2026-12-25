import { useEffect } from "react";

export default function Idle() {
  useEffect(() => {
    const timer = setInterval(() => {
      const end = performance.now() + 30;
      while (performance.now() < end);
    }, 40);
    return () => clearInterval(timer);
  }, []);
  return <p>idle</p>;
}
