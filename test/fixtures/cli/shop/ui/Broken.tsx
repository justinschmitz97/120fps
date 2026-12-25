export default function Broken({ label }: { label: string }) {
  if (label) throw new Error("price list is missing");
  return <p>{label}</p>;
}
