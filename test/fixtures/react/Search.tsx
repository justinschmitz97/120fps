import { useMemo, useState } from "react";

function matches(query: string): number {
  let hits = 0;
  for (let index = 0; index < 3_000_000; index++) hits = (hits + Math.sqrt(index + query.length)) % 1_000_003;
  return Math.round(hits);
}

function debounce(run: (value: string) => void, wait: number) {
  let timer: ReturnType<typeof setTimeout>;
  return (value: string) => {
    clearTimeout(timer);
    const start = Date.now();
    // Without a clock that jumps ahead along with the timers, the time would not be up.
    const check = () => Date.now() - start > wait - 10 && run(value);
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
