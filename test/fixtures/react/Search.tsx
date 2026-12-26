import { useMemo, useState } from "react";

function matches(query: string): number {
  let hits = 0;
  for (let index = 0; index < 12_000_000; index++) hits = (hits + Math.sqrt(index + query.length)) % 1_000_003;
  return Math.round(hits);
}

function debounce(run: (value: string) => void, wait: number) {
  let timer: ReturnType<typeof setTimeout>;
  let last = 0;
  return (value: string) => {
    const check = () => {
      const left = wait - (Date.now() - last);
      if (left > 0) timer = setTimeout(check, left);
      else run(value);
    };
    last = Date.now();
    clearTimeout(timer);
    timer = setTimeout(check, wait);
  };
}

export function Search() {
  const [hits, setHits] = useState(0);
  const search = useMemo(() => debounce((value) => setHits(matches(value)), 300), []);
  return (
    <label>
      Search <input onChange={(event) => search(event.target.value)} /> {hits}
    </label>
  );
}
