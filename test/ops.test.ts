import { describe, expect, it } from 'vitest';
import type { Span } from '../src/core/model';
import { applyOp, applyOps, itemText, type Op, OpError } from '../src/core/ops';
import { parseSchema } from '../src/core/parser';
import { fixture, table } from './helpers';

/** The single region where two texts differ (common prefix and suffix removed). */
function changed(before: string, after: string): { before: string; after: string; at: number } {
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let s = 0;
  while (
    s < before.length - p &&
    s < after.length - p &&
    before[before.length - 1 - s] === after[after.length - 1 - s]
  )
    s++;
  return {
    before: before.slice(p, before.length - s),
    after: after.slice(p, after.length - s),
    at: p,
  };
}

/** Every CREATE TABLE not in `touched` must be byte-identical. */
function expectOthersUntouched(before: string, after: string, touched: string[]): void {
  const b = parseSchema(before);
  const a = parseSchema(after);
  for (const t of b.tables) {
    if (touched.includes(t.name)) continue;
    const u = a.tables.find((x) => x.name === t.name);
    expect(u, `table ${t.name} is gone`).toBeDefined();
    if (!u) continue;
    expect(after.slice(u.stmt.start, u.stmt.end)).toBe(before.slice(t.stmt.start, t.stmt.end));
  }
  expect(a.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
}

const ref = (
  src: string,
  tableName: string,
  kind: 'keys' | 'foreignKeys' | 'checks',
  i: number,
) => {
  const item = table(src, tableName)[kind][i];
  if (!item) throw new Error(`no ${kind}[${i}] in ${tableName}`);
  return { id: item.id, text: itemText(src, item) };
};

describe('minimal rewrites on library.sql (golden)', () => {
  const src = fixture('library.sql');

  it('adds a COMMENT to a column and changes nothing else', () => {
    const out = applyOp(src, {
      op: 'column.update',
      table: 'loans',
      column: 'status',
      set: { comment: 'How far it has gone' },
      expect: { comment: null },
    });
    expect(changed(src, out)).toMatchObject({
      before: '',
      after: " COMMENT 'How far it has gone'",
    });
    expect(out).toContain(
      "status             VARCHAR(6) NOT NULL DEFAULT 'new' COMMENT 'How far it has gone',",
    );
    expectOthersUntouched(src, out, ['loans']);
  });

  it('adds a column aligned like its neighbors (East Asian characters count two)', () => {
    const jp = fixture('japanese.sql');
    const out = applyOp(jp, {
      op: 'column.add',
      table: '作品',
      after: '題名',
      column: { name: '副題', type: 'VARCHAR(200)', nullable: true, comment: '副題' },
    });
    // The whole file equals the original with exactly one line inserted: 副題 is
    // four columns wide, so three spaces line its type up with 作家ID (six) + one.
    expect(out).toBe(
      jp.replace(
        '  題名   VARCHAR(200) NOT NULL,\n',
        "  題名   VARCHAR(200) NOT NULL,\n  副題   VARCHAR(200) NULL COMMENT '副題',\n",
      ),
    );
    expectOthersUntouched(jp, out, ['作品']);
  });

  it('renames a column everywhere it is used, keeping the alignment', () => {
    const out = applyOp(src, {
      op: 'column.update',
      table: 'members',
      column: 'ID',
      set: { name: 'member_number' },
    });
    const t = table(out, 'members');
    expect(t.columns.map((c) => c.name)).toEqual(['member_number', 'tenant_id', 'name']);
    expect(out).toContain('  member_number BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,');
    expect(out).toContain('  PRIMARY KEY (member_number),');
    expect(out).toContain('  UNIQUE KEY (tenant_id, member_number),');
    // Foreign keys in other tables follow the new name; nothing else in them changes.
    expect(out).toContain(
      'FOREIGN KEY (tenant_id, member_id) REFERENCES members (tenant_id, member_number)',
    );
    expect(out).toContain(
      'FOREIGN KEY (tenant_id, member_id) REFERENCES members (tenant_id, member_number)\n);',
    );
    expectOthersUntouched(src, out, ['members', 'member_addresses', 'loans']);
  });

  it('adds a composite foreign key as one new line', () => {
    const out = applyOp(src, {
      op: 'fk.add',
      table: 'loan_files',
      fk: {
        columns: ['tenant_id'],
        refTable: 'tenants',
        refColumns: ['ID'],
        onDelete: 'RESTRICT',
      },
    });
    expect(changed(src, out)).toMatchObject({
      before: '',
      after: ',\n  FOREIGN KEY (tenant_id) REFERENCES tenants (ID) ON DELETE RESTRICT',
    });
    expectOthersUntouched(src, out, ['loan_files']);
  });

  it('removes a CHECK with its line and comma only', () => {
    const out = applyOp(src, {
      op: 'check.delete',
      table: 'loans',
      target: ref(src, 'loans', 'checks', 1),
    });
    expect(out).toBe(src.replace('  CHECK (fee > 0),\n', ''));
    expectOthersUntouched(src, out, ['loans']);
  });

  it('edits a CHECK expression inside its parentheses', () => {
    const out = applyOp(src, {
      op: 'check.update',
      table: 'loans',
      target: ref(src, 'loans', 'checks', 1),
      expr: 'fee >= 1',
    });
    expect(out).toBe(src.replace('CHECK (fee > 0)', 'CHECK (fee >= 1)'));
  });

  it('changes a generated column from STORED to VIRTUAL by one word', () => {
    const out = applyOp(src, {
      op: 'column.update',
      table: 'member_codes',
      column: 'alive',
      set: { generated: { expr: 'IF(deleted_at IS NULL, 1, NULL)', storage: 'VIRTUAL' } },
    });
    expect(changed(src, out)).toMatchObject({ before: 'STORED', after: 'VIRTUAL' });
  });

  it('removes the last definition and the comma before it', () => {
    const out = applyOp(src, {
      op: 'key.delete',
      table: 'member_codes',
      target: ref(src, 'member_codes', 'keys', 0),
    });
    expect(out).toContain('  PRIMARY KEY (ID)\n);\n');
    expectOthersUntouched(src, out, ['member_codes']);
  });
});

describe('edits come back to the original text when undone', () => {
  const sources = { part3: fixture('library.sql'), purchase: fixture('marketplace.sql') };

  const pairs: [keyof typeof sources, (s: string) => Op, (s: string, after: string) => Op][] = [
    [
      'purchase',
      () => ({
        op: 'column.update',
        table: 'purchases',
        column: 'status',
        set: { comment: 'status' },
      }),
      () => ({
        op: 'column.update',
        table: 'purchases',
        column: 'status',
        set: { comment: 'Status' },
      }),
    ],
    [
      'purchase',
      () => ({
        op: 'column.update',
        table: 'purchases',
        column: 'amount',
        set: { nullable: false, default: '0' },
      }),
      () => ({
        op: 'column.update',
        table: 'purchases',
        column: 'amount',
        set: { nullable: true, default: null },
      }),
    ],
    [
      'purchase',
      () => ({
        op: 'column.add',
        table: 'sellers',
        after: 'name',
        column: { name: 'kana', type: 'VARCHAR(100)', nullable: true },
      }),
      () => ({ op: 'column.delete', table: 'sellers', column: 'kana' }),
    ],
    [
      'purchase',
      () => ({
        op: 'fk.add',
        table: 'purchase_files',
        fk: { name: 'fk_x', columns: ['tenant_id'], refTable: 'tenants', refColumns: ['id'] },
      }),
      (_s, after) => ({
        op: 'fk.delete',
        table: 'purchase_files',
        target: ref(after, 'purchase_files', 'foreignKeys', 1),
      }),
    ],
    [
      'purchase',
      () => ({
        op: 'fk.update',
        table: 'purchases',
        target: ref(sources.purchase, 'purchases', 'foreignKeys', 0),
        fk: { onDelete: 'CASCADE' },
      }),
      (_s, after) => ({
        op: 'fk.update',
        table: 'purchases',
        target: ref(after, 'purchases', 'foreignKeys', 0),
        fk: { onDelete: null },
      }),
    ],
    [
      'purchase',
      () => ({
        op: 'check.add',
        table: 'purchase_files',
        expr: 'sort_order >= 1',
        name: 'chk_sort',
      }),
      (_s, after) => ({
        op: 'check.delete',
        table: 'purchase_files',
        target: ref(after, 'purchase_files', 'checks', 0),
      }),
    ],
    [
      'purchase',
      () => ({
        op: 'key.add',
        table: 'tenants',
        kind: 'unique',
        columns: ['name'],
        name: 'uq_tenants_name',
      }),
      (_s, after) => ({
        op: 'key.delete',
        table: 'tenants',
        target: ref(after, 'tenants', 'keys', 0),
      }),
    ],
    [
      'purchase',
      () => ({
        op: 'table.add',
        name: 'refunds',
        comment: 'fines',
        columns: [{ name: 'id', type: 'BIGINT UNSIGNED', nullable: false, autoIncrement: true }],
        primaryKey: ['id'],
      }),
      () => ({ op: 'table.delete', table: 'refunds' }),
    ],
    [
      'purchase',
      () => ({ op: 'table.rename', table: 'sellers', to: 'suppliers' }),
      () => ({ op: 'table.rename', table: 'suppliers', to: 'sellers' }),
    ],
    [
      'purchase',
      () => ({ op: 'table.setComment', table: 'shipments', comment: null }),
      () => ({ op: 'table.setComment', table: 'shipments', comment: 'Shipments' }),
    ],
    [
      'part3',
      () => ({
        op: 'column.update',
        table: 'loans',
        column: 'delivery_kind',
        set: { name: 'kind' },
      }),
      () => ({
        op: 'column.update',
        table: 'loans',
        column: 'kind',
        set: { name: 'delivery_kind' },
      }),
    ],
    [
      'part3',
      () => ({
        op: 'column.update',
        table: 'loans',
        column: 'number',
        set: { type: 'BIGINT UNSIGNED' },
      }),
      () => ({
        op: 'column.update',
        table: 'loans',
        column: 'number',
        set: { type: 'INT UNSIGNED' },
      }),
    ],
  ];

  it.each(pairs.map((p, i) => [i, ...p] as const))('pair %i on %s', (_i, name, doOp, undoOp) => {
    const src = sources[name];
    const after = applyOp(src, doOp(src));
    expect(after).not.toBe(src);
    expect(parseSchema(after).diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(applyOp(after, undoOp(src, after))).toBe(src);
  });
});

describe('renaming a column inside expressions', () => {
  /** The expression of the column result, after `date`, `day` … of the table got another name. */
  const renamed = (column: string, to: string, expr: string, type = 'INT'): string => {
    const src = `CREATE TABLE t (${column} ${type}, c DATETIME, result INT AS (${expr}));\n`;
    const name = table(src, 't').columns[0]?.name ?? '';
    const out = applyOp(src, {
      op: 'column.update',
      table: 't',
      column: name,
      set: { name: to },
    });
    return table(out, 't').columns.find((c) => c.name === 'result')?.generated?.expr ?? '';
  };

  it.each([
    // Types.
    ['date', 'held_on', 'CAST(c AS DATE)', 'CAST(c AS DATE)'],
    ['date', 'held_on', 'CONVERT(date, DATE)', 'CONVERT(held_on, DATE)'],
    [
      'date',
      'held_on',
      'CONVERT(IF(c > 1, date, c), DATE)',
      'CONVERT(IF(c > 1, held_on, c), DATE)',
    ],
    ['date', 'held_on', "GET_FORMAT(DATE, 'USA')", "GET_FORMAT(DATE, 'USA')"],
    [
      'date',
      'held_on',
      "JSON_VALUE(c, '$.a' RETURNING DATE)",
      "JSON_VALUE(c, '$.a' RETURNING DATE)",
    ],
    ['array', 'list', 'CAST(array AS UNSIGNED ARRAY)', 'CAST(list AS UNSIGNED ARRAY)'],
    // Literals.
    ['date', 'held_on', "date >= DATE '2026-01-01'", "held_on >= DATE '2026-01-01'"],
    ['d', 'held_on', "d >= {d '2026-01-01'}", "held_on >= {d '2026-01-01'}"],
    // Units.
    ['day', 'dow', 'c + INTERVAL 1 DAY', 'c + INTERVAL 1 DAY'],
    ['day', 'dow', 'c + INTERVAL day DAY', 'c + INTERVAL dow DAY'],
    ['day', 'dow', 'c + INTERVAL (day) DAY', 'c + INTERVAL (dow) DAY'],
    ['day', 'dow', 'c - INTERVAL -day DAY', 'c - INTERVAL -dow DAY'],
    ['day', 'dow', 'EXTRACT(DAY FROM day)', 'EXTRACT(DAY FROM dow)'],
    ['day', 'dow', 'TIMESTAMPDIFF(DAY, day, c)', 'TIMESTAMPDIFF(DAY, dow, c)'],
    ['day', 'dow', 'TIMESTAMPADD(DAY, day, c)', 'TIMESTAMPADD(DAY, dow, c)'],
    ['`interval`', 'n', 'c + INTERVAL `interval` DAY', 'c + INTERVAL `n` DAY'],
    // The words of other clauses.
    [
      'end',
      'until',
      'CASE WHEN end > c THEN end ELSE NULL END',
      'CASE WHEN until > c THEN until ELSE NULL END',
    ],
    ['unknown', 'x', 'unknown IS NOT UNKNOWN AND NOT unknown', 'x IS NOT UNKNOWN AND NOT x'],
    ['member', 'x', 'member MEMBER OF (c)', 'x MEMBER OF (c)'],
    ['escape', 'x', "escape LIKE 'a|%' ESCAPE '|'", "x LIKE 'a|%' ESCAPE '|'"],
    ['sounds', 'x', 'c SOUNDS LIKE sounds', 'c SOUNDS LIKE x'],
    ['utf8mb4', 'x', 'CONVERT(utf8mb4 USING utf8mb4)', 'CONVERT(x USING utf8mb4)'],
    // Functions, and the words that a column follows.
    ['year', 'yr', 'YEAR(c) = year', 'YEAR(c) = yr'],
    ['a', 'x', 'TRIM(LEADING a FROM a)', 'TRIM(LEADING x FROM x)'],
    ['a', 'x', 'c NOT BETWEEN a AND a', 'c NOT BETWEEN x AND x'],
    // After a dot stands a column, even one spelled like a reserved word.
    ['a', 'x', 't.a + db.t.a', 't.x + db.t.x'],
    ['a', 'order', 't.a + a', 't.`order` + `order`'],
    ['`order`', 'x', 't.order + `order`', 't.x + `x`'],
    ['t', 'x', 't.c + t', 't.c + x'],
  ])('%s to %s in %s', (column, to, before, after) => {
    expect(renamed(column, to, before)).toBe(after);
  });
});

it('deletes a table without cutting the comment of several lines above it', () => {
  const kept = 'CREATE TABLE a (id INT);\n\n/* Tables of the shop.\n-- b: its goods */\n';
  const src = `${kept}CREATE TABLE b (id INT);\n`;
  expect(applyOp(src, { op: 'table.delete', table: 'b' })).toBe(kept);
});

describe('renaming the column that partitions a table', () => {
  // A partition is often named like the column, and keeps its name.
  it.each([
    [
      'PARTITION BY RANGE (y) (PARTITION y VALUES LESS THAN (2020))',
      'PARTITION BY RANGE (yr) (PARTITION y VALUES LESS THAN (2020))',
    ],
    [
      'PARTITION BY RANGE COLUMNS (d, y) (PARTITION y VALUES LESS THAN (MAXVALUE, 5))',
      'PARTITION BY RANGE COLUMNS (d, yr) (PARTITION y VALUES LESS THAN (MAXVALUE, 5))',
    ],
    [
      'PARTITION BY LIST (y % 4) (PARTITION y VALUES IN (0, 1), PARTITION z VALUES IN (2, 3))',
      'PARTITION BY LIST (yr % 4) (PARTITION y VALUES IN (0, 1), PARTITION z VALUES IN (2, 3))',
    ],
    ['partition by linear hash (t.y) partitions 4', 'partition by linear hash (t.yr) partitions 4'],
    [
      'ENGINE=InnoDB PARTITION BY LINEAR KEY ALGORITHM=1 (d, y) PARTITIONS 4',
      'ENGINE=InnoDB PARTITION BY LINEAR KEY ALGORITHM=1 (d, yr) PARTITIONS 4',
    ],
    [
      'PARTITION BY RANGE (y) PARTITIONS 1 SUBPARTITION BY KEY (y) SUBPARTITIONS 2 (PARTITION y VALUES LESS THAN MAXVALUE)',
      'PARTITION BY RANGE (yr) PARTITIONS 1 SUBPARTITION BY KEY (yr) SUBPARTITIONS 2 (PARTITION y VALUES LESS THAN MAXVALUE)',
    ],
    // As SHOW CREATE TABLE and mysqldump write it.
    [
      'ENGINE=InnoDB\n/*!50100 PARTITION BY RANGE (`y`)\n(PARTITION y VALUES LESS THAN (2020) ENGINE = InnoDB) */',
      'ENGINE=InnoDB\n/*!50100 PARTITION BY RANGE (`yr`)\n(PARTITION y VALUES LESS THAN (2020) ENGINE = InnoDB) */',
    ],
    [
      '/*!50100 PARTITION BY LINEAR KEY */ /*!50611 ALGORITHM = 1 */ /*!50100 (y)\nPARTITIONS 4 */',
      '/*!50100 PARTITION BY LINEAR KEY */ /*!50611 ALGORITHM = 1 */ /*!50100 (yr)\nPARTITIONS 4 */',
    ],
  ])('%s', (before, after) => {
    const sql = (column: string, tail: string) =>
      `CREATE TABLE t (${column} INT, d DATE) ${tail};\n`;
    expect(
      applyOp(sql('y', before), {
        op: 'column.update',
        table: 't',
        column: 'y',
        set: { name: 'yr' },
      }),
    ).toBe(sql('yr', after));
  });

  it('leaves the PARTITION BY of a query alone', () => {
    const src =
      'CREATE TABLE t (y INT) AS SELECT a AS y, RANK() OVER (PARTITION BY y ORDER BY (y)) AS r FROM u;\n';
    expect(
      applyOp(src, { op: 'column.update', table: 't', column: 'y', set: { name: 'yr' } }),
    ).toBe(src.replace('(y INT)', '(yr INT)'));
  });
});

describe('deleting a definition keeps the comments about the others', () => {
  // Each comment names the definitions it is about: k is a key, chk a CHECK.
  const LAYOUTS: Record<string, string> = {
    'a line for each': `
  a INT, -- a: behind
  -- b: above
  b INT, -- b: behind
  -- c: above
  c INT -- c: behind
`,
    '")" behind the last': `
  a INT, -- a: behind
  -- b: above
  b INT, -- b: behind
  -- c: above
  c INT`,
    '")" behind the last, comments behind': `
  a INT, # a: behind
  b INT, # b: behind
  c INT /* c: behind */`,
    'the first behind "("': `a INT, -- a: behind
  -- b: above
  b INT, -- b: behind
  -- c: above
  c INT
`,
    'commas in front': `
    a INT -- a: behind
  -- b: above
  , b INT -- b: behind
  -- c: above
  , c INT -- c: behind
`,
    'commas in front, the first behind "("': `a INT -- a: behind
  -- b: above
  ,b INT -- b: behind
  -- c: above
  ,c INT`,
    'two on a line': `
  a INT, b INT, -- a b: behind
  -- c: above
  c INT
`,
    'two on the last line': `
  -- a: above
  a INT, -- a: behind
  b INT, c INT -- b c: behind
`,
    'two on a line, a comma in front of the next': `
  a INT, b INT -- a b: behind
  , c INT
`,
    'one line, comments in front': '/* a: */ a INT, /* b: */ b INT, /* c: */ c INT',
    'one line, comments behind': 'a INT /* a: */, b INT /* b: */, c INT /* c: */',
    'one line, comments on both sides':
      '/* a: 1 */ a INT /* a: 2 */, /* b: 1 */ b INT /* b: 2 */, /* c: 1 */ c INT /* c: 2 */',
    'comments of several lines': `
  a INT, /* a: behind
            -- a: more */
  /* b: above
  -- b: more */
  b INT, /* b: behind
  */
  /* c: above
  # c: more */ c INT`,
    'blank lines': `
  a INT, -- a: behind

  -- a b c: of the table

  -- b: above
  b INT, -- b: behind

  -- c: above
  c INT`,
    'a key and a CHECK': `
  a INT, b INT, c INT, -- a b c: behind
  -- k: above
  KEY k (a), -- k: behind
  -- chk: above
  CONSTRAINT chk CHECK (b > 0)`,
  };
  const COMMENT = /--[^\r\n]*|#[^\r\n]*|\/\*[\s\S]*?\*\//g;
  const about = (comment: string) => (/([a-z ]+):/.exec(comment)?.[1] ?? '').trim().split(' ');

  const names = (sql: string) => {
    const t = table(sql, 't');
    return [
      ...t.columns.map((c) => c.name),
      ...t.keys.map(() => 'k'),
      ...t.checks.map(() => 'chk'),
    ];
  };
  const remove = (sql: string, name: string): string => {
    const op: Op =
      name === 'k'
        ? { op: 'key.delete', table: 't', target: ref(sql, 't', 'keys', 0) }
        : name === 'chk'
          ? { op: 'check.delete', table: 't', target: ref(sql, 't', 'checks', 0) }
          : { op: 'column.delete', table: 't', column: name, cascade: true };
    return applyOp(sql, op);
  };

  const cases = Object.entries(LAYOUTS).flatMap(([layout, body]) =>
    (['\n', '\r\n'] as const).flatMap((nl) => {
      const sql = `CREATE TABLE t (${body});\n`.replaceAll('\n', nl);
      return names(sql)
        .filter((name) => !layout.startsWith('a key') || name === 'k' || name === 'chk')
        .map((name) => [layout, name, nl === '\n' ? 'LF' : 'CRLF', sql] as const);
    }),
  );
  it.each(cases)('%s: without %s (%s)', (_layout, name, _nl, sql) => {
    const out = remove(sql, name);
    const kept = out.match(COMMENT) ?? [];
    const others = (sql.match(COMMENT) ?? []).filter((c) => about(c).some((x) => x !== name));
    expect(kept.filter((c) => others.includes(c))).toEqual(others);
    expect(names(out)).toEqual(names(sql).filter((x) => x !== name));
    expect(parseSchema(out).diagnostics).toEqual([]);
  });

  it.each([
    [
      'the last, with ")" on its line',
      'b',
      '(\n  id INT PRIMARY KEY, -- the identifier\n  b INT);\n',
      '(\n  id INT PRIMARY KEY -- the identifier\n);\n',
    ],
    [
      'the first, behind "("',
      'b',
      '(b INT, -- about b\n  -- the identifier\n  id INT);\n',
      '(\n  -- the identifier\n  id INT);\n',
    ],
    [
      'the second on a line',
      'b',
      '(\n  a INT, b INT, -- both\n  -- the identifier\n  id INT\n);\n',
      '(\n  a INT, -- both\n  -- the identifier\n  id INT\n);\n',
    ],
    [
      'one with its comma in front',
      'b',
      '(\r\n    a INT -- about a\r\n  -- about b\r\n  , b INT -- b too\r\n  -- the identifier\r\n  , id INT\r\n);\r\n',
      '(\r\n    a INT -- about a\r\n  -- the identifier\r\n  , id INT\r\n);\r\n',
    ],
    [
      'the first of those with a comma in front',
      'b',
      '(\n    b INT -- about b\n  -- the identifier\n  , id INT\n);\n',
      '(\n  -- the identifier\n    id INT\n);\n',
    ],
    // What MySQL runs in a versioned comment belongs to the column, never to the one before it.
    ['one with a versioned comment', 'b', '(a INT, b INT /*!80023 INVISIBLE */);\n', '(a INT);\n'],
    [
      'one with a versioned comment on the next line',
      'b',
      '(\n  b INT\n    /*!80023 INVISIBLE */, -- about b\n  id INT\n);\n',
      '(\n  id INT\n);\n',
    ],
    [
      'the one behind a versioned comment, with commas in front',
      'b',
      '(\n  a INT\n  /*!80023 INVISIBLE */\n  -- about b\n  , b INT\n  , id INT\n);\n',
      '(\n  a INT\n  /*!80023 INVISIBLE */\n  , id INT\n);\n',
    ],
  ])('%s', (_what, column, before, after) => {
    expect(applyOp(`CREATE TABLE t ${before}`, { op: 'column.delete', table: 't', column })).toBe(
      `CREATE TABLE t ${after}`,
    );
  });
});

describe('a versioned comment that holds a definition of its own', () => {
  const FRONT = '/*!80016 , CONSTRAINT z CHECK (a > 0) */';
  const BACK = '/*!80016 CONSTRAINT z CHECK (a > 0), */';
  const without = (column: string, sql: string) =>
    applyOp(sql, { op: 'column.delete', table: 't', column });

  it.each([
    [`(\n  a INT,\n  b INT\n  ${FRONT}\n);`, `(\n  a INT\n  ${FRONT}\n);`],
    [`(a INT, b INT ${FRONT}, c INT);`, `(a INT ${FRONT}, c INT);`],
    [
      `(\n  a INT, -- about a\n  b INT ${FRONT},\n  c INT\n);`,
      `(\n  a INT -- about a\n   ${FRONT},\n  c INT\n);`,
    ],
    [
      `(\n  a INT\n  , b INT\n  ${FRONT}\n  , c INT\n);`,
      `(\n  a INT\n  \n  ${FRONT}\n  , c INT\n);`,
    ],
    [`(\n  a INT,\n  ${BACK}\n  b INT,\n  c INT\n);`, `(\n  a INT,\n  ${BACK}\n  \n  c INT\n);`],
    [
      `(\n  a INT,\n  b INT /*!80023 INVISIBLE */\n  ${FRONT}\n  /*!80016 NOT ENFORCED */\n);`,
      `(\n  a INT\n  ${FRONT}\n  /*!80016 NOT ENFORCED */\n);`,
    ],
    [`(b INT, ${BACK} a INT);`, `( ${BACK} a INT);`],
  ])('stays when the column beside it goes: %s', (before, after) => {
    expect(without('b', `CREATE TABLE t ${before}\n`)).toBe(`CREATE TABLE t ${after}\n`);
  });

  it.each([`(b INT ${FRONT}, a INT);`, `(a INT, ${BACK} b INT);`])('is not broken: %s', (sql) => {
    expect(() => without('b', `CREATE TABLE t ${sql}\n`)).toThrow(OpError);
  });
});

describe('converting what MySQL 8.0 would ignore', () => {
  it('turns an inline REFERENCES into a table-level FOREIGN KEY with the same clause', () => {
    const src =
      'CREATE TABLE p (id INT PRIMARY KEY);\nCREATE TABLE c (\n  id INT,\n  p_id INT REFERENCES p (id) ON DELETE CASCADE,\n  PRIMARY KEY (id)\n);\n';
    const t = table(src, 'c');
    const out = applyOp(src, {
      op: 'fk.makeTableLevel',
      table: 'c',
      target: { id: t.foreignKeys[0]?.id ?? '', text: itemText(src, t.foreignKeys[0] as never) },
    });
    expect(out).toBe(
      'CREATE TABLE p (id INT PRIMARY KEY);\nCREATE TABLE c (\n  id INT,\n  p_id INT,\n  PRIMARY KEY (id),\n  FOREIGN KEY (p_id) REFERENCES p (id) ON DELETE CASCADE\n);\n',
    );
    expect(table(out, 'c').foreignKeys[0]?.origin).toBe('table');
  });

  it('turns an inline UNIQUE into a table-level key when its columns change', () => {
    const src = 'CREATE TABLE t (\n  a INT UNIQUE,\n  b INT\n);\n';
    const k = table(src, 't').keys[0];
    const out = applyOp(src, {
      op: 'key.update',
      table: 't',
      target: { id: k?.id ?? '', text: itemText(src, k as never) },
      columns: ['a', 'b'],
    });
    expect(out).toBe('CREATE TABLE t (\n  a INT,\n  b INT,\n  UNIQUE KEY (a, b)\n);\n');
  });
});

describe('a session of edits on marketplace.sql touches only the edited tables', () => {
  it('keeps every other CREATE TABLE byte for byte after each step', () => {
    let src = fixture('marketplace.sql');
    const steps: [Op, string[]][] = [
      [{ op: 'table.setComment', table: 'tenants', comment: 'tenants' }, ['tenants']],
      [
        {
          op: 'column.update',
          table: 'sellers',
          column: 'code',
          set: { type: 'VARCHAR(32)', comment: 'Seller code (internal)' },
        },
        ['sellers'],
      ],
      [
        {
          op: 'column.add',
          table: 'purchases',
          column: { name: 'due_date', type: 'DATE', nullable: true, comment: 'Due date' },
        },
        ['purchases'],
      ],
      [
        { op: 'check.add', table: 'purchases', expr: "status <> 'closed' OR amount IS NOT NULL" },
        ['purchases'],
      ],
      [
        {
          op: 'column.update',
          table: 'categories',
          column: 'parent_id',
          set: { name: 'parent_category_id' },
        },
        ['categories'],
      ],
      [
        {
          op: 'fk.add',
          table: 'purchase_files',
          fk: { columns: ['tenant_id'], refTable: 'tenants', refColumns: ['id'] },
        },
        ['purchase_files'],
      ],
      [
        {
          op: 'column.update',
          table: 'purchases',
          column: 'amount_excl_tax',
          set: { generated: { expr: 'amount - IFNULL(tax_amount, 0)', storage: 'STORED' } },
        },
        ['purchases'],
      ],
      [{ op: 'key.setPrimary', table: 'shipments', columns: ['id'] }, []],
    ];
    for (const [op, touched] of steps) {
      const next = applyOp(src, op);
      expectOthersUntouched(src, next, touched);
      src = next;
    }
    const p = table(src, 'purchases');
    expect(p.columns.find((c) => c.name === 'due_date')?.comment?.value).toBe('Due date');
    expect(p.columns.find((c) => c.name === 'amount_excl_tax')?.generated).toMatchObject({
      storage: 'STORED',
    });
    const cat = table(src, 'categories');
    expect(cat.foreignKeys[0]?.columns.parts.map((p) => p.column)).toEqual([
      'tenant_id',
      'parent_category_id',
    ]);
  });
});

describe('refusals', () => {
  const src = fixture('marketplace.sql');

  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      if (e instanceof OpError) return e.code;
      throw e;
    }
    return null;
  };

  it('reports a conflict when the file changed after the diagram showed it', () => {
    expect(
      code(() =>
        applyOp(src, {
          op: 'column.update',
          table: 'purchases',
          column: 'status',
          set: { comment: 'x' },
          expect: { comment: 'Old value' },
        }),
      ),
    ).toBe('conflict');
    expect(
      code(() =>
        applyOp(src, {
          op: 'check.delete',
          table: 'purchases',
          target: { id: 'check:0', text: 'CHECK (gone)' },
        }),
      ),
    ).toBe('conflict');
  });

  it('refuses to delete what others still reference, unless asked to cascade', () => {
    expect(code(() => applyOp(src, { op: 'table.delete', table: 'sellers' }))).toBe('referenced');
    const out = applyOp(src, { op: 'table.delete', table: 'sellers', cascade: true });
    expect(parseSchema(out).tables.map((t) => t.name)).not.toContain('sellers');
    expect(out).not.toContain('fk_purchases_seller');
    expectOthersUntouched(src, out, ['sellers', 'purchases']);
    expect(
      code(() => applyOp(src, { op: 'column.delete', table: 'sellers', column: 'deleted_at' })),
    ).toBe('referenced');
  });

  describe('of deleting a column that the table is made with, cascade or not', () => {
    it.each([
      ['a INT, b INT DEFAULT (a + 1), c INT DEFAULT (-a)', '', 'default', 'b, c'],
      ['a INT, b INT AS (a + 1), c INT AS (t.a) STORED', '', 'generated', 'b, c'],
      ['a INT, b INT', ' PARTITION BY HASH (a) PARTITIONS 2', 'partition', 't'],
      ['a INT, b INT', '\n/*!50100 PARTITION BY KEY (b,a)\nPARTITIONS 2 */', 'partition', 't'],
      // Without columns it takes the primary key.
      ['a INT PRIMARY KEY, b INT', ' PARTITION BY KEY () PARTITIONS 2', 'partition', 't'],
      ['a INT, b INT, PRIMARY KEY (b, a)', ' PARTITION BY KEY () PARTITIONS 2', 'partition', 't'],
    ])('%s%s', (columns, tail, use, by) => {
      const sql = `CREATE TABLE t (${columns}, d INT)${tail};\n`;
      for (const cascade of [false, true]) {
        const params = (() => {
          try {
            return applyOp(sql, { op: 'column.delete', table: 't', column: 'a', cascade });
          } catch (e) {
            return e instanceof OpError && e.code === 'referenced' ? e.params : e;
          }
        })();
        // No `count`: the page offers to go on only where cascade can.
        expect(params).toEqual({ table: 't', column: 'a', use, by });
      }
    });

    it('takes a word spelled like the column for what it is', () => {
      const sql =
        'CREATE TABLE t (day INT, c DATE, d DATE DEFAULT (c + INTERVAL 1 DAY)) PARTITION BY RANGE (YEAR(c)) (PARTITION day VALUES LESS THAN MAXVALUE);\n';
      expect(applyOp(sql, { op: 'column.delete', table: 't', column: 'day' })).toBe(
        sql.replace('day INT, ', ''),
      );
    });
  });

  it('rejects SQL fragments that would leak out of their clause', () => {
    expect(
      code(() =>
        applyOp(src, {
          op: 'column.update',
          table: 'tenants',
          column: 'name',
          set: { type: 'TEXT); DROP TABLE x; --' },
        }),
      ),
    ).toBe('invalid');
    expect(
      code(() => applyOp(src, { op: 'check.add', table: 'tenants', expr: "name <> ''' " })),
    ).toBe('invalid');
    expect(
      code(() =>
        applyOp(src, {
          op: 'column.update',
          table: 'tenants',
          column: 'name',
          set: { default: "'a', b INT" },
        }),
      ),
    ).toBe('invalid');
  });

  it('quotes names that need it and escapes comments', () => {
    const out = applyOps(src, [
      {
        op: 'column.add',
        table: 'tenants',
        column: { name: 'order', type: 'INT', comment: "it's \\ ok" },
      },
      { op: 'column.add', table: 'tenants', column: { name: 'my note', type: 'VARCHAR(10)' } },
    ]);
    expect(out).toContain("`order`    INT COMMENT 'it''s \\\\ ok'");
    // Two spaces: the types of this table start at the same column.
    expect(out).toContain('`my note`  VARCHAR(10)');
    const t = table(out, 'tenants');
    expect(t.columns.find((c) => c.name === 'order')?.comment?.value).toBe("it's \\ ok");
  });

  it('reports unknown tables and columns', () => {
    expect(code(() => applyOp(src, { op: 'column.delete', table: 'nope', column: 'x' }))).toBe(
      'not-found',
    );
    expect(
      code(() =>
        applyOp(src, {
          op: 'fk.add',
          table: 'purchases',
          fk: { columns: ['seller_id'], refTable: 'sellers', refColumns: ['nope'] },
        }),
      ),
    ).toBe('not-found');
  });
});

it('changes only the span of the edited item (span check on every column comment)', () => {
  const src = fixture('marketplace.sql');
  for (const t of parseSchema(src).tables) {
    for (const c of t.columns) {
      const out = applyOp(src, {
        op: 'column.update',
        table: t.name,
        column: c.name,
        set: { comment: `${c.comment?.value ?? ''}!` },
      });
      const d = changed(src, out);
      const s: Span = c.span;
      expect(d.at).toBeGreaterThanOrEqual(s.start);
      expect(d.at + d.before.length).toBeLessThanOrEqual(s.end);
    }
  }
});
