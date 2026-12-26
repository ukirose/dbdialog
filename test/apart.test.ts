import { describe, expect, it } from 'vitest';
import { isFree, makeRoom, runsInto, shiftToFree } from '../src/web/diagram/apart';
import type { Box } from '../src/web/diagram/edges';

const box = (x: number, y: number, width = 100, height = 60): Box => ({ x, y, width, height });

describe('a box let go on another', () => {
  it('stays where it is when the place is free', () => {
    expect(shiftToFree([box(0, 0)], [box(112, 0), box(0, 72)])).toEqual({ x: 0, y: 0 });
    expect(shiftToFree([box(0, 0)], [])).toEqual({ x: 0, y: 0 });
  });

  it('goes to the nearest side, 8px away and on the grid', () => {
    expect(shiftToFree([box(80, 0)], [box(0, 0)])).toEqual({ x: 32, y: 0 });
    expect(shiftToFree([box(0, 40)], [box(0, 0)])).toEqual({ x: 0, y: 32 });
    expect(shiftToFree([box(-80, 0)], [box(0, 0)])).toEqual({ x: -32, y: 0 });
  });

  it('does not go onto a third box', () => {
    const others = [box(0, 0), box(120, 0)];
    const by = shiftToFree([box(80, 0)], others);
    expect(isFree([box(80 + by.x, by.y)], others)).toBe(true);
    expect(by).toEqual({ x: 0, y: -72 });
  });

  it('keeps boxes moved together as they are to each other', () => {
    const others = [box(0, 0)];
    const moved = [box(80, 0), box(80, 80)];
    const by = shiftToFree(moved, others);
    expect(by).toEqual({ x: 32, y: 0 });
  });

  it('finds a place among many boxes', () => {
    const others = Array.from({ length: 200 }, (_, i) =>
      box((i % 20) * 112, Math.floor(i / 20) * 72),
    );
    const from = box(1008, 288);
    const by = shiftToFree([from], others);
    expect(isFree([{ ...from, x: from.x + by.x, y: from.y + by.y }], others)).toBe(true);
  });
});

describe('a box moved by the keys', () => {
  const others = [box(0, 0)];
  const [right, left] = [
    { x: 8, y: 0 },
    { x: -8, y: 0 },
  ];
  it('stops 8px from another', () => {
    expect(runsInto([box(-116, 0)], right, others)).toBe(false);
    expect(runsInto([box(-108, 0)], right, others)).toBe(true);
  });

  it('goes only away from one that it is close to, or lies on', () => {
    for (const x of [-103, -60]) {
      expect(runsInto([box(x, 0)], right, others)).toBe(true);
      expect(runsInto([box(x, 0)], left, others)).toBe(false);
    }
  });
});

describe('a box that grew', () => {
  it('pushes the one below down, and that one the next', () => {
    const [grown, below, next, far] = [box(0, 0, 100, 90), box(0, 72), box(0, 144), box(0, 400)];
    expect(makeRoom([grown, below, next, far])).toEqual([box(0, 104), box(0, 176)]);
  });

  it('pushes the one beside it to the right', () => {
    expect(makeRoom([box(0, 0, 140), box(112, 0)])).toEqual([box(152, 0)]);
  });

  it('leaves alone what is only close', () => {
    expect(makeRoom([box(0, 0), box(100, 0), box(0, 61)])).toEqual([]);
  });
});
