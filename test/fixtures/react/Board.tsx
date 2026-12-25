export default function Board() {
  return (
    <ul>
      <li draggable>Write brief</li>
      <li
        onDragOver={(event) => event.preventDefault()}
        onDrop={() => {
          const end = performance.now() + 150;
          while (performance.now() < end);
        }}
      >
        Done
      </li>
    </ul>
  );
}
