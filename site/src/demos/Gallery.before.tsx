import { useLayoutEffect, useRef, useState } from "react";
import { icons } from "./data";
import "./demos.css";

const covers = icons.slice(0, 240);

export default function Gallery() {
  const [columns, setColumns] = useState(8);
  const grid = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    for (const cover of grid.current!.querySelectorAll<HTMLElement>(".cover")) {
      cover.style.height = `${cover.offsetWidth}px`;
    }
  }, [columns]);

  return (
    <div className="demo">
      <input
        className="slider"
        type="range"
        aria-label="Zoom"
        min={4}
        max={16}
        value={columns}
        onChange={(event) => setColumns(event.target.valueAsNumber)}
      />
      <div className="covers" ref={grid} style={{ gridTemplateColumns: `repeat(${columns}, 1fr)` }}>
        {covers.map(({ id, path }) => (
          <div key={id} className="cover">
            <svg viewBox="0 0 5 5">
              <path d={path} />
            </svg>
          </div>
        ))}
      </div>
      <p className="count">{columns} per row</p>
    </div>
  );
}
