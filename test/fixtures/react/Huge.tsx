export default function Huge() {
  return (
    <div>
      {Array.from({ length: 50_001 }, (_, i) => (
        <i key={i}>.</i>
      ))}
    </div>
  );
}
