// The lines an edit changes, for showing a suggestion before it is applied.

import type { DiffLine } from './threads';

/** Above this many cells the middle is shown as one block instead of being matched. */
const MAX_CELLS = 4_000_000;

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  let from = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from++;
  let enda = a.length;
  let endb = b.length;
  while (enda > from && endb > from && a[enda - 1] === b[endb - 1]) {
    enda--;
    endb--;
  }
  const n = enda - from;
  const m = endb - from;
  const out: DiffLine[] = [];
  const del = (i: number) => out.push({ sign: '-', line: from + i + 1, text: a[from + i] ?? '' });
  const add = (j: number) => out.push({ sign: '+', line: from + j + 1, text: b[from + j] ?? '' });
  if (n * m > MAX_CELLS) {
    for (let i = 0; i < n; i++) del(i);
    for (let j = 0; j < m; j++) add(j);
    return out;
  }
  // Longest common subsequence of the lines in between.
  const w = m + 1;
  const len = new Uint32Array((n + 1) * w);
  const at = (i: number, j: number) => len[i * w + j] ?? 0;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      len[i * w + j] =
        a[from + i] === b[from + j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[from + i] === b[from + j]) {
      i++;
      j++;
    } else if (i < n && (j >= m || at(i + 1, j) >= at(i, j + 1))) del(i++);
    else add(j++);
  }
  return out;
}
