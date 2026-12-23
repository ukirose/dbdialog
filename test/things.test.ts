import { describe, expect, it } from 'vitest';
import {
  describeThreads,
  followRenames,
  type Op,
  parseSchema,
  spotFrom,
  type Thing,
  type Thread,
  type ThreadSpot,
  threadSpots,
  toView,
  viewThread,
} from '../src/core/index';
import { pinsOf } from '../src/web/comments/spots';
import { fixture } from './helpers';

const source = fixture('library.sql');
const schema = parseSchema(source);
const lineOf = (text: string) => source.slice(0, source.indexOf(text)).split('\n').length;

const column = (name: string, part: 'type' | null = null): Thing => ({
  kind: 'column',
  table: 'loans',
  column: name,
  part,
});
const on = (...things: Thing[]): ThreadSpot => ({ things, place: null });
const thread = (spot: ThreadSpot, id = 1): Thread => ({
  id,
  spot,
  messages: [{ by: 'user', text: 'Why?', at: 0, send: true, delivered: false }],
  ops: null,
  closed: null,
  record: null,
});
const told = (spot: ThreadSpot, text = source) =>
  describeThreads(
    [
      {
        thread: viewThread(text, thread(spot)),
        spots: threadSpots(parseSchema(text), spot),
        file: '/x/schema.sql',
      },
    ],
    () => 'schema.sql',
  );

describe('what a comment is about', () => {
  it('is any thing of the schema, told with its line', () => {
    const cases: [Thing, string, string][] = [
      [column('status', 'type'), 'the type of column status of table loans', 'status  '],
      [
        { kind: 'key', table: 'loans', key: 'unique', columns: ['tenant_id', 'number'] },
        'unique key (tenant_id, number) of table loans',
        'UNIQUE KEY (tenant_id, number)',
      ],
      [
        { kind: 'fk', table: 'loan_files', columns: ['tenant_id', 'loan_id'], refTable: 'loans' },
        'foreign key (tenant_id, loan_id) → loans (tenant_id, ID) of table loan_files',
        'FOREIGN KEY (tenant_id, loan_id)',
      ],
      [
        { kind: 'check', table: 'loans', name: null, expr: 'fee > 0' },
        'CHECK (fee > 0) of table loans',
        'CHECK (fee > 0)',
      ],
      [
        { kind: 'warning', table: 'loans', column: 'fee', code: 'some-code' },
        'the warning some-code about column fee of table loans',
        'fee  ',
      ],
    ];
    for (const [thing, label, text] of cases) {
      const line = lineOf(text);
      const first = told(on(thing)).split('\n');
      expect(first[0]).toBe(`Comment 1 in DBdialog: schema.sql line ${line} (${label})`);
      expect(first.slice(1, 4)).toEqual(['```sql', source.split('\n')[line - 1], '```']);
    }
  });

  it('is words of the SQL: of several, the nearest to where they were', () => {
    const quote = 'BIGINT UNSIGNED NOT NULL';
    const at = (name: string) => {
      const table = source.slice(source.indexOf('CREATE TABLE loans'));
      const start = table.indexOf(quote, table.indexOf(name));
      return told(on({ kind: 'sql', table: 'loans', quote, start }));
    };
    expect(at('member_id ')).toContain(`line ${lineOf('  member_id          ')} ("${quote}" in`);
    expect(at('tenant_id ')).toContain(`line ${lineOf('  tenant_id          ')} ("${quote}" in`);
  });

  it('is an area: every thing in it, and their lines once each', () => {
    const text = told(
      on(column('status'), column('fee'), { kind: 'table', table: 'tenants', part: null }),
    );
    const [fee, status] = [lineOf('  fee  '), lineOf('  status  ')];
    expect(text).toContain('schema.sql, 3 things in an area of the diagram:');
    expect(text).toContain(`- line ${status}: column status of table loans`);
    expect(text).toContain('- lines 1-5: table tenants');
    const sql = text.split('```')[1]?.split('\n').slice(1, -1);
    const lines = source.split('\n');
    expect(sql).toEqual([...lines.slice(0, 5), '…', lines[fee - 1], lines[status - 1]]);
  });

  it('is an empty place, near some tables', () => {
    const spot = { things: [], place: { x: 10, y: 20, near: ['loans', 'members'] } };
    expect(told(spot)).toContain('(an empty place of the diagram, near loans and members)');
  });

  it('says what is gone from the file', () => {
    const without = source.replace(/^ +status .*\n/m, '');
    expect(told(on(column('status')), without)).toContain(
      'schema.sql (column status of table loans; no longer in the file)',
    );
    const area = told(on(column('status'), column('fee')), without);
    expect(area).toContain('- 1 no longer in the file');
    expect(area).toContain('column fee of table loans');
  });

  it('keeps its names up to date', () => {
    const spot: ThreadSpot = {
      things: [
        column('member_id', 'type'),
        { kind: 'key', table: 'members', key: 'primary', columns: ['ID'] },
        { kind: 'fk', table: 'loans', columns: ['tenant_id', 'member_id'], refTable: 'members' },
      ],
      place: { x: 0, y: 0, near: ['members'] },
    };
    const ops = [
      { op: 'table.rename', table: 'members', to: 'readers' },
      { op: 'column.update', table: 'loans', column: 'member_id', set: { name: 'reader_id' } },
    ] as Op[];
    expect(followRenames(spot, ops)).toEqual({
      things: [
        column('reader_id', 'type'),
        { kind: 'key', table: 'readers', key: 'primary', columns: ['ID'] },
        { kind: 'fk', table: 'loans', columns: ['tenant_id', 'reader_id'], refTable: 'readers' },
      ],
      place: { x: 0, y: 0, near: ['readers'] },
    });
  });

  it('is read back as it was sent, and nothing else is', () => {
    const spot: ThreadSpot = {
      things: [column('status', 'type'), { kind: 'table', table: 'loans', part: 'comment' }],
      place: null,
    };
    expect(spotFrom(JSON.parse(JSON.stringify(spot)))).toEqual(spot);
    for (const bad of [
      null,
      'loans',
      {},
      { things: [{ kind: 'column', table: 'loans' }] },
      { things: [{ kind: 'view', table: 'loans' }] },
      { things: [], place: { x: 'left', y: 0, near: [] } },
    ])
      expect(spotFrom(bad)).toBeNull();
  });
});

describe('pins', () => {
  const { tables } = toView(schema, 'schema.sql', 1);
  const pins = (...spots: ThreadSpot[]) =>
    pinsOf(
      tables,
      spots.map((x, i) => viewThread(source, thread(x, i + 1))),
    );

  it('are on the row, the listed key, the line or the head that shows the thing', () => {
    const got = pins(
      on(column('STATUS', 'type')),
      on({
        kind: 'check',
        table: 'loans',
        name: null,
        expr: "status IN ('new', 'active', 'closed')",
      }),
      on({ kind: 'key', table: 'loans', key: 'unique', columns: ['tenant_id', 'number'] }),
      on({ kind: 'fk', table: 'loan_files', columns: ['tenant_id', 'loan_id'], refTable: 'loans' }),
      on(column('gone')),
      on({ kind: 'table', table: 'nowhere', part: null }),
    );
    const loans = got.boxes.loans ?? {};
    expect(loans['c:status']?.ids).toEqual([1, 2]);
    expect(loans['c:status']?.spot).toEqual(on(column('status')));
    const key = Object.keys(loans).find((k) => k.startsWith('k:')) ?? '';
    expect(loans[key]?.ids).toEqual([3]);
    expect([...got.lines.values()].map((x) => x.ids)).toEqual([[4]]);
    expect(loans['']?.ids).toEqual([5]);
    expect(Object.keys(got.boxes)).toEqual(['loans']);
  });

  it('of an area and of an empty place are their own', () => {
    const area = on(column('status'), column('fee'));
    const place = { things: [], place: { x: 1, y: 2, near: [] } };
    const got = pins(area, place, area);
    expect(got.loose.map((x) => x.ids)).toEqual([[1], [2], [3]]);
    expect(got.boxes).toEqual({});
  });
});
