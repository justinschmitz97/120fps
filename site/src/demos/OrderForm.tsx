import { useState } from "react";
import { tickets } from "./data";
import "./demos.css";

const euros = (amount: number) => amount.toLocaleString("en", { style: "currency", currency: "EUR" });

export default function OrderForm() {
  const [ordered, setOrdered] = useState<typeof tickets>([]);

  const subtotal = ordered.reduce((sum, { price }) => sum + price, 0);
  const discount = ordered.length >= 100 ? subtotal * 0.1 : 0;
  const total = (subtotal - discount) * 1.07;

  return (
    <div className="demo">
      <label className="switch">
        <input
          type="checkbox"
          checked={ordered.length > 0}
          onChange={() => setOrdered(ordered.length > 0 ? [] : tickets)}
        />
        Add all guests
      </label>
      {ordered.length > 0 && (
        <ul className="tickets" aria-label="Tickets" tabIndex={0}>
          {ordered.map(({ id, name, price }) => (
            <li key={id}>
              {name}
              <small>Seat {id + 1}</small>
              <span>{euros(price)}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="count">
        {ordered.length} tickets, {euros(total)}
      </p>
    </div>
  );
}
