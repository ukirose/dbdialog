import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { diffLines, mergeLines } from '../src/core/linediff';
import { commentsCommand } from '../src/server/comments';
import { hookContext } from '../src/server/hook';
import { createApp, listen } from '../src/server/http';
import { announce, announced } from '../src/server/registry';
import type { State } from '../src/server/state';
import { SchemaFile } from '../src/server/state';
import { fixture } from './helpers';

const status = {
  things: [{ kind: 'column' as const, table: 'loans', column: 'status', part: null }],
  place: null,
};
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

describe('mergeLines', () => {
  const base = 'a\nb\nc\nd\ne';
  it('keeps the changes of both sides, or says that they meet', () => {
    expect(mergeLines(base, 'a\nB\nc\nd\ne', 'a\nb\nc\nd\nx\ne')).toBe('a\nB\nc\nd\nx\ne');
    expect(mergeLines(base, 'c\nd\ne', 'a\nb\nc\nd')).toBe('c\nd');
    expect(mergeLines(base, 'a\nx\nb\nc\nd\ne', 'a\nB\nc\nd\ne')).toBe('a\nx\nB\nc\nd\ne');
    expect(mergeLines(base, base, 'z')).toBe('z');
    expect(mergeLines(base, 'a\nB\nc\nd\ne', 'a\nB\nc\nd\ne')).toBe('a\nB\nc\nd\ne');
    expect(mergeLines(base, 'a\nB\nc\nd\ne', 'a\nX\nc\nd\ne')).toBeNull();
    expect(mergeLines(base, 'a\nx\nb\nc\nd\ne', 'a\ny\nb\nc\nd\ne')).toBeNull();
  });
});

describe('comments and suggested edits', () => {
  const home = mkdtempSync(join(tmpdir(), 'dbdialog-threads-'));
  const project = join(home, 'project');
  const path = join(project, 'schema.sql');
  const original = fixture('library.sql');
  let server: Awaited<ReturnType<typeof start>>;
  let file: SchemaFile;
  const session = process.env.CLAUDE_CODE_SESSION_ID;

  beforeAll(() => {
    process.env.DBDIALOG_HOME = join(home, '.dbdialog');
    delete process.env.CLAUDE_CODE_SESSION_ID;
    mkdirSync(project, { recursive: true });
  });
  /** A DBdialog on the schema, as the command line starts it. */
  async function start() {
    const file = new SchemaFile(path, 'schema.sql');
    const app = createApp({ file, host: '127.0.0.1', port: 0, webRoot: null });
    const port = await listen(app.server, '127.0.0.1', 0);
    const unannounce = announce('127.0.0.1', port, path);
    const unwatch = file.watchThreads();
    const post = async (url: string, body: unknown, signal?: AbortSignal) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/threads${url}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Dbdialog': '1' },
        body: JSON.stringify(body),
        signal,
      });
      return { status: res.status, body: await res.json() };
    };
    const stop = () => {
      unwatch();
      unannounce();
      app.close();
    };
    return { file, post, stop };
  }

  beforeEach(async () => {
    server?.stop();
    rmSync(join(home, '.dbdialog', 'comments'), { recursive: true, force: true });
    writeFileSync(path, original);
    server = await start();
    file = server.file;
  });
  afterAll(() => {
    server.stop();
    delete process.env.DBDIALOG_HOME;
    if (session !== undefined) process.env.CLAUDE_CODE_SESSION_ID = session;
    rmSync(home, { recursive: true, force: true });
  });

  const post = (...args: Parameters<typeof server.post>) => server.post(...args);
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

  it('takes back an edit and does it again, with its comment and its suggestion', async () => {
    await post('', { spot: status, text: 'x' });
    await post('', { ops: [rename] });
    const applied = (await post('/apply', { id: 2 })).body as State;
    expect(threads()[1]?.closed).toBe('applied');
    const back = file.takeBack(applied.edit ?? 0);
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(threads()[0]?.spot).toEqual(status);
    expect(threads()[1]?.closed).toBeNull();
    file.takeBack(back.edit ?? 0);
    expect(readFileSync(path, 'utf8')).toMatch(/^ +stage /m);
    expect(threads()[0]?.spot.things).toMatchObject([{ column: 'stage' }]);
    expect(threads()[1]?.closed).toBe('applied');
    expect(() => file.takeBack(back.edit ?? 0)).toThrow('no longer');
  });

  it('takes back only its own part of the file, or nothing', () => {
    const edit = () => file.apply([rename] as Parameters<SchemaFile['apply']>[0]).edit ?? 0;
    const first = edit();
    const agent = (from: string, to: string) => {
      writeFileSync(path, readFileSync(path, 'utf8').replace(from, to));
      file.reload();
    };
    agent('code       VARCHAR(20)', 'code       VARCHAR(40)');
    file.takeBack(first);
    expect(readFileSync(path, 'utf8')).toBe(
      original.replace('code       VARCHAR(20)', 'code       VARCHAR(40)'),
    );
    const second = edit();
    agent('stage              VARCHAR(6)', 'stage              VARCHAR(9)');
    const now = readFileSync(path, 'utf8');
    expect(now).toContain('VARCHAR(9)');
    expect(() => file.takeBack(second)).toThrow('same lines');
    expect(readFileSync(path, 'utf8')).toBe(now);
  });

  it('is one chat in the sidebar, each message about what is chosen', async () => {
    await post('/chat', { spot: { things: [], place: null }, text: 'What is missing?' });
    await post('/chat', { spot: status, text: 'Widen this' });
    expect(threads()).toHaveLength(1);
    const text = await hook('a');
    expect(text).toMatch(
      /^Chat 1 in DBdialog: schema\.sql line \d+ \(column status of table loans/,
    );
    expect(text).toContain('User: What is missing?\nUser: Widen this');
    expect(text).toContain('reply 1 "…"');
    // The agent is done with a message; only the user ends the chat.
    await commentsCommand(path, ['resolve', '1', 'Widened'], false);
    expect(threads()[0]).toMatchObject({ closed: null, messages: [{}, {}, { text: 'Widened' }] });
    await post('/resolve', { id: 1 });
    await post('/chat', { spot: status, text: 'Another matter' });
    expect(threads().map((x) => x.closed)).toEqual(['resolved', null]);
    expect((await post('/chat', { text: 'x' })).status).toBe(422);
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

  it('gives a waiting agent the comment as it is written', async () => {
    const asked = vi.spyOn(file, 'waitThreads');
    const waiting = commentsCommand(path, [], true);
    await expect.poll(() => asked.mock.calls.length).toBe(1);
    await post('', { spot: { things: [], place: null }, text: 'Add audit columns' });
    expect(await waiting).toContain('(the whole schema)\nUser: Add audit columns');
  });

  it('does not lose a comment to an agent that stopped waiting', async () => {
    const asked = vi.spyOn(file, 'waitThreads');
    const gone = new AbortController();
    const waiting = post('/take', { session: 'a', wait: 20_000 }, gone.signal).catch(() => null);
    await expect.poll(() => asked.mock.calls.length).toBe(1);
    gone.abort();
    await waiting;
    // The server has noticed.
    expect(await asked.mock.results[0]?.value).toEqual([]);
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
    // It still says what it did.
    expect(threads()[0]).toMatchObject({ closed: 'applied', diff: x?.diff });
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
    expect(threads()[0]?.spot.things).toMatchObject([{ table: 'loans', column: 'stage' }]);
    writeFileSync(path, readFileSync(path, 'utf8').replaceAll(/\bloans\b/g, 'lendings'));
    file.reload();
    expect(threads()[0]?.spot.things).toMatchObject([{ table: 'lendings', column: 'stage' }]);
  });

  it('is one discussion on every DBdialog of the schema', async () => {
    const other = await start();
    try {
      await other.post('', { spot: status, text: 'on the second page' });
      await expect.poll(() => threads().length).toBe(1);
      await post('', { spot: status, text: 'on the first page' });
      await expect.poll(() => other.file.state().threads.length).toBe(2);
      // Written before either page has heard of the other's.
      other.file.comment(status, null, 'user', 'there', true);
      file.comment(status, null, 'user', 'here', true);
      await expect.poll(() => other.file.state().threads.map((x) => x.id)).toEqual([1, 2, 3, 4]);
      expect(threads().map((x) => x.messages[0]?.text)).toEqual([
        'on the second page',
        'on the first page',
        'there',
        'here',
      ]);
      // Each once, though two servers have them.
      const text = await hook('a');
      expect(text).toContain('User: on the second page');
      expect(text).toContain('User: here');
      expect(text.match(/^Comment \d+ in/gm)).toHaveLength(4);
      expect(await hook('a')).toBe('');
      // An agent waits at one of them, and gets what is written on either.
      await commentsCommand(path, [], false);
      const asked = [file, other.file].map((f) => vi.spyOn(f, 'waitThreads'));
      for (const page of [server, other]) {
        for (const a of asked) a.mockClear();
        const waiting = commentsCommand(path, [], true);
        await expect.poll(() => asked.some((a) => a.mock.calls.length > 0)).toBe(true);
        await page.post('', { spot: status, text: 'live' });
        expect((await waiting).match(/User: live/g)).toHaveLength(1);
      }
    } finally {
      other.stop();
    }
  });

  it('shows what another DBdialog wrote, whoever read it first', async () => {
    const other = await start();
    let shown = file.state();
    const off = file.subscribe((s) => {
      shown = s;
    });
    try {
      await post('', { spot: status, text: 'x' });
      other.file.resolve(1, 'user', '');
      // A hand-over reads the file before the watch reports it.
      expect(file.takeThreads('a')).toEqual([]);
      expect(shown.threads[0]?.closed).toBe(null);
      await expect.poll(() => shown.threads[0]?.closed).toBe('resolved');
    } finally {
      off();
      other.stop();
    }
  });

  it('asks the next DBdialog of the schema when one does not answer', async () => {
    await post('', { spot: status, text: 'x' });
    // What a server that was killed leaves behind, once its number is another program's.
    const gone = announce('127.0.0.1', 1, path);
    try {
      expect(announced().map((s) => s.port)[0]).toBe(1);
      expect(await hook('a')).toContain('User: x');
      expect(await commentsCommand(path, [], false)).toContain('User: x');
      expect(await commentsCommand(path, ['resolve', '1'], false)).toBe('1 closed\n');
    } finally {
      gone();
    }
    // Nobody left to answer.
    server.stop();
    const alone = announce('127.0.0.1', 1, path);
    await expect(commentsCommand(path, [], false)).rejects.toThrow('stopped answering');
    alone();
  });

  it('does not take comments from the repository for the words of this user', async () => {
    await post('', { spot: status, text: 'mine' });
    const mine = readFileSync(file.threads.path, 'utf8');
    await post('/resolve', { id: 1 });
    await post('/clear', {});
    // As if a clone had brought it along.
    writeFileSync(`${path}.comments.json`, mine);
    const again = await start();
    try {
      expect(again.file.state().threads).toEqual([]);
      expect(await hook('a')).toBe('');
    } finally {
      again.stop();
      rmSync(`${path}.comments.json`);
    }
  });

  it('refuses a comment it cannot save, without failing an edit of the schema', () => {
    const kept = process.env.DBDIALOG_HOME;
    // A file where the folder should be.
    process.env.DBDIALOG_HOME = path;
    try {
      const f = new SchemaFile(path, 'schema.sql');
      expect(() => f.comment(status, null, 'user', 'x', true)).toThrow();
      expect(f.state().threads).toEqual([]);
      f.apply([rename] as Parameters<SchemaFile['apply']>[0]);
      expect(readFileSync(path, 'utf8')).toMatch(/^ +stage /m);
    } finally {
      process.env.DBDIALOG_HOME = kept;
    }
  });

  it('keeps comments over a restart, out of the repository, and never uses a number twice', async () => {
    await post('', { spot: status, text: 'x' });
    expect(new SchemaFile(path, 'schema.sql').state().threads).toHaveLength(1);
    expect(readdirSync(project)).toEqual(['schema.sql']);
    await commentsCommand(path, ['resolve', '1', 'done'], false);
    expect(threads()[0]).toMatchObject({ closed: 'resolved' });
    await post('/reply', { id: 1, text: 'not quite' });
    expect(threads()[0]?.closed).toBeNull();
    await post('/resolve', { id: 1 });
    const cleared = (await post('/clear', {})).body as State;
    expect(cleared.threads).toEqual([]);
    const later = new SchemaFile(path, 'schema.sql');
    later.comment(status, null, 'user', 'another', true);
    expect(later.state().threads.map((x) => x.id)).toEqual([2]);
  });

  it('refuses an empty comment, an unknown place and an unknown number', async () => {
    expect((await post('', { spot: status, text: '  ' })).status).toBe(422);
    const nowhere = { things: [{ kind: 'column', table: 'loans' }], place: null };
    expect((await post('', { spot: nowhere, text: 'x' })).status).toBe(422);
    expect(threads()).toEqual([]);
    expect((await post('/reply', { id: 9, text: 'x' })).status).toBe(404);
  });
});
