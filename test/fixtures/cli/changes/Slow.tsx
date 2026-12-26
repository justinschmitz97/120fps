export default function Slow() {
  const end = performance.now() + 120;
  while (performance.now() < end);
  return <p>slow</p>;
}
