// `dbdialog comments`: the agent's side of the comments and suggested edits on
// the diagram. It asks the running server, so both sides see the same at once.

import { resolve } from 'node:path';
import { describeThreads, type ThreadAnswer } from '../core/index';
import { reach } from './hook';
import { type Announced, announced } from './registry';

/** One request waits this long; then the command asks again. */
const WAIT_MS = 25_000;

async function post<T>(s: Announced, path: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`http://${reach(s.host)}:${s.port}/api/threads${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Dbdialog': '1' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('the running diagram stopped answering');
  }
  const answer = (await res.json()) as T | { error: { message: string } };
  if (!res.ok) throw new Error((answer as { error: { message: string } }).error.message);
  return answer as T;
}

export async function commentsCommand(
  target: string,
  args: string[],
  wait: boolean,
): Promise<string> {
  const file = resolve(target);
  const server = announced().find((s) => s.file === file);
  if (!server)
    throw new Error(`no diagram of ${target} is running; start it with: dbdialog ${target}`);
  // Claude Code gives its session id to the commands it runs: with it, the hook
  // and this command do not hand over the same comment twice.
  const session = process.env.CLAUDE_CODE_SESSION_ID ?? '-';
  const [verb, number, ...words] = args;

  if (verb === undefined) {
    let got: ThreadAnswer[];
    if (wait) {
      do got = await post(server, '/take', { session, wait: WAIT_MS });
      while (got.length === 0);
    } else got = await post(server, '/take', { session, all: true });
    return describeThreads(got, () => target) || 'No open comments.\n';
  }

  const id = Number(number);
  if (!['reply', 'resolve', 'apply'].includes(verb) || !Number.isInteger(id))
    throw new Error('usage: dbdialog comments <schema.sql> reply|resolve|apply <number> ["text"]');
  await post(server, `/${verb}`, { id, by: 'agent', text: words.join(' ') });
  const done = { reply: 'answered', resolve: 'closed', apply: 'applied to the file' }[verb];
  return `${id} ${done}\n`;
}
