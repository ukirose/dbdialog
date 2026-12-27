import { describe, expect, it } from 'vitest';
import { isFree, makeRoom, runsInto, shiftToFree } from '../src/web/diagram/apart';
import type { Box } from '../src/web/diagram/edges';

const box = (x: number, y: number, width = 96, height = 72): Box => ({ x, y, width, height });

describe('a box let go on another', () => {
  it('stays where it is when the place is free', () => {
    expect(shiftToFree([box(0, 0)], [box(120, 0), box(0, 96)])).toEqual({ x: 0, y: 0 });
    expect(shiftToFree([box(0, 0)], [])).toEqual({ x: 0, y: 0 });
  });

  it('goes to the nearest side, a row away and on the grid', () => {
    expect(shiftToFree([box(72, 0)], [box(0, 0)])).toEqual({ x: 48, y: 0 });
    expect(shiftToFree([box(0, 48)], [box(0, 0)])).toEqual({ x: 0, y: 48 });
    expect(shiftToFree([box(-72, 0)], [box(0, 0)])).toEqual({ x: -48, y: 0 });
  });

  it('does not go onto a third box', () => {
    const others = [box(0, 0), box(120, 0)];
    const by = shiftToFree([box(72, 0)], others);
    expect(isFree([box(72 + by.x, by.y)], others)).toBe(true);
    expect(by).toEqual({ x: 0, y: -96 });
  });

  it('keeps boxes moved together as they are to each other', () => {
    const others = [box(0, 0)];
    const moved = [box(72, 0), box(72, 96)];
    const by = shiftToFree(moved, others);
    expect(by).toEqual({ x: 48, y: 0 });
  });

  it('finds a place among many boxes', () => {
    const others = Array.from({ length: 200 }, (_, i) =>
      box((i % 20) * 120, Math.floor(i / 20) * 96),
    );
    const from = box(1080, 384);
    const by = shiftToFree([from], others);
    expect(isFree([{ ...from, x: from.x + by.x, y: from.y + by.y }], others)).toBe(true);
  });
});

describe('a box moved by the keys', () => {
  const others = [box(0, 0)];
  const [right, left] = [
    { x: 24, y: 0 },
    { x: -24, y: 0 },
  ];
  it('stops a row from another', () => {
    expect(runsInto([box(-144, 0)], right, others)).toBe(false);
    expect(runsInto([box(-120, 0)], right, others)).toBe(true);
  });

  it('goes only away from one that it is close to, or lies on', () => {
    for (const x of [-96, -48]) {
      expect(runsInto([box(x, 0)], right, others)).toBe(true);
      expect(runsInto([box(x, 0)], left, others)).toBe(false);
    }
  });
});

describe('a box that grew', () => {
  it('pushes the one below down, and that one the next', () => {
    const [grown, below, next, far] = [box(0, 0, 96, 120), box(0, 96), box(0, 192), box(0, 480)];
    expect(makeRoom([grown, below, next, far])).toEqual([box(0, 144), box(0, 240)]);
  });

  it('pushes the one beside it to the right', () => {
    expect(makeRoom([box(0, 0, 144), box(120, 0)])).toEqual([box(168, 0)]);
  });

  it('pushes the one that it only touches, as they would look like one', () => {
    expect(makeRoom([box(0, 0, 96, 96), box(0, 96)])).toEqual([box(0, 120)]);
  });

  it('leaves alone what is only close', () => {
    expect(makeRoom([box(0, 0), box(97, 0), box(0, 73)])).toEqual([]);
  });
});
