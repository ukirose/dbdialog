import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { diffLines } from '../src/core/linediff';
import { commentsCommand } from '../src/server/comments';
import { hookContext } from '../src/server/hook';
import { createApp, listen } from '../src/server/http';
import { announce } from '../src/server/registry';
import type { State } from '../src/server/state';
import { SchemaFile } from '../src/server/state';
import { fixture } from './helpers';

const status = { table: 'loans', column: 'status', fk: null };
const rename = {
  op: 'column.update',
  table: 'loans',
  column: 'status',
  set: { name: 'stage' },
  expect: { name: 'status' },
};

describe('diffLines', () => {
  it('gives only the lines that differ, with their numbers', () => {
    expect(diffLines('a\nb\nc\nd\ne', 'a\nB\nc\nd\nx\ne')).toEqual([
      { sign: '-', line: 2, text: 'b' },
      { sign: '+', line: 2, text: 'B' },
      { sign: '+', line: 5, text: 'x' },
    ]);
    expect(diffLines('a', 'a')).toEqual([]);
  });
});

describe('comments and suggested edits', () => {
  const home = mkdtempSync(join(tmpdir(), 'dbdialog-threads-'));
  const project = join(home, 'project');
  const path = join(project, 'schema.sql');
  const original = fixture('library.sql');
  let file: SchemaFile;
  let base = '';
  let stop = () => {};
  const session = process.env.CLAUDE_CODE_SESSION_ID;

  beforeAll(() => {
    process.env.DBDIALOG_HOME = join(home, '.dbdialog');
    delete process.env.CLAUDE_CODE_SESSION_ID;
    mkdirSync(project, { recursive: true });
  });
  beforeEach(async () => {
    stop();
    rmSync(`${path}.comments.json`, { force: true });
    writeFileSync(path, original);
    file = new SchemaFile(path, 'schema.sql');
    const app = createApp({ file, host: '127.0.0.1', port: 0, webRoot: null });
    const port = await listen(app.server, '127.0.0.1', 0);
    base = `http://127.0.0.1:${port}`;
    const unannounce = announce('127.0.0.1', port, path);
    stop = () => {
      unannounce();
      app.close();
    };
  });
  afterAll(() => {
    stop();
    delete process.env.DBDIALOG_HOME;
    if (session !== undefined) process.env.CLAUDE_CODE_SESSION_ID = session;
    rmSync(home, { recursive: true, force: true });
  });

  const post = async (url: string, body: unknown, signal?: AbortSignal) => {
    const res = await fetch(`${base}/api/threads${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Dbdialog': '1' },
      body: JSON.stringify(body),
      signal,
    });
    return { status: res.status, body: await res.json() };
  };
  const hook = (id: string) => hookContext({ cwd: project, session_id: id });
  const threads = () => file.state().threads;

  it('hands a comment to each agent session once, with its place in the file', async () => {
    await post('', { spot: status, text: 'Is VARCHAR(6) enough?' });
    expect(threads()[0]?.messages[0]?.delivered).toBe(false);
    const text = await hook('a');
    expect(text).toMatch(
      /^Comment 1 in DBdialog: schema\.sql line \d+ \(column status of table loans\)\n```sql\n/,
    );
    expect(text).toContain('User: Is VARCHAR(6) enough?');
    expect(threads()[0]?.messages[0]?.delivered).toBe(true);
    expect(await hook('a')).toBe('');
    expect(await hook('b')).toBe(text);
    // The agent's own answer is not told back; what the user says next is.
    await commentsCommand(path, ['reply', '1', 'Yes:', 'the longest is "closed"'], false);
    expect(threads()[0]?.messages[1]).toMatchObject({
      by: 'agent',
      text: 'Yes: the longest is "closed"',
    });
    expect(await hook('a')).toBe('');
    await post('/reply', { id: 1, text: 'Then make it an ENUM' });
    expect(await hook('a')).toContain('User: Then make it an ENUM');
  });

  it('keeps a note that is not sent from the agent', async () => {
    await post('', { spot: status, text: 'private', send: false });
    expect(await hook('a')).toBe('');
    expect(await commentsCommand(path, [], false)).toBe('No open comments.\n');
    await post('/reply', { id: 1, text: 'now sent' });
    const text = await hook('a');
    expect(text).toContain('now sent');
    expect(text).not.toContain('private');
  });

  it('gives a waiting agent the comment as it is written, and shows that it waits', async () => {
    const waiting = commentsCommand(path, [], true);
    await expect.poll(() => file.state().listening).toBe(true);
    await post('', { spot: { table: null, column: null, fk: null }, text: 'Add audit columns' });
    expect(await waiting).toContain('(the whole schema)\nUser: Add audit columns');
    expect(file.state().listening).toBe(false);
  });

  it('does not lose a comment to an agent that stopped waiting', async () => {
    const gone = new AbortController();
    const waiting = post('/take', { session: 'a', wait: 20_000 }, gone.signal).catch(() => null);
    await expect.poll(() => file.state().listening).toBe(true);
    gone.abort();
    await waiting;
    await expect.poll(() => file.state().listening, { timeout: 5000 }).toBe(false);
    await post('', { spot: status, text: 'still here' });
    expect(threads()[0]?.messages[0]?.delivered).toBe(false);
    expect(await hook('a')).toContain('still here');
  });

  it('keeps a suggested edit out of the file until it is applied', async () => {
    const r = await post('', { ops: [rename] });
    expect(r.status).toBe(200);
    expect(readFileSync(path, 'utf8')).toBe(original);
    const x = threads()[0];
    expect(x?.spot).toEqual(status);
    expect(x?.diff?.some((d) => d.sign === '+' && d.text.includes('stage'))).toBe(true);
    const text = await hook('a');
    expect(text).toContain('Suggested edit 1');
    expect(text).toContain('NOT in the file yet');
    expect(text).toMatch(/^\+ +stage /m);

    expect(await commentsCommand(path, ['apply', '1'], false)).toBe('1 applied to the file\n');
    const written = readFileSync(path, 'utf8');
    expect(written).toMatch(/^ +stage /m);
    expect(threads()[0]).toMatchObject({ closed: 'applied', diff: null });
    // Once only.
    await expect(commentsCommand(path, ['apply', '1'], false)).rejects.toThrow('already applied');
    expect(readFileSync(path, 'utf8')).toBe(written);
  });

  it('refuses a suggestion the file cannot take, and says when one no longer applies', async () => {
    const bad = await post('', { ops: [{ ...rename, column: 'nope' }] });
    expect(bad.status).toBe(404);
    expect(threads()).toEqual([]);
    await post('', { ops: [rename] });
    writeFileSync(path, original.replace(/^ +status .*\n/m, ''));
    file.reload();
    expect(threads()[0]?.blocked?.code).toBe('not-found');
    expect((await post('/apply', { id: 1 })).status).toBe(404);
    expect((await post('/resolve', { id: 1 })).status).toBe(200);
    expect(threads()[0]?.closed).toBe('discarded');
  });

  it('follows its table and column when they are renamed', async () => {
    await post('', { spot: status, text: 'x' });
    file.apply([rename] as Parameters<SchemaFile['apply']>[0]);
    expect(threads()[0]?.spot.column).toBe('stage');
    writeFileSync(path, readFileSync(path, 'utf8').replaceAll(/\bloans\b/g, 'lendings'));
    file.reload();
    expect(threads()[0]?.spot.table).toBe('lendings');
  });

  it('keeps comments over a restart, and leaves no file once they are cleared', async () => {
    await post('', { spot: status, text: 'x' });
    expect(new SchemaFile(path, 'schema.sql').state().threads).toHaveLength(1);
    await commentsCommand(path, ['resolve', '1', 'done'], false);
    expect(threads()[0]).toMatchObject({ closed: 'resolved' });
    await post('/reply', { id: 1, text: 'not quite' });
    expect(threads()[0]?.closed).toBeNull();
    await post('/resolve', { id: 1 });
    const cleared = (await post('/clear', {})).body as State;
    expect(cleared.threads).toEqual([]);
    expect(existsSync(`${path}.comments.json`)).toBe(false);
  });

  it('refuses an empty comment and an unknown number', async () => {
    expect((await post('', { spot: status, text: '  ' })).status).toBe(422);
    expect((await post('/reply', { id: 9, text: 'x' })).status).toBe(404);
  });
});
