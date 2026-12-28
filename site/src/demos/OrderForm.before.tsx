import { useEffect, useState } from "react";
import { tickets } from "./data";
import "./demos.css";

const euros = (amount: number) => amount.toLocaleString("en", { style: "currency", currency: "EUR" });

export default function OrderForm() {
  const [ordered, setOrdered] = useState<typeof tickets>([]);
  const [subtotal, setSubtotal] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [tax, setTax] = useState(0);
  const [total, setTotal] = useState(0);

  useEffect(() => {
    setSubtotal(ordered.reduce((sum, { price }) => sum + price, 0));
  }, [ordered]);

  useEffect(() => {
    setDiscount(ordered.length >= 100 ? subtotal * 0.1 : 0);
  }, [ordered, subtotal]);

  useEffect(() => {
    setTax((subtotal - discount) * 0.07);
  }, [subtotal, discount]);

  useEffect(() => {
    setTotal(subtotal - discount + tax);
  }, [subtotal, discount, tax]);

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
