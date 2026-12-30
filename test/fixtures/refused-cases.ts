// What MySQL 8.0 accepts and refuses in columns, keys and constraints, with the
// error it gives and the problem DBdialog must report. Recorded from MySQL
// 8.0.46 on 2026-12-24; `npm run verify:mysql` replays them.

export interface RefusedCase {
  name: string;
  sql: string;
  mysqlError: number | null;
  lint: string | null;
}

const P = 'CREATE TABLE p (id INT PRIMARY KEY, x INT, KEY (id, x));\n';
const child = (body: string) => `${P}CREATE TABLE c (${body});\n`;
const table = (body: string, options = '') => `CREATE TABLE c (${body})${options};\n`;
const REF = 'FOREIGN KEY (a) REFERENCES p (id)';

export const REFUSED_CASES: RefusedCase[] = [
  // A type MySQL does not know, or that lacks its length.
  { name: 'unknown type', sql: table('a STRING'), mysqlError: 1064, lint: 'unknown-type' },
  { name: 'DOUBLE PRECISION', sql: table('a DOUBLE PRECISION'), mysqlError: null, lint: null },
  { name: 'LONG VARCHAR', sql: table('a LONG VARCHAR'), mysqlError: null, lint: null },
  { name: 'BIT', sql: table('a BIT(3)'), mysqlError: null, lint: null },
  { name: 'POINT', sql: table('a POINT'), mysqlError: null, lint: null },
  { name: 'VARCHAR alone', sql: table('a VARCHAR'), mysqlError: 1064, lint: 'type-needs-length' },
  {
    name: 'VARBINARY alone',
    sql: table('a VARBINARY'),
    mysqlError: 1064,
    lint: 'type-needs-length',
  },
  { name: 'ENUM alone', sql: table('a ENUM'), mysqlError: 1064, lint: 'type-needs-length' },
  { name: 'CHAR alone', sql: table('a CHAR'), mysqlError: null, lint: null },
  // AUTO_INCREMENT
  {
    name: 'AUTO_INCREMENT on VARCHAR',
    sql: table('a VARCHAR(9) AUTO_INCREMENT PRIMARY KEY'),
    mysqlError: 1063,
    lint: 'auto-increment-type',
  },
  {
    name: 'AUTO_INCREMENT on DECIMAL',
    sql: table('a DECIMAL(9,0) AUTO_INCREMENT PRIMARY KEY'),
    mysqlError: 1063,
    lint: 'auto-increment-type',
  },
  {
    name: 'AUTO_INCREMENT on FLOAT',
    sql: table('a FLOAT AUTO_INCREMENT PRIMARY KEY'),
    mysqlError: null,
    lint: null,
  },
  {
    name: 'AUTO_INCREMENT without a key',
    sql: table('id INT PRIMARY KEY, a INT AUTO_INCREMENT'),
    mysqlError: 1075,
    lint: 'auto-increment-key',
  },
  {
    name: 'AUTO_INCREMENT with an index',
    sql: table('id INT PRIMARY KEY, a INT AUTO_INCREMENT, KEY (a)'),
    mysqlError: null,
    lint: null,
  },
  {
    name: 'AUTO_INCREMENT, UNIQUE',
    sql: table('id INT PRIMARY KEY, a INT AUTO_INCREMENT UNIQUE'),
    mysqlError: null,
    lint: null,
  },
  {
    name: 'AUTO_INCREMENT second in its key',
    sql: table('b INT, a INT AUTO_INCREMENT, PRIMARY KEY (b, a)'),
    mysqlError: 1075,
    lint: 'auto-increment-key',
  },
  {
    name: 'the same in MyISAM',
    sql: table('b INT, a INT AUTO_INCREMENT, PRIMARY KEY (b, a)', ' ENGINE=MyISAM'),
    mysqlError: null,
    lint: null,
  },
  {
    name: 'two AUTO_INCREMENT',
    sql: table('a INT AUTO_INCREMENT PRIMARY KEY, b INT AUTO_INCREMENT UNIQUE'),
    mysqlError: 1075,
    lint: 'auto-increment-key',
  },
  // DEFAULT
  {
    name: 'AUTO_INCREMENT with DEFAULT',
    sql: table('a INT DEFAULT 1 AUTO_INCREMENT PRIMARY KEY'),
    mysqlError: 1067,
    lint: 'default-refused',
  },
  {
    name: 'NOT NULL DEFAULT NULL',
    sql: table('a INT NOT NULL DEFAULT NULL'),
    mysqlError: 1067,
    lint: 'default-refused',
  },
  {
    name: 'primary key DEFAULT NULL',
    sql: table('a INT DEFAULT NULL PRIMARY KEY'),
    mysqlError: 1067,
    lint: 'default-refused',
  },
  { name: 'DEFAULT NULL', sql: table('a INT DEFAULT NULL'), mysqlError: null, lint: null },
  {
    name: 'TEXT DEFAULT text',
    sql: table("a TEXT DEFAULT 'x'"),
    mysqlError: 1101,
    lint: 'default-refused',
  },
  {
    name: 'JSON DEFAULT text',
    sql: table("a JSON DEFAULT '{}'"),
    mysqlError: 1101,
    lint: 'default-refused',
  },
  {
    name: 'TEXT DEFAULT expression',
    sql: table("a TEXT DEFAULT ('x')"),
    mysqlError: null,
    lint: null,
  },
  { name: 'TEXT DEFAULT NULL', sql: table('a TEXT DEFAULT NULL'), mysqlError: null, lint: null },
  // Keys
  {
    name: 'UNIQUE on TEXT',
    sql: table('a TEXT, UNIQUE (a)'),
    mysqlError: 1170,
    lint: 'key-blob-column',
  },
  {
    name: 'UNIQUE on the start of a TEXT',
    sql: table('a TEXT, UNIQUE (a(9))'),
    mysqlError: null,
    lint: null,
  },
  {
    name: 'FULLTEXT on TEXT',
    sql: table('a TEXT, FULLTEXT KEY (a)'),
    mysqlError: null,
    lint: null,
  },
  {
    name: 'primary key on TEXT',
    sql: table('a TEXT PRIMARY KEY'),
    mysqlError: 1170,
    lint: 'key-blob-column',
  },
  {
    name: 'index on the start of a JSON',
    sql: table('a JSON, KEY (a(9))'),
    mysqlError: 3152,
    lint: 'key-blob-column',
  },
  {
    name: 'primary key that allows NULL',
    sql: table('a INT NULL, PRIMARY KEY (a)'),
    mysqlError: 1171,
    lint: 'primary-key-null',
  },
  {
    name: 'primary key on VIRTUAL',
    sql: table('b INT, a INT AS (b) VIRTUAL, PRIMARY KEY (a)'),
    mysqlError: 3106,
    lint: 'primary-key-virtual',
  },
  {
    name: 'primary key on STORED',
    sql: table('b INT, a INT AS (b) STORED, PRIMARY KEY (a)'),
    mysqlError: null,
    lint: null,
  },
  // Actions of a foreign key
  {
    name: 'SET NULL, NOT NULL',
    sql: child(`a INT NOT NULL, ${REF} ON DELETE SET NULL`),
    mysqlError: 1830,
    lint: 'fk-set-null',
  },
  {
    name: 'ON UPDATE SET NULL, NOT NULL',
    sql: child(`a INT NOT NULL, ${REF} ON UPDATE SET NULL`),
    mysqlError: 1830,
    lint: 'fk-set-null',
  },
  {
    name: 'SET NULL in the primary key',
    sql: child(`a INT PRIMARY KEY, ${REF} ON DELETE SET NULL`),
    mysqlError: 1830,
    lint: 'fk-set-null',
  },
  {
    name: 'SET NULL',
    sql: child(`a INT, ${REF} ON DELETE SET NULL`),
    mysqlError: null,
    lint: null,
  },
  {
    name: 'SET DEFAULT, NOT NULL',
    sql: child(`a INT NOT NULL, ${REF} ON DELETE SET DEFAULT`),
    mysqlError: null,
    lint: null,
  },
  {
    name: 'CHECK and SET NULL',
    sql: child(`a INT, CHECK (a > 0), ${REF} ON DELETE SET NULL`),
    mysqlError: 3823,
    lint: 'fk-action-check',
  },
  {
    name: 'CHECK and ON UPDATE CASCADE',
    sql: child(`a INT, CHECK (a > 0), ${REF} ON UPDATE CASCADE`),
    mysqlError: 3823,
    lint: 'fk-action-check',
  },
  {
    name: 'CHECK and ON DELETE CASCADE',
    sql: child(`a INT, CHECK (a > 0), ${REF} ON DELETE CASCADE`),
    mysqlError: null,
    lint: null,
  },
  {
    name: 'CHECK on another column',
    sql: child(`a INT, b INT, CHECK (b > 0), ${REF} ON UPDATE CASCADE`),
    mysqlError: null,
    lint: null,
  },
  {
    name: 'CHECK with a unit spelled like the column',
    sql: child(
      "day INT, b DATE, CHECK (b + INTERVAL 1 DAY > '2026-01-01'), FOREIGN KEY (day) REFERENCES p (id) ON UPDATE CASCADE",
    ),
    mysqlError: null,
    lint: null,
  },
  // Names
  {
    name: 'two foreign keys of one name',
    sql: `${child(`a INT, CONSTRAINT f ${REF}`)}CREATE TABLE d (a INT, CONSTRAINT F ${REF});\n`,
    mysqlError: 1826,
    lint: 'duplicate-constraint',
  },
  {
    name: 'two CHECKs of one name',
    sql: `${table('a INT, CONSTRAINT f CHECK (a > 0)')}CREATE TABLE d (a INT, CONSTRAINT f CHECK (a > 0));\n`,
    mysqlError: 3822,
    lint: 'duplicate-constraint',
  },
  {
    name: 'a foreign key and a CHECK of one name',
    sql: child(`a INT, b INT, CONSTRAINT f CHECK (b > 0), CONSTRAINT f ${REF}`),
    mysqlError: null,
    lint: null,
  },
];
