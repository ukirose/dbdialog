// Edits made on the diagram are not written when MySQL would refuse the file
// after them. What was wrong with it before is no reason: a file that has
// problems can still be edited, and mended.

import { foreignKeyRules, lint } from './lint';
import type { Diagnostic, ForeignKeyDef, Schema } from './model';
import { applyOps, type FkSpec, type Op, OpError } from './ops';
import { parseSchema } from './parser';

/** Tells the problems for which MySQL refuses the file from the others. */
function refusing(schema: Schema): (d: Diagnostic) => boolean {
  // An index may come with a statement that the diagram does not read.
  const altered = new Set(
    schema.diagnostics
      .filter((d) => d.code === 'statement-not-modeled')
      .map((d) => String(d.params.table).toLowerCase()),
  );
  return (d) =>
    d.severity === 'error' ||
    (d.code === 'fk-target-not-indexed' && !altered.has(String(d.params.refTable).toLowerCase()));
}

const same = (a: Diagnostic, b: Diagnostic) =>
  a.code === b.code && JSON.stringify(a.params) === JSON.stringify(b.params);

/** A problem that `after` has and `before` had not: there are more of its kind now. */
export function newProblem(before: Schema, after: Schema): Diagnostic | null {
  const had = lint(before).filter(refusing(before));
  const has = lint(after).filter(refusing(after));
  for (const d of has) {
    const count = (list: Diagnostic[]) => list.filter((x) => x.code === d.code).length;
    if (count(has) > count(had) && !had.some((x) => same(x, d))) return d;
  }
  return null;
}

/** Applies the edits of the diagram, and throws when MySQL would refuse what comes out. */
export function applyPossible(src: string, ops: Op[]): string {
  const text = applyOps(src, ops);
  const d = newProblem(parseSchema(src), parseSchema(text));
  if (d)
    throw new OpError('impossible', `MySQL would refuse it: ${d.code}`, {
      why: d.code,
      ...d.params,
    });
  return text;
}

const NOWHERE = { start: 0, end: 0 };

const parts = (names: string[]) => ({
  span: NOWHERE,
  parts: names.map((column) => ({
    column,
    expr: null,
    length: null,
    order: null,
    span: NOWHERE,
    nameSpan: null,
    quoted: false,
  })),
});

/** Why MySQL would refuse a foreign key of `table` that is not written yet; null: it would not. */
export function foreignKeyProblem(schema: Schema, table: string, fk: FkSpec): Diagnostic | null {
  const named = (name: string) =>
    schema.tables.find((t) => t.name.toLowerCase() === name.toLowerCase());
  const t = named(table);
  const parent = named(fk.refTable);
  if (!t || !parent) return null;
  const def: ForeignKeyDef = {
    kind: 'foreign',
    id: '',
    constraintName: null,
    indexName: null,
    columns: parts(fk.columns),
    ref: {
      table: { name: fk.refTable, span: NOWHERE, quoted: false },
      qualifier: null,
      columns: parts(fk.refColumns),
      match: null,
      onDelete: fk.onDelete ?? null,
      onDeleteSpan: null,
      onUpdate: fk.onUpdate ?? null,
      onUpdateSpan: null,
      span: NOWHERE,
    },
    span: NOWHERE,
    origin: 'table',
    column: null,
  };
  return foreignKeyRules(schema, t, def, parent).find(refusing(schema)) ?? null;
}
