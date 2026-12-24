// What MySQL refuses is not written by the diagram.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyPossible, lint, type Op, OpError, parseSchema } from '../src/core/index';
import { REFUSED_CASES } from './fixtures/refused-cases';

const errors = (sql: string) =>
  lint(parseSchema(sql))
    .filter((d) => d.severity === 'error')
    .map((d) => d.code);

describe('tableRules, as MySQL 8.0 answers', () => {
  it.each(REFUSED_CASES)('$name', (c) => {
    expect(errors(c.sql)).toEqual(c.lint ? [c.lint] : []);
  });

  it('finds nothing in the fixtures, which MySQL takes', () => {
    for (const name of ['library', 'marketplace', 'orders', 'japanese'])
      expect(errors(readFileSync(`test/fixtures/${name}.sql`, 'utf8'))).toEqual([]);
  });
});

describe('applyPossible', () => {
  const sql = `CREATE TABLE books (id INT PRIMARY KEY, title VARCHAR(20) NOT NULL);
CREATE TABLE loans (
  id INT PRIMARY KEY,
  book_id INT NOT NULL,
  status VARCHAR(6),
  FOREIGN KEY (book_id) REFERENCES books (id)
);
`;
  const why = (src: string, ...ops: Op[]) => {
    try {
      applyPossible(src, ops);
      return null;
    } catch (e) {
      return e instanceof OpError && e.code === 'impossible' ? e.params.why : e;
    }
  };
  const line = (columns: string[], refTable: string, refColumns: string[]): Op => ({
    op: 'fk.add',
    table: 'loans',
    fk: { columns, refTable, refColumns },
  });
  const type = (table: string, column: string, to: string): Op => ({
    op: 'column.update',
    table,
    column,
    set: { type: to },
  });

  it('refuses what MySQL would, and writes the rest', () => {
    expect(why(sql, line(['status'], 'books', ['id']))).toBe('fk-type-mismatch');
    expect(why(sql, line(['status'], 'books', ['title']))).toBe('fk-target-not-indexed');
    expect(why(sql, line(['id'], 'books', ['id']))).toBeNull();
    expect(why(sql, type('loans', 'status', 'STRING'))).toBe('unknown-type');
    expect(why(sql, type('books', 'id', 'BIGINT'))).toBe('fk-type-mismatch');
    // Both ends at once are possible.
    expect(why(sql, type('books', 'id', 'BIGINT'), type('loans', 'book_id', 'BIGINT'))).toBeNull();
    expect(why(sql, { op: 'key.setPrimary', table: 'books', columns: [] })).toBe(
      'fk-target-not-indexed',
    );
  });

  it('does not hold what was wrong before against an edit', () => {
    const broken = sql.replace('book_id INT NOT NULL', 'book_id VARCHAR(9) NOT NULL');
    expect(why(broken, type('loans', 'status', 'VARCHAR(9)'))).toBeNull();
    // Still wrong, but not worse; then mended.
    expect(why(broken, type('loans', 'book_id', 'BIGINT'))).toBeNull();
    expect(why(broken, type('loans', 'book_id', 'INT'))).toBeNull();
    expect(why(broken, line(['status'], 'books', ['id']))).toBe('fk-type-mismatch');
  });

  it('cannot say that an index is missing when another statement may add it', () => {
    const later = `${sql}CREATE INDEX by_title ON books (title);\n`;
    expect(why(later, line(['status'], 'books', ['title']))).toBeNull();
  });
});
