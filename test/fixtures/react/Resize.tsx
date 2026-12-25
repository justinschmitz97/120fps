import { useEffect, useState } from "react";

export default function Resize() {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    window.addEventListener("resize", () => setWidth(window.innerWidth));
  }, []);
  return <p>Width: {width}</p>;
}
