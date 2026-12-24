// Comments between the user and the coding agent, pinned to a place of the
// schema, and suggested edits: operations that are not in the file yet. Both
// are threads, so an edit can be talked about before it is applied.

import { diffLines } from './linediff';
import type { Schema } from './model';
import { type Op, OpError, type OpErrorCode } from './ops';
import { applyPossible } from './refusals';
import type { SelectionSpot } from './selection';
import { type Place, type Thing, thingFrom, thingLabel, thingSpot } from './things';

export type Author = 'user' | 'agent';

/** What a thread is about. */
export interface ThreadSpot {
  /** Several: an area drawn around them. None: a place of the diagram, or the whole schema. */
  things: Thing[];
  place: Place | null;
}

export const WHOLE: ThreadSpot = { things: [], place: null };

/** A spot as it came in a request or from the file of comments; null when it is none. */
export function spotFrom(v: unknown): ThreadSpot | null {
  const { things, place } = (v ?? {}) as { things?: unknown; place?: Partial<Place> | null };
  if (!Array.isArray(things)) return null;
  const known = things.map(thingFrom).filter((x) => x !== null);
  if (known.length < things.length) return null;
  if (!place) return { things: known, place: null };
  const { x, y, near } = place;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Array.isArray(near)) return null;
  return {
    things: known,
    place: { x: Number(x), y: Number(y), near: near.filter((n) => typeof n === 'string') },
  };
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
  /** In the chat: what was chosen on the diagram when the user wrote it. */
  about?: ThreadSpot;
}

export interface Thread {
  id: number;
  /**
   * The conversation in the sidebar, not a comment: it has no pin, and `spot` is
   * what its latest message is about. Only the user ends it.
   */
  chat?: boolean;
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
  blocked: {
    code: OpErrorCode;
    message: string;
    params: Record<string, string | number>;
  } | null;
}

const lower = (s: string) => s.toLowerCase();

export function viewThread(source: string, t: Thread): ViewThread {
  if (!t.ops || t.closed) return { ...t, diff: t.record ?? null, blocked: null };
  try {
    return { ...t, diff: diffLines(source, applyPossible(source, t.ops)), blocked: null };
  } catch (e) {
    const blocked =
      e instanceof OpError
        ? { code: e.code, message: e.message, params: e.params }
        : { code: 'invalid' as const, message: String(e), params: {} };
    return { ...t, diff: null, blocked };
  }
}

/** The spot after `ops` renamed tables or columns. */
export function followRenames(spot: ThreadSpot, ops: Op[]): ThreadSpot {
  let { things, place } = spot;
  for (const op of ops) {
    if (op.op === 'table.rename') {
      const to = (name: string) => (lower(name) === lower(op.table) ? op.to : name);
      things = things.map((x) => ({
        ...x,
        table: to(x.table),
        ...(x.kind === 'fk' && { refTable: to(x.refTable) }),
      }));
      place = place && { ...place, near: place.near.map(to) };
    } else if (op.op === 'column.update' && op.set.name) {
      const name = op.set.name;
      const to = (c: string) => (lower(c) === lower(op.column) ? name : c);
      things = things.map((x) => {
        if (lower(x.table) !== lower(op.table)) return x;
        if (x.kind === 'column') return { ...x, column: to(x.column) };
        if (x.kind === 'warning') return { ...x, column: x.column && to(x.column) };
        return x.kind === 'fk' || x.kind === 'key' ? { ...x, columns: x.columns.map(to) } : x;
      });
    }
  }
  return { things, place };
}

/** What an edit is about, so its suggestion is pinned there. */
export function spotOfOps(ops: Op[]): ThreadSpot {
  const op = ops[0];
  if (!op || op.op === 'table.add') return WHOLE;
  const { table } = op;
  const thing: Thing =
    op.op === 'column.update' || op.op === 'column.delete'
      ? { kind: 'column', table, column: op.column, part: null }
      : { kind: 'table', table, part: null };
  return { things: [thing], place: null };
}

/** A thread and its place, as an agent is told about it. */
export interface ThreadAnswer {
  thread: ViewThread;
  /** What it is about, as it is in the file now; without what is gone from it. */
  spots: SelectionSpot[];
  /** The schema file, as an absolute path. */
  file: string;
}

const quote = (s: string) => (/^[\w./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

/** The things a thread is about that are still in the file. */
export function threadSpots(schema: Schema, spot: ThreadSpot): SelectionSpot[] {
  return spot.things.map((x) => thingSpot(schema, x)).filter((x) => x !== null);
}

const lineText = ([a, b]: [number, number]) => (a === b ? `line ${a}` : `lines ${a}-${b}`);

/** Of a chat, this many of the latest messages are told each time. */
const CHAT_TOLD = 12;

/** More lines than this are not quoted: the agent has the file. */
const MOST_LINES = 200;

/** The lines of all of them, each once, in the order of the file. */
function excerpt(spots: SelectionSpot[]): string {
  const out: string[] = [];
  let last = 0;
  const inOrder = [...spots].sort((a, b) => a.lines[0] - b.lines[0] || b.lines[1] - a.lines[1]);
  for (const { lines, text } of inOrder) {
    if (lines[1] <= last) continue;
    if (last > 0 && lines[0] > last + 1) out.push('…');
    out.push(...text.split('\n').slice(Math.max(0, last + 1 - lines[0])));
    last = lines[1];
  }
  return out.length > MOST_LINES ? '' : out.join('\n');
}

/** Where a thread is: ` line 36 (column status of table loans)`, or a list for an area. */
function describePlace(spot: ThreadSpot, spots: SelectionSpot[]): string[] {
  const [only] = spot.things;
  if (!only) {
    const near = spot.place?.near.length ? `, near ${spot.place.near.join(' and ')}` : '';
    return [spot.place ? ` (an empty place of the diagram${near})` : ' (the whole schema)'];
  }
  if (spot.things.length === 1) {
    const [at] = spots;
    if (!at) return [` (${thingLabel(only)}; no longer in the file)`];
    return [` ${lineText(at.lines)} (${at.label})`];
  }
  const gone = spot.things.length - spots.length;
  return [
    `, ${spot.things.length} things in an area of the diagram:`,
    ...spots.map((x) => `- ${lineText(x.lines)}: ${x.label}`),
    ...(gone > 0 ? [`- ${gone} no longer in the file`] : []),
  ];
}

/** What the agent is told, with the file's path as the session sees it. */
export function describeThreads(answers: ThreadAnswer[], path: (file: string) => string): string {
  if (answers.length === 0) return '';
  const out: string[] = [];
  for (const { thread: t, spots, file } of answers) {
    const p = path(file);
    const [first, ...list] = describePlace(t.spot, spots);
    const what = t.chat ? 'Chat' : t.ops ? 'Suggested edit' : 'Comment';
    out.push(`${what} ${t.id} in DBdialog: ${p}${first}`, ...list);
    if (t.ops) {
      if (t.blocked) out.push(`It no longer applies to the file: ${t.blocked.message}`);
      else {
        const who =
          t.messages[0]?.by === 'agent' ? 'You made this edit' : 'The user made this edit';
        out.push(`${who} on the diagram; it is NOT in the file yet:`, '```diff');
        for (const d of t.diff ?? []) out.push(`${d.sign}${d.text}`);
        out.push('```');
      }
    } else {
      const sql = excerpt(spots);
      if (sql) out.push('```sql', sql, '```');
    }
    for (const m of t.chat ? t.messages.slice(-CHAT_TOLD) : t.messages) {
      if (m.by === 'user' && !m.send) continue; // A note the user kept to themselves.
      if (m.text) out.push(`${m.by === 'user' ? 'User' : 'You'}: ${m.text}`);
    }
    const cmd = `npx dbdialog comments ${quote(p)}`;
    out.push(
      t.chat
        ? `→ Do what the last message asks, then answer in the chat, which stays open: ${cmd} reply ${t.id} "…"`
        : t.ops
          ? `→ Check it. If it is sound: ${cmd} apply ${t.id}   Otherwise say why: ${cmd} reply ${t.id} "…"`
          : `→ When done: ${cmd} resolve ${t.id} "what you did"   To ask or answer: ${cmd} reply ${t.id} "…"`,
      '',
    );
  }
  return `${out.join('\n')}\n`;
}
