import { describe, expect, it } from 'vitest';
import { parseSchema } from '../src/core/parser';
import { toView, type ViewTable } from '../src/core/view';
import { assignFkColors, fkKey } from '../src/web/diagram/colors';
import { type Box, buildEdges, type Emphasis } from '../src/web/diagram/edges';
import { toDot } from '../src/web/diagram/geometry';
import { squarePath } from '../src/web/diagram/pathMid';
import { searchSchema } from '../src/web/schemaSearch';
import { fixture } from './helpers';

const parsed = (sql: string) => toView(parseSchema(sql), '', 1).tables;
const view = (name: string) => parsed(fixture(name));
const plain: Emphasis = {
  active: new Set(),
  raised: new Set(),
  spot: null,
  near: null,
  flow: null,
};
const box = (x: number): Box => ({ x, y: 0, width: 300, height: 200 });

/** Colors of every table-level foreign key that has `table` as its child or its parent. */
function colorsAround(tables: ViewTable[], colors: Map<string, number>, table: string) {
  return tables.flatMap((x) =>
    x.foreignKeys
      .filter((f) => f.origin === 'table' && (x.name === table || f.refTable === table))
      .map((f) => colors.get(fkKey(x.name, f.id))),
  );
}

describe('foreign key colors', () => {
  it.each(['library.sql', 'marketplace.sql'])(
    'differ between the foreign keys that meet at a table (%s)',
    (name) => {
      const tables = view(name);
      const colors = assignFkColors(tables);
      for (const t of tables) {
        const around = colorsAround(tables, colors, t.name);
        expect(new Set(around).size).toBe(around.length);
      }
    },
  );

  it('stay as they are when another foreign key comes or goes', () => {
    const child = (keys: string) =>
      parsed(`CREATE TABLE a (id INT PRIMARY KEY);
CREATE TABLE b (id INT PRIMARY KEY);
CREATE TABLE first (id INT PRIMARY KEY, a_id INT, b_id INT${keys});
CREATE TABLE last (a_id INT, b_id INT,
  FOREIGN KEY (a_id) REFERENCES a (id), FOREIGN KEY (b_id) REFERENCES b (id));`);
    const last = (colors: Map<string, number>) =>
      ['foreign:0', 'foreign:1'].map((id) => colors.get(fkKey('last', id)));
    const none = assignFkColors(child(''));
    expect(last(none)).toEqual([0, 1]);
    const both = child(
      ', FOREIGN KEY (a_id) REFERENCES a (id), FOREIGN KEY (b_id) REFERENCES b (id)',
    );
    expect(last(assignFkColors(both))).not.toEqual([0, 1]); // Without the colors they had.
    const colors = assignFkColors(both, undefined, none);
    expect(last(colors)).toEqual([0, 1]);
    // The first of a table goes: the second is not taken for it.
    const second = colors.get(fkKey('first', 'foreign:1'));
    const one = child(', FOREIGN KEY (b_id) REFERENCES b (id)');
    const after = assignFkColors(one, undefined, colors);
    expect(after.get(fkKey('first', 'foreign:0'))).toBe(second);
    expect(last(after)).toEqual([0, 1]);
  });
});

describe('lines', () => {
  const tables = view('library.sql');
  const colors = assignFkColors(tables);
  // loans to the right of the tables it references.
  const boxes = {
    loans: box(800),
    delivery_methods: box(0),
    members: box(0),
    member_addresses: box(0),
  };
  const edges = buildEdges(tables, boxes, colors, plain);
  const between = (from: string, to: string) =>
    edges.filter((e) => e.source === from && e.target === to);

  it('run one per column pair, from the row of each column to the row it references', () => {
    expect(
      between('loans', 'delivery_methods').map((e) => [e.sourceHandle, e.targetHandle]),
    ).toEqual([
      ['l:tenant_id', 'r:tenant_id'],
      ['l:delivery_method_id', 'r:ID'],
      ['l:delivery_kind', 'r:kind'],
    ]);
  });

  it('share the color of their foreign key and run in separate lanes', () => {
    const lines = between('loans', 'delivery_methods');
    expect(new Set(lines.map((e) => e.data?.color)).size).toBe(1);
    expect(new Set(lines.map((e) => e.data?.shift)).size).toBe(lines.length);
  });

  it('leave from the side facing the other table', () => {
    const right = buildEdges(tables, { ...boxes, loans: box(-800) }, colors, plain);
    const line = right.find((e) => e.source === 'loans' && e.target === 'members');
    expect([line?.sourceHandle, line?.targetHandle]).toEqual(['r:tenant_id', 'l:tenant_id']);
  });

  it('draw a foreign key to its own table as a loop, and a column paired with itself as a small one', () => {
    const purchase = view('marketplace.sql');
    const loops = buildEdges(purchase, {}, assignFkColors(purchase), plain).filter(
      (e) => e.type === 'selfLoop',
    );
    // (tenant_id, parent_id) → categories (tenant_id, id): the parent is in the same tenant.
    expect(loops.map((e) => [e.sourceHandle, e.targetHandle, e.data?.selfPair])).toEqual([
      ['r:tenant_id', 'r:tenant_id', true],
      ['r:parent_id', 'r:id', false],
    ]);
    // Its label goes on the line that goes somewhere, not on the small loop.
    expect(loops.map((e) => e.data?.labeled)).toEqual([false, true]);
    // The big loop passes the tenant_id row, so it swings out around the small one.
    expect(loops[1]?.data?.outset).toBeGreaterThan(40);
  });

  it('carry one label per foreign key', () => {
    for (const fk of tables.flatMap((t) => t.foreignKeys.map((f) => fkKey(t.name, f.id)))) {
      const own = edges.filter((e) => e.id.startsWith(`${fk}\u0000`));
      expect(own.filter((e) => e.data?.labeled)).toHaveLength(1);
    }
  });

  it('leave and enter on the sides the layout gave a line that closes a cycle', () => {
    const purchase = view('marketplace.sql');
    const at: [[number, number], [number, number]] = [
      [0, 0],
      [600, 0],
    ];
    const routed = buildEdges(
      purchase,
      { purchases: box(0), shipments: box(600) },
      assignFkColors(purchase),
      plain,
      {
        'purchases.current_shipment_id -> shipments.id': {
          at,
          points: [
            [300, 100],
            [600, 100],
          ],
          sides: ['r', 'l'],
        },
      },
    );
    const line = routed.find((e) => e.sourceHandle === 'r:current_shipment_id');
    expect(line?.targetHandle).toBe('l:id');
    expect(line?.data?.route).not.toBeNull();
  });

  it('fade everything but the foreign keys in the spotlight', () => {
    const fk = tables.find((t) => t.name === 'loan_files')?.foreignKeys[0];
    const key = fkKey('loan_files', fk?.id ?? '');
    const lit = buildEdges(tables, boxes, colors, { ...plain, spot: new Set([key]) });
    const dim = lit.filter((e) => e.className?.includes('is-dim'));
    expect(lit.length - dim.length).toBe(2);
  });
});

describe('the line of a foreign key being made', () => {
  it('goes from dot to dot of the background, which are 16 apart and begin at 8', () => {
    expect([0, 15, 17, 31, 40, -3].map(toDot)).toEqual([8, 8, 24, 24, 40, -8]);
  });

  it('runs straight out, along and in, with round corners', () => {
    expect(squarePath({ x: 0, y: 0 }, { x: 80, y: 48 }, 40)).toBe(
      'M 0,0L 32,0Q 40,0 40,8L 40,40Q 40,48 48,48L 80,48',
    );
  });
});

describe('search', () => {
  const tables = view('library.sql');

  it('puts exact names first, then prefixes, then the rest, tables before columns', () => {
    const hits = (q: string) => searchSchema(tables, q).map((h) => [h.table, h.column]);
    // "address" is a column; "address_id" starts with it; "member_addresses" contains it.
    expect(hits('address')).toEqual([
      ['member_addresses', 'address'],
      ['loans', 'address_id'],
      ['member_addresses', null],
    ]);
    // Names that start with "loan": the tables before the column.
    expect(hits('loan').slice(0, 3)).toEqual([
      ['loans', null],
      ['loan_files', null],
      ['loan_files', 'loan_id'],
    ]);
  });

  it('finds nothing for an empty query', () => {
    expect(searchSchema(tables, '  ')).toEqual([]);
  });
});
