/** in em of the phone */
export type Spot = { x: number; y: number };
/** The finger reaches a spot at `at` ms, after `travel` ms on the way. */
export type Move = { at: number; to: string; travel: number; dx?: number; dy?: number };
export type Touch = { from: number; to: number };
export type Script = { lengthMs: number; moves: Move[]; touches: Touch[] };
export type SceneProps = { ms: number; fingerAt: (ms: number) => Spot };

/** Where every scene starts and ends, so the finger never jumps between two of them. */
export const REST = "rest";

export const tap = (at: number): Touch => ({ from: at, to: at + 130 });
export const isDuring = (ms: number, { from, to }: Touch) => ms >= from && ms < to;

export function fingerAt(moves: Move[], spots: Record<string, Spot>, ms: number): Spot {
  const spotOf = ({ to, dx = 0, dy = 0 }: Move) => ({ x: spots[to].x + dx, y: spots[to].y + dy });
  const next = moves.findIndex(({ at }) => at > ms);
  if (next === -1) return spotOf(moves[moves.length - 1]);
  const from = spotOf(moves[next - 1]);
  const to = spotOf(moves[next]);
  const done = Math.max(0, 1 - (moves[next].at - ms) / moves[next].travel);
  const eased = done * done * (3 - 2 * done);
  return { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased };
}
