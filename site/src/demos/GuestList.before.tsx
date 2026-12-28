import { useState } from "react";
import { guests } from "./data";
import "./demos.css";

const plain = (name: string) => name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export default function GuestList() {
  const [isMerged, setIsMerged] = useState(false);

  const shown = isMerged
    ? guests.filter((guest, i) => guests.findIndex((other) => plain(other.name) === plain(guest.name)) === i)
    : guests;

  return (
    <div className="demo">
      <label className="switch">
        <input type="checkbox" checked={isMerged} onChange={() => setIsMerged(!isMerged)} />
        Hide duplicates
      </label>
      <div className="seats" aria-hidden="true">
        {shown.map(({ id }) => (
          <i key={id} />
        ))}
      </div>
      <p className="count">{shown.length} guests</p>
    </div>
  );
}
