// The comments and suggested edits of a schema, kept next to it in
// <schema>.comments.json until they are cleared; without any, there is no file.

import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import {
  type Author,
  followRenames,
  type Op,
  OpError,
  type Thread,
  type ThreadSpot,
} from '../core/index';

export class ThreadStore {
  private threads: Thread[] = [];
  private next = 1;

  constructor(readonly path: string) {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as { threads?: Thread[] };
      if (Array.isArray(parsed.threads)) this.threads = parsed.threads.filter(isThread);
      this.next = Math.max(0, ...this.threads.map((t) => t.id)) + 1;
    } catch {
      // No comments yet.
    }
  }

  all(): Thread[] {
    return this.threads;
  }

  /** A thread by its number. `open`: refuse one that is closed. */
  find(id: number, open = false): Thread {
    const t = this.threads.find((x) => x.id === id);
    if (!t) throw new OpError('not-found', `there is no comment ${id}`);
    if (open && t.closed) throw new OpError('conflict', `${id} is already ${t.closed}`);
    return t;
  }

  add(spot: ThreadSpot, ops: Op[] | null, by: Author, text: string, send: boolean): Thread {
    const t: Thread = { id: this.next++, spot, messages: [], ops, closed: null };
    this.threads.push(t);
    this.say(t, by, text, send);
    return t;
  }

  /** Adds a message. A word from the user opens a closed comment again. */
  say(t: Thread, by: Author, text: string, send: boolean): void {
    t.messages.push({ by, text, at: Date.now(), send, delivered: false });
    if (by === 'user' && t.closed === 'resolved') t.closed = null;
    this.write();
  }

  close(t: Thread, how: NonNullable<Thread['closed']>): void {
    t.closed = how;
    this.write();
  }

  /** Forgets every closed thread. */
  clearClosed(): void {
    this.threads = this.threads.filter((t) => !t.closed);
    this.write();
  }

  /** Marks what the user sent as received. */
  deliver(threads: Thread[]): void {
    for (const t of threads) for (const m of t.messages) if (m.send) m.delivered = true;
    if (threads.length) this.write();
  }

  /** Keeps threads at their table or column when `ops` rename it. */
  follow(ops: Op[]): void {
    let changed = false;
    for (const t of this.threads) {
      const spot = followRenames(t.spot, ops);
      if (JSON.stringify(spot) === JSON.stringify(t.spot)) continue;
      t.spot = spot;
      changed = true;
    }
    if (changed) this.write();
  }

  private write(): void {
    if (this.threads.length === 0) rmSync(this.path, { force: true });
    else
      writeFileSync(
        this.path,
        `${JSON.stringify({ version: 1, threads: this.threads }, null, 2)}\n`,
      );
  }
}

/** Whether a stored thread has the shape the page needs (the file can be edited by hand). */
function isThread(t: unknown): t is Thread {
  const x = t as Partial<Thread> | null;
  return (
    !!x &&
    Number.isInteger(x.id) &&
    !!x.spot &&
    typeof x.spot === 'object' &&
    Array.isArray(x.messages) &&
    x.messages.length > 0 &&
    (x.ops === null || Array.isArray(x.ops))
  );
}
