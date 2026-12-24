// Edits made on the diagram are not written when MySQL would refuse the file
// after them. What was wrong with it before is no reason: a file that has
// problems can still be edited, and mended.

import { lint } from './lint';
import type { Diagnostic, Schema } from './model';
import { applyOps, type Op, OpError } from './ops';
import { parseSchema } from './parser';

/** The problems for which MySQL refuses the file. */
function problems(schema: Schema): Diagnostic[] {
  // An index may come with a statement that the diagram does not read.
  const altered = new Set(
    schema.diagnostics
      .filter((d) => d.code === 'statement-not-modeled')
      .map((d) => String(d.params.table).toLowerCase()),
  );
  return lint(schema).filter(
    (d) =>
      d.severity === 'error' ||
      (d.code === 'fk-target-not-indexed' && !altered.has(String(d.params.refTable).toLowerCase())),
  );
}

const same = (a: Diagnostic, b: Diagnostic) =>
  a.code === b.code && JSON.stringify(a.params) === JSON.stringify(b.params);

/** A problem that `after` has and `before` had not: there are more of its kind now. */
export function newProblem(before: Schema, after: Schema): Diagnostic | null {
  const had = problems(before);
  const has = problems(after);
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
