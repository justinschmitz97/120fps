export const COLUMNS = 38;
export const ROWS = 17;
const BRUSH = 2.1;
const FADE_MS = 420;

/** 0 to 1 across the field */
export type Point = { x: number; y: number };

/** The light that a hand leaves behind on a field of dots, when the component behind it needs `workMs` for an update. */
export function createTrail(workMs: number) {
  const dots = new Float32Array(COLUMNS * ROWS);
  let started: Point | undefined;
  let updatedAt = -Infinity;

  /** Returns whether the dots changed. */
  function follow(hand: Point, now: number) {
    const since = now - updatedAt;
    if (since < workMs) return false;
    // a slow component shows where the hand was when the work began
    const shown = workMs && started ? started : hand;
    started = { ...hand };
    updatedAt = now;

    const fade = Math.exp(-since / FADE_MS);
    dots.forEach((before, i) => {
      const column = i % COLUMNS;
      const row = Math.floor(i / COLUMNS);
      const distance = Math.hypot(column + 0.5 - shown.x * COLUMNS, row + 0.5 - shown.y * ROWS);
      dots[i] = Math.max(before * fade, 1 - Math.max(0, distance - BRUSH + 1));
    });
    return true;
  }

  return { dots, follow };
}
