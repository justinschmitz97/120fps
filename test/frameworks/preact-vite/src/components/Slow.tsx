import { total } from "../lib/total";

export default function Slow() {
  return <p>{total([1, 2, 3])}</p>;
}
