import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { lintCommand, mermaidCommand } from '../src/server/commands';
import { fixture } from './helpers';

describe('dbdialog lint', () => {
  it('passes a clean schema with exit code 0', () => {
    const r = lintCommand('marketplace.sql', fixture('marketplace.sql'), false);
    expect(r.exitCode).toBe(0);
    // SET statements are notes, which never fail the check.
    expect(r.output.trim().split('\n').at(-1)).toBe('No problems.');
  });

  it('reports problems with file:line:column and exits with 1', () => {
    const r = lintCommand('edge-cases.sql', fixture('edge-cases.sql'), false);
    expect(r.exitCode).toBe(1);
    expect(r.output).toMatch(
      /^edge-cases\.sql:\d+:\d+ {2}warning {2}inline-references-ignored {2}MySQL 8\.0 ignores/m,
    );
    expect(r.output.trim().split('\n').at(-1)).toMatch(/^1 error, 1 warning\.$/);
  });

  it('gives agents JSON', () => {
    const sql =
      'CREATE TABLE p (id BIGINT UNSIGNED PRIMARY KEY);\nCREATE TABLE c (pid BIGINT, FOREIGN KEY (pid) REFERENCES p (id));\n';
    const r = lintCommand('schema.sql', sql, true);
    const body = JSON.parse(r.output) as {
      errors: number;
      diagnostics: { code: string; line: number; message: string }[];
    };
    expect(r.exitCode).toBe(1);
    expect(body.errors).toBe(1);
    expect(body.diagnostics[0]).toMatchObject({ code: 'fk-type-mismatch', line: 2 });
    expect(body.diagnostics[0]?.message).toContain('differ in UNSIGNED');
  });
});

describe('dbdialog mermaid', () => {
  it('draws cardinality from the DDL', () => {
    const out = mermaidCommand(fixture('library.sql')).output;
    expect(out.startsWith('erDiagram\n')).toBe(true);
    // delivery_method_id may be NULL, so a loan has zero or one delivery method (MATCH SIMPLE).
    expect(out).toContain(
      'delivery_methods |o..o{ loans : "tenant_id, delivery_method_id, delivery_kind"',
    );
    expect(out).toContain('tenants ||..o{ members : "tenant_id"');
    // Types are rewritten to what mermaid accepts.
    expect(out).toContain('    BIGINT_UNSIGNED ID PK');
    expect(out).toContain('    DECIMAL(15-0) fee');
  });

  it('leaves out an inline REFERENCES, which creates no foreign key', () => {
    const out = mermaidCommand(fixture('edge-cases.sql')).output;
    expect(out).not.toMatch(/other .* "my table"/);
    expect(out).toContain('"my table" {');
  });
});

describe('a file that is not UTF-8', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbdialog-commands-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  // 表 in Shift_JIS: its second byte is a backslash.
  const shiftJis = "CREATE TABLE t (\n  id INT PRIMARY KEY COMMENT '\x95\x5c'\n);\n";
  writeFileSync(join(dir, 'sjis.sql'), shiftJis, 'latin1');
  // As PowerShell's ">" writes it.
  writeFileSync(join(dir, 'utf16.sql'), '\ufeffCREATE TABLE t (id INT);\n', 'utf16le');

  for (const command of ['lint', 'mermaid', 'snapshot'])
    for (const [name, line] of [
      ['sjis.sql', 2],
      ['utf16.sql', 1],
    ] as const)
      it(`is refused by dbdialog ${command}: ${name}`, () => {
        const r = spawnSync(
          process.execPath,
          ['--import', 'tsx', 'src/server/cli.ts', command, join(dir, name)],
          { encoding: 'utf8' },
        );
        expect(r.stderr).toMatch(
          new RegExp(`^dbdialog: .*${name} is not UTF-8 \\(line ${line}\\)`),
        );
        expect(r.stdout).toBe('');
        expect(r.status).toBe(1);
        expect(readdirSync(dir).sort()).toEqual(['sjis.sql', 'utf16.sql']);
      });
});
