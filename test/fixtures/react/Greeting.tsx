import { useState } from "react";

export default function Greeting({ name }: { name: string }) {
  const [likes, setLikes] = useState(0);
  return (
    <section>
      <h1>Hello {name}</h1>
      <button onClick={() => setLikes(likes + 1)}>Like {likes}</button>
    </section>
  );
}
