// Starts DBdialog on a copy of a schema, opens it in a browser, and hands the
// page to a script of yours:
//
//   node .claude/skills/verify/drive.mjs <script.mjs>
//     [--schema test/fixtures/library.sql] [--size 1280x800] [--lang ja] [--theme dark]
//
// The script's default export gets { page, file, read, table, row, middle,
// drag, picture }; SKILL.md has an example. Errors of the page are printed.

import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    schema: { type: 'string', default: join(root, 'test/fixtures/library.sql') },
    size: { type: 'string', default: '1280x800' },
    lang: { type: 'string', default: 'en' },
    theme: { type: 'string', default: 'light' },
  },
});
if (!positionals[0]) throw new Error('which script? see the top of this file');

const freePort = () =>
  new Promise((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

/** The installed Chrome, Playwright's own, or the one that Claude's cloud machines have. */
async function browser() {
  const ways = [{ channel: 'chrome' }, {}, { executablePath: '/opt/pw-browsers/chromium' }];
  for (const way of ways) {
    const b = await chromium.launch(way).catch(() => null);
    if (b) return b;
  }
  throw new Error('no browser: install Chrome, or run "npx playwright install chromium"');
}

const home = mkdtempSync(join(tmpdir(), 'dbdialog-verify-'));
const file = join(home, 'schema.sql');
copyFileSync(values.schema, file);
const pictures = join(root, 'test-results/verify');
mkdirSync(pictures, { recursive: true });
const url = `http://127.0.0.1:${await freePort()}`;
const server = spawn(
  process.execPath,
  [join(root, 'dist/cli.mjs'), file, '--port', new URL(url).port, '--lang', values.lang],
  { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, DBDIALOG_HOME: home } },
);
const b = await browser();
try {
  const [width, height] = values.size.split('x').map(Number);
  const page = await b.newPage({
    viewport: { width, height },
    colorScheme: values.theme === 'dark' ? 'dark' : 'light',
  });
  page.on('pageerror', (e) => console.log('ERROR IN THE PAGE:', e.message));
  page.on('console', (m) => m.type() === 'error' && console.log('CONSOLE:', m.text()));
  for (let i = 0; ; i++) {
    const up = await page.goto(url).catch(() => null);
    if (up?.ok()) break;
    if (i > 50) throw new Error('the server does not answer: was "npm run build" run?');
    await page.waitForTimeout(100);
  }
  await page.locator('.app[data-fitted="true"]').waitFor();

  const table = (name) => page.locator(`.react-flow__node[data-id="${name}"]`);
  const middle = async (on) => {
    const r = await on.boundingBox();
    const [x, y] = r ? [r.x + r.width / 2, r.y + r.height / 2] : [-1, -1];
    if (x < 0 || y < 0 || x > width || y > height)
      throw new Error(`not on the screen: ${on} (zoom out first, or make the window larger)`);
    return [x, y];
  };
  const { default: script } = await import(pathToFileURL(resolve(positionals[0])));
  await script({
    page,
    file,
    /** The file as it is now: what an edit really wrote. */
    read: () => readFileSync(file, 'utf8'),
    table,
    row: (name, column) => table(name).locator(`.trow[data-column="${column}"]`),
    middle,
    /** Presses at one place, moves to another and lets go, as a hand does. */
    drag: async (from, to) => {
      const [x, y] = await middle(from);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 5, y + 5); // React Flow drops the first step of a drag.
      await page.mouse.move(...(await middle(to)), { steps: 8 });
      await page.mouse.up();
    },
    picture: async (name) => {
      const path = join(pictures, `${name}.png`);
      await page.screenshot({ path });
      console.log('picture:', path);
    },
  });
} finally {
  server.kill();
  await b.close();
  rmSync(home, { recursive: true, force: true });
}
