// The comments and suggested edits of a schema. They are between the user and
// the agent on this machine, so they are kept here (~/.dbdialog/comments/) and
// not in the repository: what came with a clone, or from a colleague, would
// reach the agent as the user's own words. Every DBdialog showing the schema
// shares the file; a change starts from what is on disk, as an edit of the
// schema does.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  type Author,
  type DiffLine,
  followRenames,
  type Op,
  OpError,
  spotFrom,
  type Thread,
  type ThreadSpot,
} from '../core/index';
import { home } from './registry';
import { watchFile } from './watch';

/** Where the comments of a schema (an absolute path) are kept. */
export function commentsPath(schema: string): string {
  const id = createHash('sha256').update(schema).digest('hex').slice(0, 12);
  return join(home(), 'comments', `${basename(schema)}-${id}.json`);
}

export class ThreadStore {
  readonly path: string;
  private threads: Thread[] = [];
  /** Numbers are never used twice, so one the agent remembers cannot mean another comment. */
  private next = 1;
  /** The file as this store last read or wrote it; null: there is none. */
  private text: string | null = null;
  /** Another DBdialog has changed it since news() was last asked. */
  private changed = false;

  constructor(private readonly schema: string) {
    this.path = commentsPath(schema);
    this.reload();
  }

  all(): Thread[] {
    return this.threads;
  }

  /** Reads the file again: another DBdialog may have changed it. */
  reload(): void {
    let text: string | null = null;
    try {
      text = readFileSync(this.path, 'utf8');
    } catch {
      // No comments yet.
    }
    if (text === this.text) return;
    this.text = text;
    this.parse();
    this.changed = true;
  }

  /** Whether another DBdialog has written since the last call, whoever read it first. */
  news(): boolean {
    this.reload();
    const was = this.changed;
    this.changed = false;
    return was;
  }

  /** Calls back when the file may have changed; returns the way to stop. */
  watch(onChange: () => void): () => void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      return watchFile(this.path, onChange);
    } catch {
      return () => {}; // What others write still shows with the next comment written here.
    }
  }

  /** A thread by its number. `open`: refuse one that is closed. */
  find(id: number, open = false): Thread {
    this.reload();
    const t = this.threads.find((x) => x.id === id);
    if (!t) throw new OpError('not-found', `there is no comment ${id}`);
    if (open && t.closed) throw new OpError('conflict', `${id} is already ${t.closed}`);
    return t;
  }

  add(spot: ThreadSpot, ops: Op[] | null, by: Author, text: string, send: boolean): void {
    this.reload();
    const t: Thread = { id: this.next++, spot, messages: [], ops, closed: null, record: null };
    this.threads.push(t);
    this.say(t, by, text, send);
  }

  /** A message of the user in the chat, which starts with the first one. */
  chat(spot: ThreadSpot, text: string): void {
    this.reload();
    let t = this.threads.findLast((x) => x.chat && !x.closed);
    if (!t) {
      const id = this.next++;
      t = { id, chat: true, spot, messages: [], ops: null, closed: null, record: null };
      this.threads.push(t);
    }
    t.spot = spot;
    t.messages.push({
      by: 'user',
      text,
      at: Date.now(),
      send: true,
      delivered: false,
      about: spot,
    });
    this.write();
  }

  /** Adds a message. A word from the user opens a resolved comment again. */
  say(t: Thread, by: Author, text: string, send: boolean): void {
    t.messages.push({ by, text, at: Date.now(), send, delivered: false });
    if (by === 'user' && t.closed === 'resolved') t.closed = null;
    this.write();
  }

  /** `record`: the lines a suggestion changed, or would have. */
  close(t: Thread, how: NonNullable<Thread['closed']>, record: DiffLine[] | null): void {
    t.closed = how;
    t.record = record;
    this.write();
  }

  /** Opens a suggestion again whose edit was taken back, or closes it with its edit again. */
  setApplied(id: number, record: DiffLine[] | null): void {
    this.reload();
    const t = this.threads.find((x) => x.id === id);
    if (!t) return;
    t.closed = record ? 'applied' : null;
    t.record = record;
    this.tryWrite();
  }

  /** Forgets every closed thread. */
  clearClosed(): void {
    this.reload();
    this.threads = this.threads.filter((t) => !t.closed);
    this.write();
  }

  /** Marks what the user sent as received. */
  deliver(threads: Thread[]): void {
    for (const t of threads) for (const m of t.messages) if (m.send) m.delivered = true;
    this.tryWrite();
  }

  /** Keeps threads at their table or column when `ops` rename it. */
  follow(ops: Op[]): void {
    this.reload();
    let moved = false;
    for (const t of this.threads) {
      const spot = followRenames(t.spot, ops);
      if (JSON.stringify(spot) === JSON.stringify(t.spot)) continue;
      t.spot = spot;
      moved = true;
    }
    if (moved) this.tryWrite();
  }

  private parse(): void {
    let kept: { next?: unknown; threads?: unknown } = {};
    try {
      kept = (JSON.parse(this.text ?? 'null') ?? {}) as typeof kept;
    } catch {
      // Not written by us.
    }
    this.threads = Array.isArray(kept.threads) ? kept.threads.filter(isThread) : [];
    const next = Number.isInteger(kept.next) ? (kept.next as number) : 1;
    this.next = Math.max(this.next, next, ...this.threads.map((t) => t.id + 1));
  }

  private write(): void {
    const body = { version: 1, schema: this.schema, next: this.next, threads: this.threads };
    const text = `${JSON.stringify(body, null, 2)}\n`;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      // All of it at once: another DBdialog may be reading it.
      const part = `${this.path}.${process.pid}`;
      writeFileSync(part, text);
      renameSync(part, this.path);
      this.text = text;
    } catch (e) {
      this.parse(); // Not saved, so not shown either: back to what the file holds.
      throw e;
    }
  }

  /** For what goes along with something else that is done already, and must not undo it. */
  private tryWrite(): void {
    try {
      this.write();
    } catch {
      // The comment stays as it was: at its old name, or not marked as received.
    }
  }
}

/** Whether a stored thread has the shape the page needs (the file can be edited by hand). */
function isThread(t: unknown): t is Thread {
  const x = t as Partial<Thread> | null;
  return (
    !!x &&
    Number.isInteger(x.id) &&
    spotFrom(x.spot) !== null &&
    Array.isArray(x.messages) &&
    x.messages.length > 0 &&
    (x.ops === null || Array.isArray(x.ops))
  );
}
