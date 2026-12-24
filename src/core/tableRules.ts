// What MySQL refuses in the columns, keys and constraints of a table, besides
// the types of a foreign key (types.ts). Each rule was checked against MySQL
// 8.0.46, and scripts/verify-mysql.ts runs the cases again (test/fixtures/
// refused-cases.ts).

import { isTrivia, lex } from './lexer';
import type {
  CheckDef,
  ColumnDef,
  Diagnostic,
  ForeignKeyDef,
  KeyDef,
  Schema,
  Span,
  TableDef,
} from './model';
import { unquoteIdent } from './sqltext';
import { isType, typeInfo } from './types';

const lower = (s: string) => s.toLowerCase();

/** Columns of `t` that a CHECK mentions, lower-cased. */
function mentions(schema: Schema, c: CheckDef): Set<string> {
  const names = new Set<string>();
  for (const tok of lex(schema.source, c.exprSpan.start, c.exprSpan.end))
    if (!isTrivia(tok) && (tok.kind === 'ident' || tok.kind === 'qident'))
      names.add(lower(unquoteIdent(tok.text)));
  return names;
}

/** The engine written in the table options; InnoDB unless one is. */
function engine(schema: Schema, t: TableDef): string {
  const o = t.options.find((x) => x.name === 'ENGINE');
  const text = o ? schema.source.slice(o.span.start, o.span.end) : '';
  return lower(/(\w+)['"`]?\s*$/.exec(text)?.[1] ?? 'innodb');
}

function columnsOf(t: TableDef) {
  const inPrimary = new Set((t.primaryKey?.columns.parts ?? []).map((p) => lower(p.column ?? '')));
  return {
    column: (name: string | null) =>
      t.columns.find((c) => name !== null && lower(c.name) === lower(name)),
    notNull: (c: ColumnDef) => c.nullable?.value === false || inPrimary.has(lower(c.name)),
  };
}

export function tableRules(schema: Schema, t: TableDef): Diagnostic[] {
  const out: Diagnostic[] = [];
  const push = (code: string, params: Record<string, string>, span: Span) =>
    out.push({
      severity: 'error',
      code,
      params: { table: t.name, ...params },
      span,
      table: t.name,
    });

  const keys = [...(t.primaryKey ? [t.primaryKey] : []), ...t.keys];
  const btree = keys.filter((k) => k.kind !== 'fulltext' && k.kind !== 'spatial');
  const first = new Set(btree.map((k) => lower(k.columns.parts[0]?.column ?? '')));
  const { column, notNull } = columnsOf(t);
  const numbered = t.columns.filter((c) => c.autoIncrement);

  for (const c of t.columns) {
    const { base, family } = typeInfo(c);
    const typed = { column: c.name, type: c.type.text };
    // Error 1064.
    if (!isType(c)) push('unknown-type', typed, c.type.span);
    else if (/^(varchar|varbinary|enum|set)$/.test(base) && !c.type.text.includes('('))
      push('type-needs-length', typed, c.type.span);
    if (c.autoIncrement) {
      // Error 1063.
      if (family !== 'int' && family !== 'float')
        push('auto-increment-type', typed, c.autoIncrement);
      // Error 1075: one in a table, and the first column of a key.
      else if (engine(schema, t) === 'innodb' && (numbered[0] !== c || !first.has(lower(c.name))))
        push('auto-increment-key', { column: c.name }, c.autoIncrement);
    }
    if (c.default) {
      const value = c.default.text.replace(/^default\s+/i, '').trim();
      const empty = /^null$/i.test(value);
      const reason = c.autoIncrement
        ? 'auto-increment' // Error 1067.
        : empty && notNull(c)
          ? 'not-null' // Error 1067.
          : family === 'blob' && !empty && !value.startsWith('(')
            ? 'blob' // Error 1101; an expression in parentheses is taken.
            : null;
      if (reason) push('default-refused', { ...typed, reason }, c.default.span);
    }
  }

  for (const k of btree) keyRules(k, column, push);

  for (const fk of t.foreignKeys)
    if (fk.origin === 'table') out.push(...actionRules(schema, t, fk));
  return out;
}

/** What the columns of a foreign key keep its ON DELETE and ON UPDATE from doing. */
export function actionRules(schema: Schema, t: TableDef, fk: ForeignKeyDef): Diagnostic[] {
  const out: Diagnostic[] = [];
  const push = (code: string, params: Record<string, string>, span: Span) =>
    out.push({
      severity: 'error',
      code,
      params: { table: t.name, ...params },
      span,
      table: t.name,
    });
  const { column, notNull } = columnsOf(t);
  const { onDelete, onUpdate } = fk.ref;
  const parts = fk.columns.parts.flatMap((p) => column(p.column) ?? []);
  // Error 1830.
  if (onDelete === 'SET NULL' || onUpdate === 'SET NULL') {
    const c = parts.find(notNull);
    if (c)
      push(
        'fk-set-null',
        { column: c.name, action: onDelete === 'SET NULL' ? 'ON DELETE' : 'ON UPDATE' },
        fk.span,
      );
  }
  // Error 3823: a CHECK does not see what these actions write.
  const action =
    onDelete === 'SET NULL'
      ? 'ON DELETE SET NULL'
      : onUpdate === 'SET NULL' || onUpdate === 'CASCADE'
        ? `ON UPDATE ${onUpdate}`
        : null;
  const checked =
    action && parts.find((c) => t.checks.some((x) => mentions(schema, x).has(lower(c.name))));
  if (checked) push('fk-action-check', { column: checked.name, action }, fk.span);
  return out;
}

function keyRules(
  k: KeyDef,
  column: (name: string | null) => ColumnDef | undefined,
  push: (code: string, params: Record<string, string>, span: Span) => void,
): void {
  for (const part of k.columns.parts) {
    const c = column(part.column);
    if (!c) continue;
    const { base, family } = typeInfo(c);
    // Error 1170, and 3152 for JSON, which takes no length either.
    if (family === 'blob' && (part.length === null || base === 'json'))
      push('key-blob-column', { column: c.name, type: c.type.text }, k.span);
    if (k.kind !== 'primary') continue;
    // Error 1171.
    if (c.nullable?.value === true) push('primary-key-null', { column: c.name }, c.nullable.span);
    // Error 3106.
    if (c.generated && c.generated.storage !== 'STORED')
      push('primary-key-virtual', { column: c.name }, k.span);
  }
}

/** Error 1826 and 3822: names of foreign keys, and of CHECKs, are one of a kind in a schema. */
export function nameRules(schema: Schema): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const of of ['foreignKeys', 'checks'] as const) {
    const seen = new Set<string>();
    for (const t of schema.tables)
      for (const x of t[of]) {
        const name = x.constraintName;
        if (!name || (x.kind === 'foreign' && x.origin !== 'table')) continue;
        if (seen.has(lower(name.name)))
          out.push({
            severity: 'error',
            code: 'duplicate-constraint',
            params: { table: t.name, name: name.name },
            span: name.span,
            table: t.name,
          });
        seen.add(lower(name.name));
      }
  }
  return out;
}
