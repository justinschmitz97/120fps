export default function Unkeyed({ names = Array.from({ length: 40 }, (_, index) => `name ${index}`) }) {
  return (
    <ul>
      {names.map((name) => (
        <li>{name}</li>
      ))}
    </ul>
  );
}
