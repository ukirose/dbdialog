// One color per foreign key, so that the columns of a composite key and its
// lines read as one group. Colors come from Primer's data visualization
// palette; green, red and yellow are left out because the diff highlight uses them.

import type { ViewTable } from '../../core/view';

export const FK_PALETTE = [
  'blue',
  'orange',
  'purple',
  'teal',
  'pink',
  'olive',
  'coral',
  'plum',
  'pine',
  'brown',
  'auburn',
  'lime',
] as const;

/**
 * The agent view draws a line closing a cycle in red, so its lines take no
 * reddish color: in reading tests an agent took a coral line for a red one.
 */
export const AGENT_PALETTE = FK_PALETTE.filter((c) => c !== 'coral' && c !== 'auburn');

export const agentColor = (i: number) =>
  `var(--data-${AGENT_PALETTE[i % AGENT_PALETTE.length]}-color-emphasis)`;

export const fkColor = (i: number) =>
  `var(--data-${FK_PALETTE[i % FK_PALETTE.length]}-color-emphasis)`;
export const fkMuted = (i: number) =>
  `var(--data-${FK_PALETTE[i % FK_PALETTE.length]}-color-muted)`;

export const fkKey = (table: string, fkId: string) => `${table}\u0000${fkId}`;

/**
 * Greedy coloring: each foreign key takes the first color that no other
 * foreign key of its two tables uses yet. Inline REFERENCES (ignored by
 * MySQL) get no color; they are drawn as warnings. Lines keep the colors they
 * `had`, so one that comes or goes does not change the others.
 */
export function assignFkColors(
  tables: ViewTable[],
  colors: number = FK_PALETTE.length,
  had: Map<string, number> = new Map(),
): Map<string, number> {
  const out = new Map<string, number>();
  const used = new Map<string, Set<number>>();
  const usedBy = (table: string) => {
    let s = used.get(table);
    if (!s) {
      s = new Set();
      used.set(table, s);
    }
    return s;
  };
  const lines = tables.flatMap((t) =>
    t.foreignKeys
      .filter((fk) => fk.origin === 'table')
      .map((fk) => {
        // Known by its text too: the ids are numbers, which move up when a key before it goes.
        const keys = [fkKey(t.name, fk.text), fkKey(t.name, fk.id)];
        const was = keys.map((key) => had.get(key)).find((color) => color !== undefined);
        return { keys, ends: [t.name, fk.refTable], was };
      }),
  );
  const free = (line: (typeof lines)[number], color: number) =>
    !line.ends.some((table) => usedBy(table).has(color));
  const paint = (line: (typeof lines)[number], color: number) => {
    for (const key of line.keys) out.set(key, color);
    for (const table of line.ends) usedBy(table).add(color);
  };
  const others = lines.filter((line) => {
    if (line.was === undefined || !free(line, line.was)) return true;
    paint(line, line.was);
    return false;
  });
  for (const line of others) {
    let color = 0;
    while (color < colors && !free(line, color)) color++;
    // More lines at a table than there are colors.
    paint(line, color < colors ? color : (line.was ?? lines.indexOf(line) % colors));
  }
  return out;
}
