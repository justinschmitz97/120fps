import { createSignal } from "solid-js";

export default function Fast() {
  const [name] = createSignal("Fast");
  return <p>{name()}</p>;
}
