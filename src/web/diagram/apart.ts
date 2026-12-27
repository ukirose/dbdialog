// Keeps the boxes of the tables off each other.

import type { Position } from '../../core/view';
import type { Box } from './edges';
import { GRID, STEP } from './geometry';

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
      all.add(Math.floor((o[at] - SPACE - m[size] - m[at]) / STEP) * STEP);
      all.add(Math.ceil((o[at] + o[size] + SPACE - m[at]) / STEP) * STEP);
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

/** Whether two boxes overlap, or touch: they would look like one. */
const meet = (a: Box, b: Box) =>
  a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;

/**
 * Where boxes have to go so that none meets another: right or down, whichever is
 * less. The first of the list stay; the others make room for them. Boxes that
 * are only close to each other are left alone.
 */
export function makeRoom<T extends Box>(boxes: T[]): T[] {
  const settled: T[] = [];
  const moved: T[] = [];
  for (const box of boxes) {
    let b = box;
    for (let a = settled.find((s) => meet(s, b)); a; a = settled.find((s) => meet(s, b))) {
      const right = Math.ceil((a.x + a.width + SPACE - b.x) / STEP) * STEP;
      const down = Math.ceil((a.y + a.height + SPACE - b.y) / STEP) * STEP;
      b = right < down ? { ...b, x: b.x + right } : { ...b, y: b.y + down };
    }
    if (b !== box) moved.push(b);
    settled.push(b);
  }
  return moved;
}
