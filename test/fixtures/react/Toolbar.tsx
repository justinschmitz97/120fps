export default function Toolbar() {
  const save = () => {
    throw new Error("nothing to save");
  };
  return (
    <div>
      <button onClick={() => {}}>Print</button>
      <button onClick={save}>Save</button>
      <button onClick={() => {}}>Close</button>
    </div>
  );
}
