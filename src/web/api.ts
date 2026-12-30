// Talking to the dbdialog server: one SSE stream for the state, POST for edits.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Op } from '../core/ops';
import type { ThreadSpot } from '../core/threads';
import type { ApiError, LayoutRoute, Notation, ServerState } from '../core/view';

export type Connection = 'connecting' | 'open' | 'closed';

/** The latest server state; EventSource reconnects by itself after a drop. */
export function useServerState(): {
  state: ServerState | null;
  connection: Connection;
  setState: (s: ServerState) => void;
} {
  const [state, setState] = useState<ServerState | null>(null);
  const [connection, setConnection] = useState<Connection>('connecting');
  const streaming = useRef(false);
  useEffect(() => {
    const es = new EventSource('/api/events');
    es.addEventListener('state', (e) => {
      streaming.current = true;
      setState(JSON.parse((e as MessageEvent<string>).data) as ServerState);
      setConnection('open');
    });
    es.onopen = () => setConnection('open');
    es.onerror = () => {
      streaming.current = false;
      setConnection('closed');
    };
    return () => es.close();
  }, []);
  // An answer can come after the stream has told of a later change of the file: that one stays.
  // Without the stream the server may be a new one, which counts the versions from the start.
  const answered = useCallback(
    (s: ServerState) =>
      setState((now) =>
        now && streaming.current && s.schema.version < now.schema.version ? now : s,
      ),
    [],
  );
  return { state, connection, setState: answered };
}

export type OpResult = { ok: true; state: ServerState } | { ok: false; error: ApiError };

const HEADERS = { 'Content-Type': 'application/json', 'X-Dbdialog': '1' };

export const sendOps = (ops: Op[]) => post('/api/ops', { ops });

/** Takes back an edit by the number its answer had (ServerState.edit). */
export const undoEdit = (id: number) => post('/api/undo', { id });

/** Comments and suggested edits (core/threads.ts). A suggestion is checked, not written. */
export const talk = {
  create: (spot: ThreadSpot, text: string, send: boolean) =>
    post('/api/threads', { spot, text, send }),
  suggest: (ops: Op[]) => post('/api/threads', { ops }),
  reply: (id: number, text: string, send: boolean) =>
    post('/api/threads/reply', { id, text, send }),
  resolve: (id: number) => post('/api/threads/resolve', { id }),
  apply: (id: number) => post('/api/threads/apply', { id }),
  clear: () => post('/api/threads/clear', {}),
};

async function post(url: string, data: unknown): Promise<OpResult> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify(data),
    });
    const body = (await res.json()) as ServerState | { error: ApiError };
    if (res.ok) return { ok: true, state: body as ServerState };
    return { ok: false, error: (body as { error: ApiError }).error };
  } catch {
    return { ok: false, error: { code: 'network', message: 'network error' } };
  }
}

/**
 * Positions of moved boxes; `w` sets a box's width (0 fits it to its content
 * again). `routes` replaces the lines of the automatic layout. Resolves to the
 * new state, or null when the server could not be reached.
 */
export async function saveLayout(
  tables: Record<string, { x: number; y: number; w?: number }>,
  routes?: Record<string, LayoutRoute>,
): Promise<ServerState | null> {
  try {
    const res = await fetch('/api/layout', {
      method: 'PUT',
      headers: HEADERS,
      body: JSON.stringify(routes ? { tables, routes } : { tables }),
    });
    return res.ok ? ((await res.json()) as ServerState) : null;
  } catch {
    return null; // Positions stay in this page; they are sent again with the next move.
  }
}

/**
 * What is selected on the diagram (null: nothing), so `dbdialog hook` can tell
 * the agent the user talks to. Best effort: nothing is shown if it fails.
 */
export function saveSelection(
  sel: { table: string; column: string | null; fkId: string | null } | null,
): void {
  fetch('/api/selection', { method: 'PUT', headers: HEADERS, body: JSON.stringify(sel) }).catch(
    () => {},
  );
}

/** The notation of the diagram, kept in the layout file. Resolves to the new state, or null. */
export async function saveNotation(notation: Notation): Promise<ServerState | null> {
  try {
    const res = await fetch('/api/layout', {
      method: 'PUT',
      headers: HEADERS,
      body: JSON.stringify({ notation }),
    });
    return res.ok ? ((await res.json()) as ServerState) : null;
  } catch {
    return null;
  }
}
