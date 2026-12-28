export default function Crash({ title }: { title: string }) {
  if (title) throw new Error("price list is missing");
  return <h1>{title}</h1>;
}
