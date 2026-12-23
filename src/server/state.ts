// The schema file as the server sees it: its text, the parsed view, and the
// box positions. Edits are applied one at a time to the latest text on disk.
// It also keeps what the user selected on the diagram, for `dbdialog hook`.

import { readFileSync, writeFileSync } from 'node:fs';
import {
  type Author,
  applyOps,
  type LayoutRoute,
  type Notation,
  type Op,
  OpError,
  parseSchema,
  type Schema,
  type Selection,
  type SelectionSpot,
  type ServerState,
  selectionSpot,
  spotOfOps,
  type Thread,
  type ThreadAnswer,
  type ThreadSpot,
  threadSpot,
  toView,
  type ViewSchema,
  type ViewThread,
  viewThread,
} from '../core/index';
import { type LayoutInput, LayoutStore } from './layout';
import { ThreadStore } from './threads';

export type State = ServerState;

export type Listener = (state: State) => void;

/** A selection as `dbdialog hook` gets it: where it is, in which file, and when it was made. */
export type SelectionAnswer = SelectionSpot & { file: string; at: number };

/** How long after an agent stopped waiting it still counts as waiting: it asks again at once. */
const LISTENING_GRACE_MS = 3000;

export class SchemaFile {
  private text = '';
  private version = 0;
  private schema: Schema;
  private view: ViewSchema;
  private missing = false;
  private readonly listeners = new Set<Listener>();
  readonly layout: LayoutStore;
  private selection: { sel: Selection; seq: number; at: number } | null = null;
  private selectionSeq = 0;
  /** Session id → the selection it was last told about. */
  private readonly told = new Map<string, number>();
  readonly threads: ThreadStore;
  /** Agent session → thread id → how many of its messages the session has got. */
  private readonly toldThreads = new Map<string, Map<number, number>>();
  /** Agents waiting for a comment. */
  private readonly waiting = new Set<() => void>();
  private listening = false;
  /** `dbdialog hook` has asked: it will with the user's next message too. */
  private hooked = false;
  private listeningTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly path: string,
    readonly displayName: string,
    readonly ui: State['ui'] = { lang: 'en' },
  ) {
    this.layout = new LayoutStore(`${path}.layout.json`);
    this.threads = new ThreadStore(path);
    this.schema = parseSchema('');
    this.view = toView(this.schema, displayName, 0);
    this.reload();
  }

  /** What the diagram has selected now; null when nothing is. */
  select(sel: Selection | null): void {
    this.selectionSeq++;
    this.selection = sel ? { sel, seq: this.selectionSeq, at: Date.now() } : null;
  }

  /**
   * The selection, once per agent session: a session that was told about it
   * gets null until something else is selected. Lines are read from the file
   * as it is now, so they are right even after edits. Only the hook asks this.
   */
  takeSelection(session: string): SelectionAnswer | null {
    if (!this.hooked) {
      this.hooked = true;
      this.emit();
    }
    const s = this.selection;
    if (!s || (this.told.get(session) ?? 0) >= s.seq) return null;
    this.told.set(session, s.seq);
    const spot = selectionSpot(this.schema, s.sel);
    return spot ? { ...spot, file: this.path, at: s.at } : null;
  }

  state(): State {
    return {
      schema: this.view,
      layout: this.layout.get(),
      missing: this.missing,
      threads: this.threads.all().map((t) => this.viewOf(t)),
      agent: this.listening ? 'waiting' : this.hooked ? 'hook' : 'none',
      ui: this.ui,
    };
  }

  /** Threads as last shown: a suggestion's diff is computed again only for a new text. */
  private readonly views = new WeakMap<Thread, { version: number; view: ViewThread }>();

  private viewOf(t: Thread): ViewThread {
    const had = this.views.get(t);
    if (had && had.version === this.version && had.view.closed === t.closed)
      return { ...t, diff: had.view.diff, blocked: had.view.blocked };
    const view = viewThread(this.text, t);
    this.views.set(t, { version: this.version, view });
    return view;
  }

  /** A comment, or with `ops` a suggested edit: checked against the file, not written to it. */
  comment(
    spot: ThreadSpot | null,
    ops: Op[] | null,
    by: Author,
    text: string,
    send: boolean,
  ): State {
    if (ops) applyOps(this.current(), ops);
    this.threads.add(spot ?? spotOfOps(ops ?? []), ops, by, text, send);
    return this.commented();
  }

  reply(id: number, by: Author, text: string, send: boolean): State {
    const t = this.threads.find(id);
    if (t.closed === 'applied' || t.closed === 'discarded') this.threads.find(id, true);
    this.threads.say(t, by, text, send);
    return this.commented();
  }

  /** Closes a comment, or discards a suggestion, with a last word if there is one. */
  resolve(id: number, by: Author, text: string): State {
    const t = this.threads.find(id, true);
    const { diff } = this.viewOf(t);
    if (text) this.threads.say(t, by, text, false);
    this.threads.close(t, t.ops ? 'discarded' : 'resolved', diff);
    return this.commented();
  }

  /** Writes a suggested edit to the file. */
  applySuggestion(id: number): State {
    const t = this.threads.find(id, true);
    if (!t.ops) throw new OpError('invalid', `${id} is a comment, not a suggested edit`);
    const { diff } = this.viewOf(t);
    this.write(t.ops);
    this.threads.close(this.threads.find(id), 'applied', diff);
    return this.commented();
  }

  clearClosed(): State {
    this.threads.clearClosed();
    return this.commented();
  }

  /** Shows, and hands to an agent that waits, what another DBdialog of the schema wrote. */
  watchThreads(): () => void {
    return this.threads.watch(() => {
      if (this.threads.news()) this.commented();
    });
  }

  private commented(): State {
    for (const wake of [...this.waiting]) wake();
    this.emit();
    return this.state();
  }

  /**
   * The open threads with something the user sent that this agent session has
   * not got. `all`: every open thread the user sent, got or not.
   */
  takeThreads(session: string, all = false): ThreadAnswer[] {
    this.threads.reload();
    const told = this.toldThreads.get(session) ?? new Map<number, number>();
    const fresh = this.threads
      .all()
      .filter(
        (t) =>
          !t.closed &&
          t.messages.some(
            (m, i) => m.by === 'user' && m.send && (all || i >= (told.get(t.id) ?? 0)),
          ),
      );
    if (fresh.length === 0) return [];
    for (const t of fresh) told.set(t.id, t.messages.length);
    this.toldThreads.set(session, told);
    this.threads.deliver(fresh);
    this.emit();
    return fresh.map((t) => ({
      thread: this.viewOf(t),
      spot: threadSpot(this.schema, t.spot),
      file: this.path,
    }));
  }

  /** As takeThreads, but waits up to `ms` for something to come. Aborting takes nothing. */
  waitThreads(session: string, ms: number, signal: AbortSignal): Promise<ThreadAnswer[]> {
    const now = this.takeThreads(session);
    if (now.length > 0 || signal.aborted) return Promise.resolve(now);
    return new Promise((done) => {
      const finish = (answers: ThreadAnswer[]) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', giveUp);
        this.waiting.delete(wake);
        this.updateListening(answers.length > 0);
        done(answers);
      };
      const wake = () => {
        const answers = this.takeThreads(session);
        if (answers.length > 0) finish(answers);
      };
      const giveUp = () => finish([]);
      const timer = setTimeout(giveUp, ms);
      signal.addEventListener('abort', giveUp);
      this.waiting.add(wake);
      this.updateListening(false);
    });
  }

  /** Tells the page when agents start or stop waiting; one that got something stops at once. */
  private updateListening(got: boolean): void {
    clearTimeout(this.listeningTimer);
    const set = (on: boolean) => {
      if (on === this.listening) return;
      this.listening = on;
      this.emit();
    };
    if (this.waiting.size > 0) set(true);
    else if (got) set(false);
    else {
      this.listeningTimer = setTimeout(() => set(false), LISTENING_GRACE_MS);
      this.listeningTimer.unref();
    }
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    const s = this.state();
    for (const fn of this.listeners) fn(s);
  }

  private read(): string | null {
    try {
      return readFileSync(this.path, 'utf8');
    } catch {
      return null;
    }
  }

  private setText(text: string): void {
    const before = this.view.tables.map((t) => t.name);
    this.text = text;
    this.version++;
    this.schema = parseSchema(text);
    this.view = toView(this.schema, this.displayName, this.version);
    const after = this.view.tables.map((t) => t.name);
    // A table renamed in the file (by an agent or an editor) keeps its box position and comments.
    const gone = before.filter((n) => !after.includes(n));
    const added = after.filter((n) => !before.includes(n));
    const [table, to] = [gone[0], added[0]];
    if (gone.length === 1 && added.length === 1 && table && to) {
      this.layout.rename(table, to);
      this.threads.follow([{ op: 'table.rename', table, to }]);
    }
  }

  /** Re-reads the file; returns true when something changed. */
  reload(): boolean {
    const text = this.read();
    if (text === null) {
      if (this.missing) return false;
      this.missing = true;
      this.emit();
      return true;
    }
    if (!this.missing && text === this.text && this.version > 0) return false;
    this.missing = false;
    this.setText(text);
    this.emit();
    return true;
  }

  /** Applies edits from the diagram to the file. Throws OpError when refused. */
  apply(ops: Op[]): State {
    this.write(ops);
    this.emit();
    return this.state();
  }

  /** The file as it is on disk now. */
  private current(): string {
    const text = this.read();
    if (text === null) throw new OpError('not-found', 'the schema file is missing');
    return text;
  }

  private write(ops: Op[]): void {
    const current = this.current();
    const next = applyOps(current, ops);
    if (next !== current) writeFileSync(this.path, next);
    for (const op of ops) {
      if (op.op === 'table.rename') this.layout.rename(op.table, op.to);
    }
    this.threads.follow(ops);
    if (next !== this.text || this.missing) {
      this.missing = false;
      this.setText(next);
    }
  }

  saveLayout(
    tables: Record<string, LayoutInput>,
    routes?: Record<string, LayoutRoute>,
    notation?: Notation,
  ): State {
    const names = this.view.tables.map((t) => t.name);
    const hasErrors = this.view.diagnostics.some(
      (d) => d.severity === 'error' && d.code === 'parse-error',
    );
    this.layout.update(tables, hasErrors ? null : names, routes, notation);
    this.emit();
    return this.state();
  }
}
