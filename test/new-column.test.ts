// A foreign key that brings its own column.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyPossible, parseSchema, toView } from '../src/core/index';
import { opsOf, referenceTo, singular } from '../src/web/newColumn';
import { tablesWith } from '../src/web/possible';

const tables = (sql: string) => toView(parseSchema(sql), '', 1).tables;
const id = 'id INT PRIMARY KEY';

describe('singular', () => {
  it.each([
    ['books', 'book'],
    ['copies', 'copy'],
    ['movies', 'movie'],
    ['addresses', 'address'],
    ['boxes', 'box'],
    ['branches', 'branch'],
    ['statuses', 'status'],
    ['purchases', 'purchase'],
    ['warehouses', 'warehouse'],
    ['delivery_methods', 'delivery_method'],
    ['people', 'person'],
    ['address', 'address'],
    ['status', 'status'],
    ['staff', 'staff'],
    ['作家', '作家'],
  ])('%s → %s', (many, one) => expect(singular(many)).toBe(one));
});

describe('referenceTo', () => {
  /** The new columns, the foreign key, and the text that comes out, which MySQL must take. */
  const make = (sql: string, child: string, parent: string, column: string | null = null) => {
    const r = referenceTo(tables(sql), child, parent, column);
    if (!r) return null;
    const text = applyPossible(sql, opsOf(r));
    const t = parseSchema(text).tables.find((x) => x.name === child);
    expect(t?.foreignKeys).toHaveLength(
      (parseSchema(sql).tables.find((x) => x.name === child)?.foreignKeys.length ?? 0) + 1,
    );
    return {
      new: r.columns.map((c) => `${c.name} ${c.type}${c.nullable ? '' : ' NOT NULL'}`),
      fk: `(${r.fk.columns.join(', ')}) → (${r.fk.refColumns.join(', ')})`,
    };
  };

  it('names the column after the table and types it like the key', () => {
    const sql = `CREATE TABLE books (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY COMMENT 'Book');\nCREATE TABLE loans (${id});`;
    expect(make(sql, 'loans', 'books')).toEqual({
      new: ['book_id BIGINT UNSIGNED NOT NULL'],
      fk: '(book_id) → (id)',
    });
    expect(referenceTo(tables(sql), 'loans', 'books', null)?.columns[0]?.comment).toBe('Book');
  });

  it('uses a column that is there and only lacks the foreign key', () => {
    const sql = `CREATE TABLE books (${id});\nCREATE TABLE loans (${id}, book_id INT NOT NULL);`;
    expect(make(sql, 'loans', 'books')).toEqual({ new: [], fk: '(book_id) → (id)' });
  });

  it('does not take a column of another foreign key', () => {
    const sql = `CREATE TABLE users (${id});\nCREATE TABLE loans (${id}, user_id INT, FOREIGN KEY (user_id) REFERENCES users (id));`;
    expect(make(sql, 'loans', 'users')?.new).toEqual(['user_id2 INT NOT NULL']);
  });

  it('goes by the names the schema uses', () => {
    const owner = `CREATE TABLE users (${id});\nCREATE TABLE books (${id}, owner_id INT, FOREIGN KEY (owner_id) REFERENCES users (id));\nCREATE TABLE loans (${id});`;
    expect(make(owner, 'loans', 'users')?.new).toEqual(['owner_id INT NOT NULL']);
    const camel = `CREATE TABLE books (${id}, shelfNo INT, printedOn DATE);\nCREATE TABLE loans (${id});`;
    expect(make(camel, 'loans', 'books')?.new).toEqual(['bookId INT NOT NULL']);
    const named = 'CREATE TABLE books (book_no INT PRIMARY KEY);\nCREATE TABLE loans (id INT);';
    expect(make(named, 'loans', 'books')?.new).toEqual(['book_no INT NOT NULL']);
    const japanese = readFileSync('test/fixtures/japanese.sql', 'utf8');
    expect(make(japanese, '章', '作家')?.new).toEqual(['作家ID BIGINT UNSIGNED NOT NULL']);
  });

  it('makes a tree of a table with itself', () => {
    const sql = `CREATE TABLE categories (${id});`;
    expect(make(sql, 'categories', 'categories')).toEqual({
      new: ['parent_id INT'],
      fk: '(parent_id) → (id)',
    });
  });

  it('takes along the column that every key has, and all columns of a key', () => {
    const library = readFileSync('test/fixtures/library.sql', 'utf8');
    expect(make(library, 'member_codes', 'members')).toEqual({
      new: ['member_id BIGINT UNSIGNED NOT NULL'],
      fk: '(tenant_id, member_id) → (tenant_id, ID)',
    });
    const two = `CREATE TABLE chapters (book_id INT, number INT, PRIMARY KEY (book_id, number));\nCREATE TABLE notes (${id});`;
    expect(make(two, 'notes', 'chapters')).toEqual({
      new: ['book_id INT NOT NULL', 'chapter_number INT NOT NULL'],
      fk: '(book_id, chapter_number) → (book_id, number)',
    });
  });

  it('references a UNIQUE key when asked to, and nothing where there is no key', () => {
    const sql = `CREATE TABLE books (${id}, isbn CHAR(13) UNIQUE, title TEXT);\nCREATE TABLE loans (${id});\nCREATE TABLE logs (line TEXT);`;
    expect(make(sql, 'loans', 'books', 'isbn')?.new).toEqual(['book_isbn CHAR(13) NOT NULL']);
    expect(make(sql, 'loans', 'books', 'title')).toBeNull();
    expect(make(sql, 'loans', 'logs')).toBeNull();
  });
});

describe('tablesWith', () => {
  it('has the new column and its foreign key, and leaves the other tables as they are', () => {
    const view = toView(
      parseSchema(
        `CREATE TABLE books (${id});
CREATE TABLE loans (${id}, member_id INT, FOREIGN KEY (member_id) REFERENCES members (id));
CREATE TABLE members (${id});`,
      ),
      '',
      1,
    );
    const r = referenceTo(view.tables, 'loans', 'books', null);
    const trial = tablesWith(view, r ? opsOf(r) : []);
    expect(trial).toMatchObject({ table: 'loans', columns: ['book_id'], fkId: 'foreign:1' });
    const [books, loans, members] = trial?.tables ?? [];
    expect([books, members]).toEqual([view.tables[0], view.tables[2]]);
    expect(loans?.columns.map((c) => c.name)).toEqual(['id', 'member_id', 'book_id']);
    expect(loans?.foreignKeys.map((f) => f.refTable)).toEqual(['members', 'books']);
    expect(loans?.foreignKeys[1]?.cardinality).toEqual({
      child: 'zeroOrMany',
      parent: 'one',
      identifying: false,
    });
  });
});
