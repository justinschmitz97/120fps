export default function Freeze() {
  const freeze = () => {
    for (;;);
  };
  return <button onClick={freeze}>Freeze</button>;
}
