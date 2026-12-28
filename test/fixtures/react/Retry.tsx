import { useRef } from "react";

export default function Retry() {
  const renders = useRef(0);
  if (renders.current++ > 0) for (;;);
  return <p>Connected</p>;
}
