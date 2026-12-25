function rankOf(names: string[], name: string) {
  return names.filter((other) => [...other].reverse().join("") < name).length;
}

export default function Superlinear({ names }: { names: string[] }) {
  return (
    <ol>
      {names.map((name) => (
        <li key={name}>{rankOf(names, name)}</li>
      ))}
    </ol>
  );
}
