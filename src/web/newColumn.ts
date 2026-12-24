// A foreign key whose column is not there yet: it is made with the key, named
// and typed after what it references. This is the usual way to join two tables:
// the table with the many rows gets a column for the key of the other.

import type { ColumnSpec, FkSpec, Op } from '../core/ops';
import { looksLikeReference, namedAfterOwnTable } from '../core/smells';
import type { ViewColumn, ViewTable } from '../core/view';
import { inferForeignKey } from './fkInference';

export interface NewReference {
  /** The table that gets the foreign key. */
  table: string;
  /** Its new columns; none when it has them already. */
  columns: ColumnSpec[];
  fk: FkSpec;
}

const lower = (s: string) => s.toLowerCase();
const same = (a: string, b: string) => lower(a) === lower(b);

/** The word for one row of a table: books → book, copies → copy, addresses → address. */
export function singular(name: string): string {
  const rules: [RegExp, string][] = [
    [/people$/i, 'person'],
    [/children$/i, 'child'],
    [/((?:^|_)(?:mov|cook|t|p|zomb|calor)ie)s$/i, '$1'],
    [/([^aeiou])ies$/i, '$1y'],
    [/(ss|x|z|ch|sh|[^aeo]us)es$/i, '$1'],
    [/([^sui])s$/i, '$1'],
  ];
  const rule = rules.find(([ending]) => ending.test(name));
  return rule ? name.replace(rule[0], rule[1]) : name;
}

/** What tables call a column that references `column` of `parent`; the name most use. */
function usualName(tables: ViewTable[], parent: string, column: string): string | null {
  const seen = new Map<string, number>();
  for (const x of tables)
    for (const fk of x.foreignKeys) {
      if (x.name === parent || !same(fk.refTable, parent)) continue;
      const name = fk.columns[fk.refColumns.findIndex((c) => same(c, column))];
      if (name) seen.set(name, (seen.get(name) ?? 0) + 1);
    }
  return [...seen].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** Whether the schema writes userId rather than user_id. */
function camelCase(tables: ViewTable[]): boolean {
  const names = tables.flatMap((x) => x.columns.map((c) => c.name));
  return (
    names.filter((n) => /[a-z][A-Z]/.test(n)).length > names.filter((n) => n.includes('_')).length
  );
}

function nameFor(tables: ViewTable[], child: ViewTable, parent: ViewTable, column: string): string {
  const own = child === parent;
  // tenant_id in the key of another table: it goes by that name everywhere.
  if (looksLikeReference(column) && !namedAfterOwnTable(parent.name, column) && !own) return column;
  const usual = own ? null : usualName(tables, parent.name, column);
  if (usual) return usual;
  const one = own ? 'parent' : singular(parent.name);
  // members.member_id is a name for elsewhere already.
  if (!own && lower(column).startsWith(lower(one)) && !same(column, one)) return column;
  if (/\P{ASCII}/u.test(parent.name)) return `${own ? '親' : one}${column}`;
  if (camelCase(tables)) {
    const rest = /^id$/i.test(column) ? 'Id' : `${column[0]?.toUpperCase()}${column.slice(1)}`;
    return `${one[0]?.toLowerCase()}${one.slice(1)}${rest}`;
  }
  return `${one}_${one === lower(one) ? lower(column) : column}`;
}

const specOf = (name: string, like: ViewColumn, nullable: boolean): ColumnSpec => ({
  name,
  // SERIAL also numbers its column, which only the key itself does.
  type: /^serial$/i.test(like.type.trim()) ? 'BIGINT UNSIGNED' : like.type,
  nullable,
  comment: like.comment,
});

/**
 * How `child` references `parent`: by the key that `column` of it is in, or by
 * its primary key. A column of the right name that is in no foreign key yet is
 * used; the others are new. Null when `parent` has no such key.
 */
export function referenceTo(
  tables: ViewTable[],
  child: string,
  parent: string,
  column: string | null,
): NewReference | null {
  const c = tables.find((x) => x.name === child);
  const p = tables.find((x) => x.name === parent);
  if (!c || !p) return null;
  const keys = [
    ...(p.primaryKey ? [p.primaryKey] : []),
    ...p.keys.filter((k) => k.kind === 'unique'),
  ];
  const key = column ? keys.find((k) => k.columns.some((x) => same(x, column))) : keys[0];
  if (!key) return null;

  const inKey = (name: string) =>
    c.foreignKeys.some((fk) => fk.origin === 'table' && fk.columns.some((x) => same(x, name)));
  const columns: ColumnSpec[] = [];
  const names = key.columns.map((ref) => {
    const like = p.columns.find((x) => same(x.name, ref));
    const name = nameFor(tables, c, p, ref);
    const there = c.columns.find((x) => same(x.name, name));
    // One of several columns of the key, such as tenant_id, is shared with other keys.
    if (there && (!inKey(there.name) || key.columns.length > 1)) return there.name;
    const has = (n: string) => c.columns.some((x) => same(x.name, n));
    let free = name;
    for (let i = 2; has(free); i++) free = `${name}${i}`;
    // The row at the top of a tree has no parent.
    if (like) columns.push(specOf(free, like, c === p));
    return free;
  });

  const fk: FkSpec = {
    name: null,
    columns: names,
    refTable: p.name,
    refColumns: [...key.columns],
    onDelete: null,
    onUpdate: null,
  };
  const [name, ref] = [names[0], key.columns[0]];
  if (names.length === 1 && name && ref) {
    // As for a line between two columns: (tenant_id, id) rather than (id), where there is a tenant_id.
    const grown = {
      ...c,
      columns: [
        ...c.columns,
        ...columns.map(
          (x) => ({ ...p.columns.find((y) => same(y.name, ref)), name: x.name }) as ViewColumn,
        ),
      ],
    };
    const r = inferForeignKey(
      tables.map((x) => (x === c ? grown : x)),
      { table: c.name, column: name },
      { table: p.name, column: ref },
      false,
    );
    if (r.ok && r.table === c.name) return { table: c.name, columns, fk: r.fk };
  }
  return { table: c.name, columns, fk };
}

/** The edits that write it. */
export const opsOf = (r: NewReference): Op[] => [
  ...r.columns.map((column): Op => ({ op: 'column.add', table: r.table, column, after: null })),
  { op: 'fk.add', table: r.table, fk: r.fk },
];
