// Keeps the boxes of the tables off each other.

import type { Position } from '../../core/view';
import type { Box } from './edges';
import { GRID } from './geometry';

/** The least space between two boxes. */
const SPACE = GRID;

const meet = (a: Box, b: Box) =>
  a.x < b.x + b.width + SPACE &&
  b.x < a.x + a.width + SPACE &&
  a.y < b.y + b.height + SPACE &&
  b.y < a.y + a.height + SPACE;

export const isFree = (moved: Box[], others: Box[]) =>
  !moved.some((m) => others.some((o) => meet(m, o)));

/** Every shift along one axis that puts a moved box right beside another one, the least first. */
function shifts(moved: Box[], others: Box[], at: 'x' | 'y', size: 'width' | 'height'): number[] {
  const all = new Set([0]);
  for (const m of moved) {
    for (const o of others) {
      all.add(Math.floor((o[at] - SPACE - m[size] - m[at]) / GRID) * GRID);
      all.add(Math.ceil((o[at] + o[size] + SPACE - m[at]) / GRID) * GRID);
    }
  }
  return [...all].sort((a, b) => Math.abs(a) - Math.abs(b));
}

/** The least shift, in steps of the grid, that takes the moved boxes together to a free place. */
export function shiftToFree(moved: Box[], others: Box[]): Position {
  let best = { x: 0, y: 0 };
  let least = Number.POSITIVE_INFINITY;
  const down = shifts(moved, others, 'y', 'height');
  for (const x of shifts(moved, others, 'x', 'width')) {
    if (Math.abs(x) >= least) break;
    for (const y of down) {
      const far = Math.hypot(x, y);
      if (far >= least) break;
      const there = moved.map((m) => ({ ...m, x: m.x + x, y: m.y + y }));
      if (isFree(there, others)) [best, least] = [{ x, y }, far];
    }
  }
  return best;
}
