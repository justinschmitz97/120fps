export default function Slow() {
  const end = performance.now() + 200;
  while (performance.now() < end);
  return <p>slow</p>;
}
