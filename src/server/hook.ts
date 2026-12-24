// `dbdialog hook`, for Claude Code's UserPromptSubmit hook: tells the agent
// what the user selected on the diagram, the way an editor tells it about the
// selected lines, and hands over the comments and suggested edits written
// there. It takes the hook's input (JSON on stdin: the session id and its
// folder), asks the running DBdialog servers whose schema is inside that
// folder for what this session has not been told about, and returns every
// comment and the newest selection. Claude Code adds what the hook prints to
// the prompt; when there is nothing new, it prints nothing.

import { isAbsolute, relative } from 'node:path';
import { describeSelection, describeThreads, type ThreadAnswer } from '../core/index';
import { type Announced, announced } from './registry';
import type { SelectionAnswer } from './state';

const inside = (file: string, dir: string) => {
  const rel = relative(dir, file);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};

/** The address to reach a server at, from the address it listens on. */
export function reach(host: string): string {
  if (host === '' || host === '0.0.0.0' || host === '::') return '127.0.0.1';
  return host.includes(':') ? `[${host}]` : host;
}

/** Asks a running server; null when it does not answer (in time), or refuses. */
async function ask<T>(s: Announced, path: string, body: unknown): Promise<T | null> {
  try {
    const res = await fetch(`http://${reach(s.host)}:${s.port}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Dbdialog': '1' },
      body: JSON.stringify(body),
      // The prompt waits for the hook: a server that does not answer is skipped.
      signal: AbortSignal.timeout(1500),
    });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/**
 * The comments of one schema that this session has not got. Its servers share
 * them; the first that answers is asked, as `dbdialog comments` does, since it
 * knows what the session has got already.
 */
async function askThreads(servers: Announced[], session: string): Promise<ThreadAnswer[]> {
  for (const s of servers) {
    const got = await ask<ThreadAnswer[]>(s, '/api/threads/take', { session });
    if (got) return got;
  }
  return [];
}

export async function hookContext(input: { cwd?: unknown; session_id?: unknown }): Promise<string> {
  const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
  const session = typeof input.session_id === 'string' && input.session_id ? input.session_id : '-';
  const servers = announced().filter((s) => inside(s.file, cwd));
  const files = [...new Set(servers.map((s) => s.file))];
  const [answers, threads] = await Promise.all([
    Promise.all(servers.map((s) => ask<SelectionAnswer>(s, '/api/selection/take', { session }))),
    Promise.all(
      files.map((file) =>
        askThreads(
          servers.filter((s) => s.file === file),
          session,
        ),
      ),
    ),
  ]);
  const newest = answers
    .filter((a): a is SelectionAnswer => a !== null)
    .sort((a, b) => b.at - a.at)[0];
  const path = (file: string) => relative(cwd, file);
  return (
    describeThreads(threads.flat(), path) +
    (newest ? describeSelection(newest, path(newest.file)) : '')
  );
}
