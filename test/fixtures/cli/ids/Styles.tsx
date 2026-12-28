const sheet = document.head.appendChild(document.createElement("style")).sheet!;
let made = 0;

function classFor(width: number) {
  const name = `c${made++}`;
  sheet.insertRule(`.${name} { width: ${width}px }`);
  return name;
}

export default function Styles() {
  return (
    <ul>
      {Array.from({ length: 500 }, (_, index) => (
        <li key={index} className={classFor(index)}>
          {index}
        </li>
      ))}
    </ul>
  );
}
