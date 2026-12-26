// Keeps the boxes of the tables off each other.

import type { Position } from '../../core/view';
import type { Box } from './edges';
import { GRID } from './geometry';

/** The least space between two boxes. */
const SPACE = GRID;

/** How much of one box lies in another one or in the space around it; 0: they are apart. */
function shared(a: Box, b: Box): number {
  const x = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) + SPACE;
  const y = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) + SPACE;
  return x > 0 && y > 0 ? x * y : 0;
}

export const isFree = (moved: Box[], others: Box[]) =>
  !moved.some((m) => others.some((o) => shared(m, o) > 0));

/** Whether a shift brings a moved box nearer to another one than it may be. Away from one it always goes. */
export const runsInto = (moved: Box[], by: Position, others: Box[]) =>
  moved.some((m) => {
    const there = { ...m, x: m.x + by.x, y: m.y + by.y };
    return others.some((o) => shared(there, o) > shared(m, o));
  });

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
