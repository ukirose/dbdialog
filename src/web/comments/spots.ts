// What a comment is about, as the page shows it: the things of the schema that
// parts of the page stand for, their names, and where the pins of comments go.

import type { ColumnPart, Thing } from '../../core/things';
import type { ThreadSpot, ViewThread } from '../../core/threads';
import type {
  ViewCheck,
  ViewDiagnostic,
  ViewForeignKey,
  ViewKey,
  ViewTable,
} from '../../core/view';
import { fkKey } from '../diagram/colors';
import { listedKeys } from '../diagram/geometry';
import { t } from '../i18n';

const lower = (s: string) => s.toLowerCase();
const sameNames = (a: string[], b: string[]) => lower(a.join('\n')) === lower(b.join('\n'));

// The fields in the order core/things.ts has them: the same thing is the same JSON.
export const tableThing = (table: string, part: 'comment' | null = null): Thing => ({
  kind: 'table',
  table,
  part,
});
export const columnThing = (
  table: string,
  column: string,
  part: ColumnPart | null = null,
): Thing => ({ kind: 'column', table, column, part });
export const keyThing = (table: string, k: ViewKey): Thing => ({
  kind: 'key',
  table,
  key: k.kind,
  columns: k.columns,
});
export const fkThing = (table: string, fk: ViewForeignKey): Thing => ({
  kind: 'fk',
  table,
  columns: fk.columns,
  refTable: fk.refTable,
});
export const checkThing = (table: string, c: ViewCheck): Thing => ({
  kind: 'check',
  table,
  name: c.name,
  expr: c.expr,
});
export const warningThings = (d: ViewDiagnostic): Thing[] => {
  const column = typeof d.params.column === 'string' ? d.params.column : null;
  return d.table ? [{ kind: 'warning', table: d.table, column, code: d.code }] : [];
};

/** Marks an element as standing for these things: the comment mode picks it (targets.ts). */
export const about = (...things: Thing[]) =>
  things.length ? { 'data-about': JSON.stringify(things) } : {};

export const on = (...things: Thing[]): ThreadSpot => ({ things, place: null });

function partText(part: ColumnPart): string {
  if (part === 'null') return 'NULL';
  if (part === 'default') return 'DEFAULT';
  return t(`column.${part}`);
}

function thingText(x: Thing): string {
  const column = 'column' in x && x.column ? `${x.table}.${x.column}` : x.table;
  switch (x.kind) {
    case 'table':
      return x.part ? `${x.table} › ${t('table.comment')}` : x.table;
    case 'column':
      return x.part ? `${column} › ${partText(x.part)}` : column;
    case 'key': {
      const kind = x.key === 'primary' ? 'PRIMARY KEY' : x.key.toUpperCase();
      return `${x.table} › ${kind} (${x.columns.join(', ')})`;
    }
    case 'fk':
      return `${x.table} (${x.columns.join(', ')}) → ${x.refTable}`;
    case 'check':
      return `${x.table} › CHECK ${x.name ?? `(${x.expr})`}`;
    case 'warning':
      return `${column} › ${t('talk.warning')}`;
    case 'sql':
      return `${x.table} › “${x.quote}”`;
  }
}

const MOST_NAMES = 3;

export function spotText({ things, place }: ThreadSpot): string {
  if (things.length === 0) {
    if (!place) return t('talk.whole');
    return place.near.length
      ? t('talk.placeNear', { tables: place.near.join(', ') })
      : t('talk.place');
  }
  const names = things.slice(0, MOST_NAMES).map(thingText).join(', ');
  const more = things.length - MOST_NAMES;
  return more > 0 ? `${names} ${t('talk.more', { n: more })}` : names;
}

export interface Pin {
  /** The open threads it stands for. */
  ids: number[];
  /** What a new comment written from it is about. */
  spot: ThreadSpot;
  /** What they are about: a part of the row the pin is on, for one. */
  things: Thing[];
  /** The agent had the last word in one of them. */
  answered: boolean;
  /** One of them is a suggested edit. */
  suggestion: boolean;
}

export function answered(x: ViewThread): boolean {
  return x.messages.at(-1)?.by === 'agent';
}

function add(pin: Pin | undefined, x: ViewThread, spot: ThreadSpot): Pin {
  return {
    ids: [...(pin?.ids ?? []), x.id],
    spot,
    things: [...(pin?.things ?? []), ...x.spot.things],
    answered: (pin?.answered ?? false) || answered(x),
    suggestion: (pin?.suggestion ?? false) || x.ops !== null,
  };
}

/** The foreign key a thing is, when it is drawn as a line. */
function lineOf(x: Thing, tables: ViewTable[]): string | null {
  if (x.kind !== 'fk' || !tables.some((u) => u.name === x.refTable)) return null;
  const fk = tables
    .find((u) => u.name === x.table)
    ?.foreignKeys.find((f) => f.refTable === x.refTable && sameNames(f.columns, x.columns));
  return fk ? fkKey(x.table, fk.id) : null;
}

/**
 * Where on its box a thing's pin is, and what is there: the row of a column, a
 * key listed under the columns, or the head for what the box does not show.
 */
function slotOf(tbl: ViewTable, x: Thing): { slot: string; thing: Thing } {
  const row = (name: string | null | undefined) => {
    const c = tbl.columns.find((k) => lower(k.name) === lower(name ?? ''));
    return c
      ? { slot: `c:${c.name}`, thing: columnThing(tbl.name, c.name) }
      : { slot: '', thing: tableThing(tbl.name) };
  };
  if (x.kind === 'column' || x.kind === 'warning') return row(x.column);
  if (x.kind === 'key') {
    const k = listedKeys(tbl).find((y) => y.kind === x.key && sameNames(y.columns, x.columns));
    if (k) return { slot: `k:${k.id}`, thing: keyThing(tbl.name, k) };
    return row(x.columns.length === 1 ? x.columns[0] : null);
  }
  if (x.kind === 'check') {
    const c = tbl.checks.find((y) => (x.name ? y.name === x.name : y.expr === x.expr));
    return row(c?.columns.length === 1 ? c.columns[0] : null);
  }
  return row(null);
}

export interface Pins {
  /** Table → slot (see slotOf) → its pin. */
  boxes: Record<string, Record<string, Pin>>;
  /** Foreign key (fkKey) → the pin on its line. */
  lines: Map<string, Pin>;
  /** Areas and empty places: a pin for each thread. */
  loose: Pin[];
}

export function pinsOf(tables: ViewTable[], threads: ViewThread[]): Pins {
  const pins: Pins = { boxes: {}, lines: new Map(), loose: [] };
  for (const x of threads) {
    if (x.closed || x.chat) continue;
    const [thing] = x.spot.things;
    if (x.spot.things.length > 1 || (!thing && x.spot.place)) {
      pins.loose.push(add(undefined, x, x.spot));
      continue;
    }
    const tbl = thing && tables.find((u) => u.name === thing.table);
    if (!tbl) continue; // The whole schema, or a table that is gone: only in the list.
    const line = lineOf(thing, tables);
    if (line) {
      pins.lines.set(line, add(pins.lines.get(line), x, on(thing)));
      continue;
    }
    const at = slotOf(tbl, thing);
    const box = pins.boxes[tbl.name] ?? {};
    pins.boxes[tbl.name] = { ...box, [at.slot]: add(box[at.slot], x, on(at.thing)) };
  }
  return pins;
}

/** The open threads whose pin is where one about `thing` would be. */
export function threadsAt(thing: Thing, tables: ViewTable[], pins: Pins): number[] {
  const line = lineOf(thing, tables);
  if (line) return pins.lines.get(line)?.ids ?? [];
  const tbl = tables.find((u) => u.name === thing.table);
  return (tbl && pins.boxes[tbl.name]?.[slotOf(tbl, thing).slot]?.ids) ?? [];
}
