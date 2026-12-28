import { useLayoutEffect, useRef } from "react";

export default function Thrash() {
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    for (const item of list.current!.querySelectorAll("li")) item.style.width = `${item.offsetWidth - 1}px`;
  });
  return (
    <ul ref={list}>
      {Array.from({ length: 300 }, (_, index) => (
        <li key={index}>{index}</li>
      ))}
    </ul>
  );
}
