export default function Nested() {
  const Item = ({ label }: { label: number }) => (
    <li>
      <b>{label}</b>
    </li>
  );
  return (
    <ul>
      {Array.from({ length: 500 }, (_, index) => (
        <Item key={index} label={index} />
      ))}
    </ul>
  );
}
