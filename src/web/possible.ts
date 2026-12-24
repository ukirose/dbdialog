// What the diagram may offer: what MySQL refuses is dimmed, with the reason,
// before it is tried. The rules are those by which the server refuses an edit
// (core/refusals.ts).

import type { Diagnostic, Schema } from '../core/model';
import { type FkSpec, type Op, OpError } from '../core/ops';
import { parseSchema } from '../core/parser';
import { applyPossible, foreignKeyProblem } from '../core/refusals';
import type { ViewSchema } from '../core/view';
import { inferForeignKey, type LineEnd } from './fkInference';
import { t } from './i18n';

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

export type Join =
  | { ok: true; table: string; fk: FkSpec }
  | { ok: false; problem: Problem | null; exists: boolean };

/** The foreign key that two columns joined on the diagram stand for, if there can be one. */
export function joinOf(view: ViewSchema, from: LineEnd, to: LineEnd, single: boolean): Join {
  const r = inferForeignKey(view.tables, from, to, single);
  if (!r.ok) return { ok: false, problem: null, exists: r.reason === 'exists' };
  const problem = foreignKeyProblem(schemaOf(view), r.table, r.fk);
  return problem ? { ok: false, problem, exists: false } : r;
}

/** The columns that can be joined to one, by table. */
export function possibleEnds(view: ViewSchema, from: LineEnd): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const table of view.tables) {
    const ends = table.columns
      .map((c) => ({ table: table.name, column: c.name }))
      .filter((to) => joinOf(view, from, to, false).ok || joinOf(view, from, to, true).ok);
    if (ends.length) out.set(table.name, new Set(ends.map((to) => to.column)));
  }
  return out;
}

/** The reason in full, with MySQL's error number. */
export const why = (p: Problem) => t(`diag.${p.code}`, p.params);

/** The reason in short, for a label beside the pointer. */
export function whyShort(p: Problem): string {
  if (p.code === 'fk-type-mismatch')
    return /^(charset|collation)$/.test(String(p.params.reason))
      ? t('cannot.collation')
      : t('cannot.type', p.params);
  if (p.code === 'fk-target-not-indexed') return t('cannot.key', p.params);
  return why(p);
}
