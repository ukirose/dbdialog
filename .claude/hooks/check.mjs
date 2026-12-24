// Claude Code runs this when Claude is about to stop (.claude/settings.json).
// When the code has changed since the checks last passed, it runs them, and
// has Claude go on when one fails. Only the fast ones, about 5 seconds: the
// browser tests are for CI, and looking at the page is for the verify skill.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHECKS = {
  'npm run lint': ['@biomejs/biome/bin/biome', 'check', '.'],
  'npm run typecheck': ['typescript/bin/tsc', '--noEmit'],
  'npm test': ['vitest/vitest.mjs', 'run'],
};
/** All that the checks read, and nothing else: a change to the README runs nothing. */
const CODE = ['src', 'test', 'e2e', 'scripts', '.claude', '*.json', '*.ts'];
/** The end of the output says what failed. */
const LINES = 60;

const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
const say = (output) => {
  process.stdout.write(`${JSON.stringify(output)}\n`);
  process.exit(0);
};

const project = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const git = (dir, ...args) =>
  spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout ?? '';

/** Where Claude works: another worktree of this project, or the one it started in. */
function checkout() {
  const top = input.cwd ? git(input.cwd, 'rev-parse', '--show-toplevel').trim() : '';
  const common = (dir) => resolve(dir, git(dir, 'rev-parse', '--git-common-dir').trim());
  return top && common(top) === common(project) ? top : project;
}

const dir = checkout();
const files = git(dir, 'ls-files', '-coz', '--exclude-standard', '--', ...CODE)
  .split('\0')
  .filter((f) => f && existsSync(join(dir, f)));
const hash = createHash('sha256');
for (const f of [...new Set(files)].sort())
  hash.update(`${f}\0`).update(readFileSync(join(dir, f)));
const code = hash.digest('hex');

const memory = resolve(dir, git(dir, 'rev-parse', '--git-path', 'claude-check.json').trim());
let known = {};
try {
  known = JSON.parse(readFileSync(memory, 'utf8'));
} catch {
  // Not checked yet.
}
if (known.passed === code) process.exit(0);
// Told already, and nothing has changed since: telling again would not help, and never end.
if (known.failed === code)
  say({ systemMessage: `Still failing, as reported before: ${known.names.join(', ')}` });

if (!existsSync(join(dir, 'node_modules'))) {
  if (git(dir, 'status', '--porcelain', '--', ...CODE).trim())
    say({ systemMessage: 'The code has changed, but it was not checked: run "npm ci" first.' });
  process.exit(0);
}

const run = ([name, [bin, ...args]]) =>
  new Promise((done) => {
    const child = spawn(process.execPath, [join(dir, 'node_modules', bin), ...args], {
      cwd: dir,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('error', (e) => done({ name, ok: false, output: String(e) }));
    child.on('close', (status) => done({ name, ok: status === 0, output }));
  });
const failed = (await Promise.all(Object.entries(CHECKS).map(run))).filter((r) => !r.ok);
const names = failed.map((r) => r.name);
writeFileSync(memory, JSON.stringify(failed.length ? { failed: code, names } : { passed: code }));
if (failed.length === 0) process.exit(0);

const tail = (text) => text.trimEnd().split('\n').slice(-LINES).join('\n');
say({
  decision: 'block',
  reason: [
    `The code as it is now fails: ${names.join(', ')}. Fix the cause before you stop, not the check.`,
    'If it has to stay so for now, stop again without a change, and tell the user what fails and why.',
    ...failed.map((r) => `\n$ ${r.name}\n${tail(r.output)}`),
  ].join('\n'),
});
