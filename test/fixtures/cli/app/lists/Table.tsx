export default function Table({ rows, title }: { rows: { id: number; name: string }[]; title: string }) {
  return (
    <ul title={title.trim()}>
      {rows.map(({ id, name }) => (
        <li key={id}>{name}</li>
      ))}
    </ul>
  );
}
