// What a comment can be about: any thing of the schema that the page shows.
// A thing is known by what it says, not by where it is drawn or by its line,
// so a comment stays with it when boxes move and when the file is edited.

import type { KeyKind, Schema, Span, TableDef } from './model';
import { type SelectionSpot, selectionSpot, spotAt } from './selection';

/** A part of a column that a comment can be about on its own. */
export type ColumnPart = 'type' | 'null' | 'default' | 'comment' | 'generated';

/** Its fields are always written in this order: the same thing is the same JSON. */
export type Thing =
  | { kind: 'table'; table: string; part: 'comment' | null }
  | { kind: 'column'; table: string; column: string; part: ColumnPart | null }
  | { kind: 'key'; table: string; key: KeyKind; columns: string[] }
  | { kind: 'fk'; table: string; columns: string[]; refTable: string }
  | { kind: 'check'; table: string; name: string | null; expr: string }
  | { kind: 'warning'; table: string; column: string | null; code: string }
  /** A stretch of the table's SQL. `start`: where it was in it, to tell it from the same words elsewhere. */
  | { kind: 'sql'; table: string; quote: string; start: number };

/** A point of the diagram with nothing on it, and the tables beside it. */
export interface Place {
  x: number;
  y: number;
  near: string[];
}

const lower = (s: string) => s.toLowerCase();
const sameNames = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x, i) => lower(x) === lower(b[i] ?? ''));

const KEYS: Record<KeyKind, string> = {
  primary: 'primary key',
  unique: 'unique key',
  index: 'index',
  fulltext: 'fulltext index',
  spatial: 'spatial index',
};

const PARTS: Record<ColumnPart, string> = {
  type: 'type',
  null: 'NULL or NOT NULL',
  default: 'DEFAULT',
  comment: 'COMMENT',
  generated: 'generated expression',
};

/** A thing in words, for the agent, whether or not it is still in the file. */
export function thingLabel(x: Thing): string {
  const of = `of table ${x.table}`;
  switch (x.kind) {
    case 'table':
      return x.part ? `the COMMENT ${of}` : `table ${x.table}`;
    case 'column':
      return `${x.part ? `the ${PARTS[x.part]} of ` : ''}column ${x.column} ${of}`;
    case 'key':
      return `${KEYS[x.key]} (${x.columns.join(', ')}) ${of}`;
    case 'fk':
      return `foreign key (${x.columns.join(', ')}) → ${x.refTable} ${of}`;
    case 'check':
      return `CHECK ${x.name ?? `(${x.expr})`} ${of}`;
    case 'warning':
      return `the warning ${x.code} about ${x.column ? `column ${x.column} ${of}` : `table ${x.table}`}`;
    case 'sql':
      return `"${x.quote}" in the SQL ${of}`;
  }
}

/** Where `quote` is in `text`: of several, the one nearest to `start`. */
export function findQuote(text: string, quote: string, start: number): number {
  let found = -1;
  for (let i = text.indexOf(quote); i >= 0; i = text.indexOf(quote, i + 1))
    if (found < 0 || Math.abs(i - start) < Math.abs(found - start)) found = i;
  return found;
}

function spanOf(src: string, t: TableDef, x: Thing): Span | undefined {
  switch (x.kind) {
    case 'table':
      return t.comment?.span;
    case 'key':
      return [...(t.primaryKey ? [t.primaryKey] : []), ...t.keys].find(
        (k) =>
          k.kind === x.key &&
          sameNames(
            k.columns.parts.map((p) => p.column ?? `(${p.expr})`),
            x.columns,
          ),
      )?.span;
    case 'check':
      return (
        t.checks.find((c) => x.name !== null && c.constraintName?.name === x.name) ??
        t.checks.find((c) => c.expr === x.expr)
      )?.span;
    case 'sql': {
      const at = findQuote(src.slice(t.stmt.start, t.stmt.end), x.quote, x.start);
      return at < 0
        ? undefined
        : { start: t.stmt.start + at, end: t.stmt.start + at + x.quote.length };
    }
    default:
      return undefined;
  }
}

/** A thing's lines in the file; null when it is gone. */
export function thingSpot(schema: Schema, x: Thing): SelectionSpot | null {
  const t = schema.tables.find((u) => u.name === x.table);
  if (!t) return null;
  const label = thingLabel(x);
  if (x.kind === 'fk') {
    const fk = t.foreignKeys.find(
      (f) =>
        lower(f.ref.table.name) === lower(x.refTable) &&
        sameNames(
          f.columns.parts.map((p) => p.column ?? ''),
          x.columns,
        ),
    );
    return fk ? selectionSpot(schema, { table: t.name, column: null, fkId: fk.id }) : null;
  }
  if (x.kind === 'column' || (x.kind === 'warning' && x.column)) {
    const c = t.columns.find((k) => lower(k.name) === lower(x.column ?? ''));
    return c ? spotAt(schema.source, c.span, label) : null;
  }
  if (x.kind === 'warning' || (x.kind === 'table' && !x.part)) {
    const spot = selectionSpot(schema, { table: t.name, column: null, fkId: null });
    return spot && { ...spot, label };
  }
  const span = spanOf(schema.source, t, x);
  return span ? spotAt(schema.source, span, label) : null;
}

/** A thing as it came in a request or from the file of comments; null when it is none. */
export function thingFrom(v: unknown): Thing | null {
  if (!v || typeof v !== 'object') return null;
  const x = v as Record<string, unknown>;
  const text = (s: unknown): s is string => typeof s === 'string' && s !== '';
  const texts = (s: unknown): s is string[] => Array.isArray(s) && s.length > 0 && s.every(text);
  const { table, column, columns } = x;
  if (!text(table)) return null;
  switch (x.kind) {
    case 'table':
      return { kind: 'table', table, part: x.part === 'comment' ? 'comment' : null };
    case 'column': {
      const part = text(x.part) && Object.hasOwn(PARTS, x.part) ? (x.part as ColumnPart) : null;
      return text(column) ? { kind: 'column', table, column, part } : null;
    }
    case 'key': {
      const key = text(x.key) && Object.hasOwn(KEYS, x.key) ? (x.key as KeyKind) : null;
      return key && texts(columns) ? { kind: 'key', table, key, columns } : null;
    }
    case 'fk':
      return texts(columns) && text(x.refTable)
        ? { kind: 'fk', table, columns, refTable: x.refTable }
        : null;
    case 'check': {
      const name = text(x.name) ? x.name : null;
      return text(x.expr) ? { kind: 'check', table, name, expr: x.expr } : null;
    }
    case 'warning':
      return text(x.code)
        ? { kind: 'warning', table, column: text(column) ? column : null, code: x.code }
        : null;
    case 'sql':
      return text(x.quote)
        ? { kind: 'sql', table, quote: x.quote, start: Number(x.start) || 0 }
        : null;
    default:
      return null;
  }
}
