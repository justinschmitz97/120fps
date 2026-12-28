function Item({ label }: { label: string }) {
  return (
    <li>
      <b>{label}</b>
    </li>
  );
}

export default function Keys() {
  return (
    <ul>
      {Array.from({ length: 500 }, (_, index) => (
        <Item key={Math.random()} label={`row ${index}`} />
      ))}
    </ul>
  );
}
