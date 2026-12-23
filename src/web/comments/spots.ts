// Where threads show: each open one has a pin on its row, or on the head of
// its box when it is about the table, a foreign key, or a column that is gone.

import type { ThreadSpot, ViewThread } from '../../core/threads';
import type { ServerState, ViewForeignKey, ViewTable } from '../../core/view';
import { t } from '../i18n';

const lower = (s: string) => s.toLowerCase();

/** What to say about how a comment reaches the agent now. */
export const AGENT_HINT = {
  waiting: 'talk.agentWaiting',
  hook: 'talk.agentHook',
  none: 'talk.agentNone',
} as const satisfies Record<ServerState['agent'], string>;

export interface Pin {
  count: number;
  /** The agent had the last word in one of them. */
  answered: boolean;
  /** One of them is a suggested edit. */
  suggestion: boolean;
}

export function answered(x: ViewThread): boolean {
  return x.messages.at(-1)?.by === 'agent';
}

/** The row a thread's pin is on ('' for the head of the box), when it is about this table. */
export function pinRow(tbl: ViewTable, x: ViewThread): string | null {
  if (x.closed || x.spot.table !== tbl.name) return null;
  const c = x.spot.fk ? null : x.spot.column;
  return tbl.columns.find((k) => c !== null && lower(k.name) === lower(c))?.name ?? '';
}

/** Column name ('' for the head) → its pin. */
export function pinsOf(tbl: ViewTable, threads: ViewThread[]): Record<string, Pin> {
  const out: Record<string, Pin> = {};
  for (const x of threads) {
    const row = pinRow(tbl, x);
    if (row === null) continue;
    const had = out[row];
    out[row] = {
      count: (had?.count ?? 0) + 1,
      answered: (had?.answered ?? false) || answered(x),
      suggestion: (had?.suggestion ?? false) || x.ops !== null,
    };
  }
  return out;
}

/** The open threads of a place, as its pin counts them. */
export function threadsAt(
  spot: ThreadSpot,
  tables: ViewTable[],
  threads: ViewThread[],
): ViewThread[] {
  if (spot.fk)
    return threads.filter((x) => !x.closed && JSON.stringify(x.spot) === JSON.stringify(spot));
  const tbl = tables.find((x) => x.name === spot.table);
  return tbl ? threads.filter((x) => pinRow(tbl, x) === (spot.column ?? '')) : [];
}

export const tableSpot = (table: string, column: string | null = null): ThreadSpot => ({
  table,
  column,
  fk: null,
});

export const fkSpot = (table: string, fk: ViewForeignKey): ThreadSpot => ({
  table,
  column: null,
  fk: { columns: fk.columns, refTable: fk.refTable },
});

export function spotText(s: ThreadSpot): string {
  if (!s.table) return t('talk.whole');
  if (s.fk) return `${s.table} (${s.fk.columns.join(', ')}) → ${s.fk.refTable}`;
  return s.column ? `${s.table}.${s.column}` : s.table;
}
