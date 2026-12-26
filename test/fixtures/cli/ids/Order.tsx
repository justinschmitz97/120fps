function busy(ms: number) {
  return performance.now() + ms;
}

function sumAll() {
  const end = busy(200);
  while (performance.now() < end);
  return 1;
}

function sumSome() {
  const end = busy(70);
  while (performance.now() < end);
  return 2;
}

function exportAll() {
  const end = busy(300);
  while (performance.now() < end);
}

function printAll() {
  const end = busy(150);
  while (performance.now() < end);
}

function showHelp() {
  const end = busy(10);
  while (performance.now() < end);
}

export default function Order() {
  const save = () => {
    // One statement over three lines: only the right column of the stack finds its first.
    throw new Error("cannot save", {
      cause: "offline",
    });
  };
  return (
    <p>
      <button onClick={save}>Save {sumSome() + sumAll()}</button>
      <button onClick={showHelp}>Help</button>
      <button onClick={printAll}>Print</button>
      <button onClick={exportAll}>Export</button>
    </p>
  );
}
