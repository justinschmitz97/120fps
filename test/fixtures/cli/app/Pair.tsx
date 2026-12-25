import title from "virtual:title";

export function Row({ name }: { name: string }) {
  return <p>{name}</p>;
}

export default function Pair() {
  return (
    <section>
      <h2>{title}</h2>
      <Row name="Ada" />
    </section>
  );
}
