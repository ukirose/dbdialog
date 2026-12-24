// What the diagram may offer: what MySQL refuses is dimmed, with the reason,
// before it is tried. The rules are those by which the server refuses an edit
// (core/refusals.ts).

import type { Diagnostic, Schema } from '../core/model';
import { applyOps, type Op, OpError } from '../core/ops';
import { parseSchema } from '../core/parser';
import { applyPossible, foreignKeyProblem } from '../core/refusals';
import { toView, type ViewForeignKey, type ViewSchema, type ViewTable } from '../core/view';
import { inferForeignKey, type LineEnd } from './fkInference';
import { t } from './i18n';
import { type NewReference, opsOf, referenceTo } from './newColumn';

export type Problem = Pick<Diagnostic, 'code' | 'params'>;

const read = new WeakMap<ViewSchema, Schema>();

/** The tables as the rules read them. */
export function schemaOf(view: ViewSchema): Schema {
  let schema = read.get(view);
  if (!schema) {
    schema = parseSchema(
      view.tables.map((x) => (/;\s*$/.test(x.sql) ? x.sql : `${x.sql};`)).join('\n'),
    );
    // Statements that are not in the text of a table, and may add an index to one.
    for (const d of view.diagnostics)
      if (d.code === 'statement-not-modeled')
        schema.diagnostics.push({ ...d, span: { start: 0, end: 0 } });
    read.set(view, schema);
  }
  return schema;
}

/**
 * The text of some tables and of those they are joined to by foreign keys: all
 * that an edit of them can make wrong. Reading the whole schema for every
 * switch of a menu would be slow.
 */
export function sourceAround(view: ViewSchema, tables: Iterable<string>): string {
  const names = new Set(tables);
  const near = view.tables.filter(
    (x) =>
      names.has(x.name) ||
      x.foreignKeys.some((fk) => names.has(fk.refTable)) ||
      view.tables.some(
        (y) => names.has(y.name) && y.foreignKeys.some((fk) => fk.refTable === x.name),
      ),
  );
  return near.map((x) => (/;\s*$/.test(x.sql) ? x.sql : `${x.sql};`)).join('\n');
}

/** Why MySQL would refuse the result of these edits; null: it would not. */
export function problemOf(source: string, ops: Op[]): Problem | null {
  try {
    applyPossible(source, ops);
    return null;
  } catch (e) {
    // Anything else is for the server to say.
    return e instanceof OpError && e.code === 'impossible'
      ? { code: String(e.params.why), params: e.params }
      : null;
  }
}

/** The foreign key that a table got. */
export function addedTo(before: ViewTable, after: ViewTable): ViewForeignKey | undefined {
  const had = new Set(before.foreignKeys.map((f) => `${f.id}\u0000${f.text}`));
  return after.foreignKeys.find((f) => !had.has(`${f.id}\u0000${f.text}`));
}

export interface Trial {
  /** All tables, as they will be. */
  tables: ViewTable[];
  /** The one that gets the foreign key, and the columns made for it. */
  table: string;
  columns: string[];
  fkId: string;
}

/** What the diagram will show once a foreign key is written (`opsOf`). */
export function tablesWith(view: ViewSchema, ops: Op[]): Trial | null {
  const add = ops.at(-1);
  if (add?.op !== 'fk.add') return null;
  const named = (list: ViewTable[]) => list.find((x) => x.name === add.table);
  const text = applyOps(sourceAround(view, [add.table, add.fk.refTable]), ops);
  const [before, after] = [named(view.tables), named(toView(parseSchema(text), '', 0).tables)];
  const fk = before && after && addedTo(before, after);
  if (!fk) return null;
  return {
    tables: view.tables.map((x) => (x === before ? after : x)),
    table: add.table,
    columns: ops.flatMap((op) => (op.op === 'column.add' ? [op.column.name] : [])),
    fkId: fk.id,
  };
}

/** One end of a foreign key being made: a column, or a table as a whole. */
export interface JoinEnd {
  table: string;
  column: string | null;
}

export type Join =
  | ({ ok: true } & NewReference)
  | { ok: false; problem: Problem | null; exists: boolean };

const NOT = { ok: false, problem: null, exists: false } as const;

const isColumn = (x: JoinEnd): x is LineEnd => x.column !== null;

/** Whether a foreign key can point at a column: it is in the primary key or a UNIQUE one. */
export const isKey = ({ tables }: ViewSchema, { table, column }: JoinEnd) => {
  const x = tables.find((y) => y.name === table);
  return x !== undefined && column !== null && keysOf(x).some((k) => k.columns.includes(column));
};

const keysOf = (x: ViewTable) => [
  ...(x.primaryKey ? [x.primaryKey] : []),
  ...x.keys.filter((k) => k.kind === 'unique'),
];

/**
 * The foreign key that two things joined on the diagram stand for, if there
 * can be one. Two columns are joined as they are. A key brought to a table
 * makes a column for it there; a table that starts a line gets one.
 */
export function joinOf(view: ViewSchema, from: JoinEnd, to: JoinEnd, single: boolean): Join {
  if (isColumn(from) && isColumn(to)) return joinColumns(view, from, to, single);
  // Back where it came from: given up.
  if (isColumn(from) && from.table === to.table) return NOT;
  if (isColumn(from) && !isKey(view, from)) {
    const parent = view.tables.find((x) => x.name === to.table);
    const key = parent && keysOf(parent)[0]?.columns[0];
    return key ? joinColumns(view, from, { ...to, column: key }, single) : noKey(to.table);
  }
  const [child, parent] = isColumn(from) ? [to, from] : [from, to];
  const by = isKey(view, parent) ? parent.column : null;
  const r = referenceTo(view.tables, child.table, parent.table, by);
  if (!r) return noKey(parent.table);
  const problem = problemOf(sourceAround(view, [child.table, parent.table]), opsOf(r));
  return problem ? { ...NOT, problem } : { ok: true, ...r };
}

const noKey = (table: string): Join => ({ ...NOT, problem: { code: 'no-key', params: { table } } });

function joinColumns(view: ViewSchema, from: LineEnd, to: LineEnd, single: boolean): Join {
  const r = inferForeignKey(view.tables, from, to, single);
  if (!r.ok) return { ...NOT, exists: r.reason === 'exists' };
  const problem = foreignKeyProblem(schemaOf(view), r.table, r.fk);
  return problem ? { ...NOT, problem } : { ...r, columns: [] };
}

/** The columns that a foreign key being made can end at, by table. */
export function possibleEnds(view: ViewSchema, from: JoinEnd): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const table of view.tables) {
    const ends = table.columns
      .map((c) => ({ table: table.name, column: c.name }))
      .filter((to) =>
        isColumn(from)
          ? joinColumns(view, from, to, false).ok || joinColumns(view, from, to, true).ok
          : keysOf(table).length > 0,
      );
    if (ends.length) out.set(table.name, new Set(ends.map((to) => to.column)));
  }
  return out;
}

/** The reason in full, with MySQL's error number. */
export const why = (p: Problem) =>
  p.code === 'no-key' ? t('cannot.noKey', p.params) : t(`diag.${p.code}`, p.params);

/** The reason in short, for a label beside the pointer. */
export function whyShort(p: Problem): string {
  if (p.code === 'fk-type-mismatch')
    return /^(charset|collation)$/.test(String(p.params.reason))
      ? t('cannot.collation')
      : t('cannot.type', p.params);
  if (p.code === 'fk-target-not-indexed') return t('cannot.key', p.params);
  return why(p);
}
