export default function Board() {
  return (
    <ul>
      <li draggable>Write brief</li>
      <li
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          // A fixed amount of work: a loop until a certain time costs less on a busy machine, down to below the budget.
          let sum = 0;
          for (let index = 0; index < 12_000_000; index++) sum = (sum + Math.sqrt(index + event.clientX)) % 1_000_003;
          event.currentTarget.title = String(sum);
        }}
      >
        Done
      </li>
    </ul>
  );
}
