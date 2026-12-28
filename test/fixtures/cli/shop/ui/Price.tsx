import { useContext } from "react";
import { Currency } from "../src/currency";

export default function Price() {
  const currency = useContext(Currency);
  if (!currency) throw new Error("no currency");
  return <p>9.90 {currency}</p>;
}
