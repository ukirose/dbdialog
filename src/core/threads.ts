// Comments between the user and the coding agent, pinned to a place of the
// schema, and suggested edits: operations that are not in the file yet. Both
// are threads, so an edit can be talked about before it is applied.

import { diffLines } from './linediff';
import type { Schema } from './model';
import { applyOps, type Op, OpError, type OpErrorCode } from './ops';
import { type SelectionSpot, selectionSpot } from './selection';

export type Author = 'user' | 'agent';

/** What a thread is about: the whole schema (table null), a table, a column or a foreign key. */
export interface ThreadSpot {
  table: string | null;
  column: string | null;
  /** A foreign key, by what it says: its id changes when others come and go. */
  fk: { columns: string[]; refTable: string } | null;
}

export interface ThreadMessage {
  by: Author;
  /** Empty for a suggested edit without a word about it. */
  text: string;
  at: number;
  /** The user's messages: whether the agent gets it. False: a note to oneself. */
  send: boolean;
  /** Whether an agent has got it. */
  delivered: boolean;
}

export interface Thread {
  id: number;
  spot: ThreadSpot;
  messages: ThreadMessage[];
  /** A suggested edit; null for a comment. */
  ops: Op[] | null;
  /** Null while open. Suggestions end applied or discarded, comments resolved. */
  closed: 'resolved' | 'applied' | 'discarded' | null;
  /** A closed suggestion: the lines it changed, or would have. */
  record: DiffLine[] | null;
}

export interface DiffLine {
  sign: '-' | '+';
  /** 1-based, in the file as it is (-) or as it would be (+). */
  line: number;
  text: string;
}

/** A thread as the page and the agent get it. */
export interface ViewThread extends Thread {
  /** What a suggestion would change in the file as it is now; once closed, what it did. */
  diff: DiffLine[] | null;
  /** Why a suggestion cannot be applied to the file as it is now. */
  blocked: { code: OpErrorCode; message: string } | null;
}

const lower = (s: string) => s.toLowerCase();

export function viewThread(source: string, t: Thread): ViewThread {
  if (!t.ops || t.closed) return { ...t, diff: t.record ?? null, blocked: null };
  try {
    return { ...t, diff: diffLines(source, applyOps(source, t.ops)), blocked: null };
  } catch (e) {
    const blocked =
      e instanceof OpError
        ? { code: e.code, message: e.message }
        : { code: 'invalid' as const, message: String(e) };
    return { ...t, diff: null, blocked };
  }
}

/** The place in the file a thread is about; null for the whole schema, or when it is gone. */
export function threadSpot(schema: Schema, spot: ThreadSpot): SelectionSpot | null {
  if (!spot.table) return null;
  const same = (a: string[], b: string[]) =>
    a.length === b.length && a.every((x, i) => lower(x) === lower(b[i] ?? ''));
  const fk = spot.fk;
  const found =
    fk &&
    schema.tables
      .find((t) => t.name === spot.table)
      ?.foreignKeys.find(
        (f) =>
          lower(f.ref.table.name) === lower(fk.refTable) &&
          same(
            f.columns.parts.map((p) => p.column ?? ''),
            fk.columns,
          ),
      );
  return selectionSpot(schema, {
    table: spot.table,
    column: spot.column,
    fkId: found ? found.id : null,
  });
}

/** Where a thread is, in words, whether or not it is still in the file. */
export function spotLabel(spot: ThreadSpot): string {
  if (!spot.table) return 'the whole schema';
  if (spot.fk)
    return `foreign key (${spot.fk.columns.join(', ')}) → ${spot.fk.refTable} of table ${spot.table}`;
  return spot.column ? `column ${spot.column} of table ${spot.table}` : `table ${spot.table}`;
}

/** The spot after `ops` renamed tables or columns. */
export function followRenames(spot: ThreadSpot, ops: Op[]): ThreadSpot {
  let s = spot;
  for (const op of ops) {
    if (op.op === 'table.rename') {
      const to = (name: string) => (lower(name) === lower(op.table) ? op.to : name);
      s = {
        ...s,
        table: s.table && to(s.table),
        fk: s.fk && { ...s.fk, refTable: to(s.fk.refTable) },
      };
    } else if (op.op === 'column.update' && op.set.name && s.table) {
      if (lower(s.table) !== lower(op.table)) continue;
      const name = op.set.name;
      const to = (c: string) => (lower(c) === lower(op.column) ? name : c);
      s = {
        ...s,
        column: s.column && to(s.column),
        fk: s.fk && { ...s.fk, columns: s.fk.columns.map(to) },
      };
    }
  }
  return s;
}

/** What an edit is about, so its suggestion is pinned there. */
export function spotOfOps(ops: Op[]): ThreadSpot {
  const op = ops[0];
  if (!op || op.op === 'table.add') return { table: null, column: null, fk: null };
  const column = op.op === 'column.update' || op.op === 'column.delete' ? op.column : null;
  return { table: op.table, column, fk: null };
}

/** A thread and its place, as an agent is told about it. */
export interface ThreadAnswer {
  thread: ViewThread;
  spot: SelectionSpot | null;
  /** The schema file, as an absolute path. */
  file: string;
}

const quote = (s: string) => (/^[\w./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

/** What the agent is told, with the file's path as the session sees it. */
export function describeThreads(answers: ThreadAnswer[], path: (file: string) => string): string {
  if (answers.length === 0) return '';
  const out: string[] = [];
  for (const { thread: t, spot, file } of answers) {
    const p = path(file);
    const lines = spot
      ? ` line${spot.lines[0] === spot.lines[1] ? ` ${spot.lines[0]}` : `s ${spot.lines[0]}-${spot.lines[1]}`}`
      : '';
    const gone = t.spot.table && !spot ? '; no longer in the file' : '';
    const what = t.ops ? 'Suggested edit' : 'Comment';
    out.push(
      `${what} ${t.id} in DBdialog: ${p}${lines} (${spot?.label ?? spotLabel(t.spot)}${gone})`,
    );
    if (t.ops) {
      if (t.blocked) out.push(`It no longer applies to the file: ${t.blocked.message}`);
      else {
        const who =
          t.messages[0]?.by === 'agent' ? 'You made this edit' : 'The user made this edit';
        out.push(`${who} on the diagram; it is NOT in the file yet:`, '```diff');
        for (const d of t.diff ?? []) out.push(`${d.sign}${d.text}`);
        out.push('```');
      }
    } else if (spot) out.push('```sql', spot.text, '```');
    for (const m of t.messages) {
      if (m.by === 'user' && !m.send) continue; // A note the user kept to themselves.
      if (m.text) out.push(`${m.by === 'user' ? 'User' : 'You'}: ${m.text}`);
    }
    const cmd = `npx dbdialog comments ${quote(p)}`;
    out.push(
      t.ops
        ? `→ Check it. If it is sound: ${cmd} apply ${t.id}   Otherwise say why: ${cmd} reply ${t.id} "…"`
        : `→ When done: ${cmd} resolve ${t.id} "what you did"   To ask or answer: ${cmd} reply ${t.id} "…"`,
      '',
    );
  }
  return `${out.join('\n')}\n`;
}
