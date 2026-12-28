import { useState } from "react";
import { icons } from "./data";
import "./demos.css";

export default function IconPicker() {
  const [isOpen, setIsOpen] = useState(false);
  const [picked, setPicked] = useState(icons[0]);

  return (
    <div className="demo">
      <button className="opener" type="button" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
        <svg viewBox="0 0 5 5" aria-hidden="true">
          <path d={picked.path} />
        </svg>
        Change icon
      </button>
      {isOpen && (
        <div className="icons">
          {icons.map((icon) => (
            <button key={icon.id} type="button" aria-label={`Icon ${icon.id + 1}`} onClick={() => setPicked(icon)}>
              <svg viewBox="0 0 5 5">
                <path d={icon.path} />
              </svg>
            </button>
          ))}
        </div>
      )}
      <p className="count">{icons.length} icons</p>
    </div>
  );
}
