import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';

const file = process.env.DBDIALOG_E2E_FILE as string;
const original = readFileSync('test/fixtures/library.sql', 'utf8');
const read = () => readFileSync(file, 'utf8');
/** The layout file; empty while it is not there, or only half written. */
const savedLayout = (): { tables?: Record<string, { w?: number }>; routes?: object } => {
  try {
    return JSON.parse(readFileSync(`${file}.layout.json`, 'utf8'));
  } catch {
    return {};
  }
};

test.beforeEach(async ({ page }) => {
  // Every test starts from the fixture, whatever the previous one wrote, in IE.
  if (read() !== original) writeFileSync(file, original);
  await page.request.put('/api/layout', {
    headers: { 'X-Dbdialog': '1' },
    data: { notation: 'ie' },
  });
  await expect
    .poll(async () => {
      const state = await (await page.request.get('/api/state')).json();
      const tables = state.schema.tables as { sql: string }[];
      return tables.length === 7 && tables.every((t) => original.includes(t.sql));
    })
    .toBe(true);
  await page.goto('/');
  await expect(page.locator('.react-flow__node')).toHaveCount(7);
  // The first "fit view" moves every box; measure handles only after it.
  await expect(page.locator('.app[data-fitted="true"]')).toBeVisible();
});

const node = (page: Page, name: string) => page.locator(`.react-flow__node[data-id="${name}"]`);

const rowOf = (page: Page, table: string, column: string) =>
  node(page, table).locator(`.trow[data-column="${column}"]`);

/**
 * Waits until the view is at rest. Fitting it and zooming in to edit move it for
 * a while, and a click meanwhile can miss: Playwright aims before it presses.
 */
const still = (page: Page) =>
  page.locator('.react-flow__viewport').evaluate(
    (el) =>
      new Promise<void>((done) => {
        let last = '';
        let since = 0;
        const look = (now: number) => {
          if (el.style.transform !== last) since = now;
          last = el.style.transform;
          if (now - since > 250) done();
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
  );

/** Chooses in the "Display" menu of the bar at the bottom. */
async function display(
  page: Page,
  role: 'menuitem' | 'menuitemradio' | 'menuitemcheckbox',
  name: string,
) {
  await page.getByRole('button', { name: 'Display' }).click();
  await page.getByRole(role, { name }).click();
}

/** Switches the language, under "?". */
async function speak(page: Page, name: 'English' | '日本語') {
  await page.keyboard.press('?');
  await page.getByRole('button', { name }).click();
  await page.keyboard.press('Escape');
}

/** Opens the sidebar by hand: it stays, also with nothing chosen. */
const openSidebar = (page: Page) => page.getByRole('button', { name: 'Open the sidebar' }).click();

/** Starts a foreign key at a column; the next click names its other end. */
async function linkFrom(page: Page, table: string, column: string) {
  await rowOf(page, table, column).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Make a foreign key…' }).click();
  await expect(page.locator('.line-preview')).toBeVisible();
}

test('the page says that it is ready once the diagram is in place', async ({ page }) => {
  // The tests here wait for that before they measure where things are.
  await page.addInitScript(() => {
    const at = () => document.querySelector<HTMLElement>('.react-flow__viewport')?.style.transform;
    const seen = window as { placeWhenReady?: string };
    new MutationObserver(() => {
      if (document.querySelector('.app[data-fitted="true"]')) seen.placeWhenReady ??= at();
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await page.reload();
  await expect(page.locator('.app[data-fitted="true"]')).toBeVisible();
  await page.waitForTimeout(300);
  const place = await page.locator('.react-flow__viewport').evaluate((el) => el.style.transform);
  expect(await page.evaluate(() => (window as { placeWhenReady?: string }).placeWhenReady)).toBe(
    place,
  );
});

test('a comment typed in place rewrites only that part of schema.sql', async ({ page }) => {
  const before = read();
  const row = node(page, 'loans').locator('.trow[data-column="status"]');
  await row.locator('.cell-name').dblclick();
  await expect(row.locator('.cell-name .cell-input')).toBeFocused();
  // Tab goes from the name to the comment of the same row.
  await row.locator('.cell-name .cell-input').press('Tab');
  const comment = row.locator('.cell-comment .cell-input');
  await expect(comment).toBeFocused();
  await comment.fill('Stage of the loan');
  await comment.press('Enter');
  await expect
    .poll(read)
    .toBe(
      before.replace(
        "status             VARCHAR(6) NOT NULL DEFAULT 'new',",
        "status             VARCHAR(6) NOT NULL DEFAULT 'new' COMMENT 'Stage of the loan',",
      ),
    );
});

test('an edit made to the file shows up in the diagram without a reload', async ({ page }) => {
  writeFileSync(
    file,
    read().replace(
      '  name VARCHAR(100) NOT NULL,\n  PRIMARY KEY (ID)',
      '  name VARCHAR(100) NOT NULL,\n  created_at DATETIME NULL,\n  PRIMARY KEY (ID)',
    ),
  );
  await expect(node(page, 'tenants')).toContainText('created_at');
});

test('a late answer to an edit does not hide what the file got meanwhile', async ({ page }) => {
  let answer = () => {};
  const held = new Promise<void>((done) => {
    answer = done;
  });
  await page.route('**/api/ops', async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await rowOf(page, 'loans', 'fee').locator('.cell-type').dblclick();
  await page.locator('.cell-input').fill('DECIMAL(9,2)');
  await page.keyboard.press('Enter');
  await expect.poll(read).toContain('DECIMAL(9,2)');
  writeFileSync(file, `${read()}CREATE TABLE extra (id INT);\n`);
  await expect(node(page, 'extra')).toBeVisible();
  const answered = page.waitForResponse('**/api/ops');
  answer();
  await answered;
  // The edit can be undone once its answer is there.
  const bar = page.getByRole('toolbar', { name: 'View' });
  await expect(bar.getByRole('button', { name: 'Undo' })).toBeEnabled();
  await expect(node(page, 'extra')).toBeVisible();
});

test('an edit shows after a restart of the server, before the page is connected again', async ({
  page,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'dbdialog-restart-'));
  const schema = join(dir, 'schema.sql');
  writeFileSync(schema, 'CREATE TABLE a (id INT);\n');
  const url = 'http://127.0.0.1:4398';
  const start = async () => {
    const server = spawn(process.execPath, ['dist/cli.mjs', schema, '--port', '4398'], {
      env: { ...process.env, DBDIALOG_HOME: dir },
    });
    await expect(async () => {
      expect((await page.request.get(`${url}/api/state`)).ok()).toBe(true);
    }).toPass();
    return server;
  };
  const type = async (text: string) => {
    await rowOf(page, 'a', 'id').locator('.cell-type').dblclick();
    await page.locator('.cell-input').fill(text);
    await page.keyboard.press('Enter');
    await expect(rowOf(page, 'a', 'id').locator('.cell-type')).toHaveText(text);
  };
  let server = await start();
  try {
    await page.goto(url);
    await expect(page.locator('.app[data-fitted="true"]')).toBeVisible();
    await type('BIGINT');
    await type('SMALLINT');
    await page.route('**/api/events', (route) => route.abort());
    server.kill();
    await expect(page.getByText('Disconnected')).toBeVisible();
    server = await start(); // It counts the versions of the file from the start again.
    await type('TINYINT');
  } finally {
    server.kill();
  }
});

test('a file that is not UTF-8 shows, and keeps its bytes until it is saved as UTF-8', async ({
  page,
}) => {
  const fee = rowOf(page, 'loans', 'fee');
  const type = async (text: string) => {
    await fee.locator('.cell-type').dblclick();
    await page.locator('.cell-input').fill(text);
    await page.keyboard.press('Enter');
  };
  await type('DECIMAL(9,2)');
  await expect.poll(read).toContain('DECIMAL(9,2)');
  await expect(page.locator('.cell-input')).toHaveCount(0);
  const edited = read();
  // 注文 in Shift_JIS, on a line of its own at the end.
  const shiftJis = Buffer.from(`${edited}-- \x92\x8d\x95\xb6\n`, 'latin1');
  writeFileSync(file, shiftJis);
  const reason = `is not UTF-8. The first error is on line ${edited.split('\n').length}.`;
  const banner = page.locator('.banner');
  await expect(banner).toContainText(reason);
  await expect(page.locator('.react-flow__node')).toHaveCount(7);
  await still(page); // Editing zooms in.
  await type('DECIMAL(8,2)');
  const toast = page.getByRole('alert');
  await expect(toast).toContainText(reason);
  await page.keyboard.press('Escape');
  await toast.getByRole('button').click();
  await expect(toast).toHaveCount(0);
  const back = page.getByRole('toolbar', { name: 'View' }).getByRole('button', { name: 'Undo' });
  await back.click();
  await expect(toast).toContainText(reason);
  expect(readFileSync(file)).toEqual(shiftJis);
  writeFileSync(file, `${edited}-- 注文\n`);
  await expect(banner).toHaveCount(0);
  await back.click(); // Not lost by the try before.
  await expect.poll(read).toBe(`${original}-- 注文\n`);
});

test('a column that a generated column uses is not deleted, and the reason is there', async ({
  page,
}) => {
  const remove = async (table: string, column: string) => {
    await rowOf(page, table, column).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete this column' }).click();
  };
  await remove('member_codes', 'deleted_at');
  await expect(page.getByRole('alert')).toContainText(
    `Can't delete "deleted_at". It's used in generated column expressions for alive.`,
  );
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(read()).toBe(original);
  // What goes with it is still asked about.
  await remove('loans', 'fee');
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('two columns are joined by two clicks, and the foreign key is written at once', async ({
  page,
}) => {
  const before = read();
  await linkFrom(page, 'member_codes', 'tenant_id');
  await rowOf(page, 'tenants', 'ID').click();
  await expect
    .poll(read)
    .toBe(
      before.replace(
        '  UNIQUE KEY (tenant_id, code, alive)\n);',
        '  UNIQUE KEY (tenant_id, code, alive),\n  FOREIGN KEY (tenant_id) REFERENCES tenants (ID)\n);',
      ),
    );
  await expect(page.getByRole('status')).toContainText('tenants (ID)');
});

test('one column of a composite key brings the others by name, and Undo takes it back', async ({
  page,
}) => {
  const memoEnd = '  loan_id   BIGINT UNSIGNED NOT NULL,\n  PRIMARY KEY (ID)\n);\n';
  writeFileSync(
    file,
    `${read()}\nCREATE TABLE loan_notes (\n  ID         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,\n  tenant_id BIGINT UNSIGNED NOT NULL,\n${memoEnd}`,
  );
  await expect(page.locator('.react-flow__node')).toHaveCount(8);
  await page.getByRole('button', { name: 'Fit view' }).click();
  await still(page);
  const before = read();
  // Backwards, from the referenced column: the direction is still right.
  await linkFrom(page, 'loans', 'ID');
  await rowOf(page, 'loan_notes', 'loan_id').click();
  await expect
    .poll(read)
    .toBe(
      before.replace(
        memoEnd,
        '  loan_id   BIGINT UNSIGNED NOT NULL,\n  PRIMARY KEY (ID),\n  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans (tenant_id, ID)\n);\n',
      ),
    );
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(read).toBe(before);
});

test('while a foreign key is made, the diagram shows what a click will write', async ({ page }) => {
  const before = read();
  const says = page.locator('.line-preview');
  const line = page.locator('.new-line path');
  const chosen = page.locator('.fk-edge.is-active');
  await linkFrom(page, 'loans', 'member_id');
  await page.mouse.move(...(await emptyPlace(page)), { steps: 4 });
  await expect(says).toHaveText('Foreign key: click the other column or table (Esc to stop)');
  // As the finished lines are: dashed, square, and on the grid.
  await expect(line).toHaveCSS('stroke-dasharray', '5px, 4px');
  const path = (await line.getAttribute('d')) ?? '';
  const points = [...path.matchAll(/(?:M|L|Q [^ ]+) ([-\d.]+),([-\d.]+)/g)].map((m) => [
    Number(m[1]),
    Number(m[2]),
  ]);
  const [x, y] = points.at(-1) as [number, number];
  expect([x % 12, y % 12].map(Math.abs)).toEqual([0, 0]);
  await expect(chosen).toHaveCount(0);

  // Over a column it can end at: the foreign key itself, as it will be.
  await rowOf(page, 'tenants', 'ID').hover();
  await expect(says).toHaveText('Foreign key loans (member_id) → tenants (ID)');
  await expect(line).toHaveCount(0);
  await expect(chosen).toHaveCount(1);
  // Completed by name it is one the file has; with Alt it is another.
  await rowOf(page, 'members', 'ID').hover();
  await expect(says).toHaveText('That foreign key is already there.');
  await expect(chosen).toHaveCount(0);
  await page.keyboard.down('Alt');
  await expect(says).toHaveText('Foreign key loans (member_id) → members (ID)');
  await page.keyboard.up('Alt');
  await expect(says).toHaveText('That foreign key is already there.');

  await rowOf(page, 'tenants', 'ID').hover();
  await expect(chosen).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(says).toHaveCount(0);
  await expect(chosen).toHaveCount(0);
  expect(read()).toBe(before);
});

test('what MySQL refuses cannot be chosen, and the reason is there', async ({ page }) => {
  const before = read();
  const says = page.locator('.line-preview');
  const row = (table: string, column: string) => rowOf(page, table, column);
  // From a VARCHAR: no number can be its other end.
  await linkFrom(page, 'loans', 'status');
  await expect(row('members', 'ID')).toHaveClass(/is-out/);
  await expect(row('delivery_methods', 'kind')).not.toHaveClass(/is-out/);
  await expect(row('loans', 'status')).not.toHaveClass(/is-out/);
  await row('members', 'ID').hover();
  await expect(says).toHaveText('VARCHAR(6) and BIGINT UNSIGNED cannot be joined');
  // A click there does nothing: another column can be clicked.
  await row('members', 'ID').click();
  await expect(says).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(row('members', 'ID')).not.toHaveClass(/is-out/);
  // There is no other DECIMAL.
  await linkFrom(page, 'loans', 'fee');
  await page.mouse.move(...(await emptyPlace(page)), { steps: 4 });
  await expect(says).toHaveText('No column can be joined to this one');
  await page.keyboard.press('Escape');
  // From a number: to a key only.
  await linkFrom(page, 'loan_files', 'loan_id');
  await expect(row('members', 'ID')).not.toHaveClass(/is-out/);
  await expect(row('loans', 'address_id')).toHaveClass(/is-out/);
  await row('loans', 'address_id').hover();
  await expect(says).toHaveText('address_id of loans is neither a primary key nor UNIQUE');
  await page.keyboard.press('Escape');
  expect(read()).toBe(before);

  // In the menu of a row, and in the sidebar.
  await row('members', 'name').click({ button: 'right' });
  const auto = page.getByRole('menuitemcheckbox', { name: 'AUTO_INCREMENT' });
  await expect(auto).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByRole('menuitemcheckbox', { name: 'UNIQUE' })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.keyboard.press('Escape');
  await row('members', 'ID').click({ button: 'right' });
  await expect(page.getByRole('menuitemcheckbox', { name: 'Primary key' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.keyboard.press('Escape');
  const actions = page.locator('#dbdialog-panel').getByLabel('ON DELETE').first();
  const off = actions.locator('option:disabled');
  await expect(off).toHaveText(['SET NULL (the column is NOT NULL)']);
});

test('joined columns change their type together, and a type MySQL lacks is refused', async ({
  page,
}) => {
  const before = read();
  const type = node(page, 'member_addresses').locator('.trow[data-column="ID"] .cell-type');
  const write = async (text: string) => {
    await type.dblclick();
    await page.locator('.cell-input').fill(text);
    await page.keyboard.press('Enter');
  };
  await write('NUMBER');
  await expect(page.getByRole('alert')).toContainText('MySQL has no type NUMBER');
  expect(read()).toBe(before);
  await write('INT UNSIGNED');
  await expect(page.getByRole('status')).toContainText('the 2 columns that are joined');
  await expect.poll(read).toContain('address_id         INT UNSIGNED NULL');
  await page.keyboard.press('Control+z');
  await expect.poll(read).toBe(before);
});

test('a foreign key can bring its column, which shows before it is written', async ({ page }) => {
  const before = read();
  const says = page.locator('.line-preview');
  const column = rowOf(page, 'member_codes', 'member_id');
  const written = async () => {
    await expect
      .poll(read)
      .toMatch(
        /CREATE TABLE member_codes \([^;]*\n {2}member_id +BIGINT UNSIGNED NOT NULL,\n[^;]* FOREIGN KEY \(tenant_id, member_id\) REFERENCES members \(tenant_id, ID\)/,
      );
    await expect(column).toBeVisible();
    await page.keyboard.press('Control+z'); // Both at once.
    await expect.poll(read).toBe(before);
    await expect(column).toHaveCount(0);
  };
  // From the table that gets it, to the one it references.
  await node(page, 'member_codes').locator('.thead-name').click();
  await node(page, 'member_codes').getByRole('button', { name: 'Foreign key' }).click();
  await expect(says).toHaveText('Foreign key: click the table it references (Esc to stop)');
  await node(page, 'members').locator('.thead-name').hover();
  await expect(says).toHaveText(
    'Foreign key member_codes (tenant_id, member_id) → members (tenant_id, ID) New column: member_id BIGINT UNSIGNED',
    { useInnerText: true },
  );
  await expect(column).toBeVisible();
  // The label leaves the row in sight that the line ends at.
  const label = await says.boundingBox();
  const key = await rowOf(page, 'members', 'ID').boundingBox();
  expect((label?.y ?? 0) + (label?.height ?? 0)).toBeLessThan(key?.y ?? 0);
  await page.mouse.move(...(await emptyPlace(page)), { steps: 4 });
  await expect(column).toHaveCount(0);
  expect(read()).toBe(before);
  await node(page, 'members').locator('.thead-name').click();
  await written();

  // From the key, to the table that gets the column.
  await linkFrom(page, 'members', 'ID');
  await node(page, 'member_codes').locator('.thead-name').hover();
  await expect(says).toContainText('New column: member_id');
  await expect(column).toBeVisible();
  await node(page, 'member_codes').locator('.thead-name').click();
  await written();
});

test('a renamed column keeps its lines', async ({ page }) => {
  const lines = page.locator('[data-testid^="rf__edge-loans"]');
  const all = await lines.count();
  await rowOf(page, 'loans', 'address_id').locator('.cell-name').dblclick();
  // As long as before: the box keeps its size.
  await page.locator('.cell-input').fill('address_ix');
  await page.keyboard.press('Enter');
  await expect(rowOf(page, 'loans', 'address_ix')).toBeVisible();
  await expect.poll(read).toContain('FOREIGN KEY (tenant_id, member_id, address_ix)');
  await expect(lines).toHaveCount(all);
});

/** A point of the diagram with no box, no line and no bar on it. */
const emptyPlace = (page: Page) =>
  page.locator('.canvas').evaluate((canvas) => {
    const r = canvas.getBoundingClientRect();
    for (let y = r.top + 40; y < r.bottom - 120; y += 20)
      for (let x = r.left + 40; x < r.right - 220; x += 20)
        if (document.elementFromPoint(x, y)?.matches('.react-flow__pane')) return [x, y];
    return [0, 0];
  }) as Promise<[number, number]>;

test('a right-click opens the menu of what is under the pointer', async ({ page }) => {
  const before = read();
  const item = (name: string) => page.getByRole('menuitem', { name });
  const [x, y] = await emptyPlace(page);
  await page.mouse.click(x, y, { button: 'right' });
  await expect(item('Undo')).toHaveAttribute('aria-disabled', 'true');
  await item('Add a table here').click();
  const added = page.locator('.tnode.is-new');
  await expect(added.getByRole('textbox', { name: 'Table name' })).toBeFocused();
  await still(page);
  await added.getByRole('button', { name: 'Cancel' }).click();
  await page.keyboard.press('Shift+1'); // Adding had zoomed in.
  await still(page);

  const [lx, ly] = await middle(page.locator('[data-testid^="rf__edge-loan_files"] path').first());
  await page.mouse.click(lx, ly, { button: 'right' });
  await expect(item('Go to loans, the referenced table')).toBeVisible();
  await item('Delete this foreign key').click();
  await expect.poll(read).not.toContain('REFERENCES loans (tenant_id, ID)');
  await page.mouse.click(...(await emptyPlace(page)), { button: 'right' });
  await item('Undo').click();
  await expect.poll(read).toBe(before);

  // While a menu is open, a right-click elsewhere opens the one of that place.
  await node(page, 'members').locator('.thead-name').click({ button: 'right' });
  await expect(item('Make an index…')).toBeVisible();
  await node(page, 'loans').locator('[data-column="fee"]').click({ button: 'right' });
  await expect(page.getByRole('menu')).toHaveCount(1);
  await item('Change the type').click();
  const field = page.locator('.cell-input');
  await expect(field).toHaveValue('DECIMAL(15,0)');
  // A field keeps the browser's menu, to paste.
  const own = (on: Locator) =>
    on.evaluate(
      (el) => !el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
    );
  expect(await own(field)).toBe(false);
  await page.keyboard.press('Escape');
});

test('the right button, held, moves the diagram from over a box too', async ({ page }) => {
  const view = () =>
    page.locator('.react-flow__viewport').evaluate((el) => {
      const m = new DOMMatrix(getComputedStyle(el).transform);
      return { x: Math.round(m.e), y: Math.round(m.f), zoom: m.a };
    });
  const from = await view();
  const [x, y] = await middle(node(page, 'loans').locator('[data-column="fee"]'));
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(x + 40, y + 10);
  await page.mouse.move(x + 120, y - 60, { steps: 4 });
  await page.mouse.up({ button: 'right' });
  expect(await view()).toEqual({ x: from.x + 120, y: from.y - 60, zoom: from.zoom });
  await page.waitForTimeout(200);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.locator('.tnode.is-selected')).toHaveCount(0);
});

test('a frame keeps the box that was chosen before', async ({ page }) => {
  const framed = () =>
    page
      .locator('.react-flow__node:has(.tnode.is-selected)')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-id')).sort());
  /** In one step: the frame is over the boxes from its first move on. */
  const frame = async (...names: string[]) => {
    const boxes = [];
    for (const name of names) boxes.push(await node(page, name).boundingBox());
    const all = boxes.filter((b) => b !== null);
    await page.keyboard.down('Shift');
    await page.mouse.move(
      Math.min(...all.map((b) => b.x)) - 8,
      Math.min(...all.map((b) => b.y)) - 8,
    );
    await page.mouse.down();
    await page.mouse.move(
      Math.max(...all.map((b) => b.x + b.width)) + 8,
      Math.max(...all.map((b) => b.y + b.height)) + 8,
    );
    await page.mouse.up();
    await page.keyboard.up('Shift');
  };
  await node(page, 'member_codes').locator('.thead-name').click();
  await expect.poll(framed).toEqual(['member_codes']);
  // The second time in the same frame as the first, and then with nothing chosen before.
  for (const before of ['chosen', 'framed', 'nothing']) {
    if (before === 'nothing') {
      await page.keyboard.press('Escape');
      await expect.poll(framed).toEqual([]);
    }
    await frame('member_codes');
    await page.waitForTimeout(300);
    expect(await framed(), before).toEqual(['member_codes']);
  }
  await frame('member_codes', 'tenants');
  await page.waitForTimeout(300);
  expect(await framed()).toEqual(['member_codes', 'tenants']);
});

test('a double click on the other end of a foreign key makes the key only', async ({ page }) => {
  const before = read();
  await linkFrom(page, 'loan_files', 'loan_id');
  await rowOf(page, 'members', 'ID').locator('.cell-name').dblclick();
  await expect.poll(read).toContain('REFERENCES members (tenant_id, ID)');
  await page.waitForTimeout(500);
  await expect(page.locator('.cell-input')).toHaveCount(0);
  await expect(node(page, 'loan_files').locator('.tnode')).toHaveClass(/is-selected/);
  await page.keyboard.press('Control+z');
  await expect.poll(read).toBe(before);
  // A button beside the diagram takes every click, however quick.
  await linkFrom(page, 'loan_files', 'loan_id');
  const zoom = async () => Number.parseInt(await page.locator('.zoom-level').innerText(), 10);
  const was = await zoom();
  await page.getByRole('button', { name: 'Zoom out' }).click({ clickCount: 3, delay: 80 });
  await expect.poll(zoom).toBeLessThan(was / 1.5);
  await page.keyboard.press('Shift+1');
  await still(page);
  // The next double click is one again.
  await rowOf(page, 'members', 'name').locator('.cell-name').dblclick();
  await expect(page.locator('.cell-input')).toHaveCount(1);
});

test('a field of the chosen row shows that it is under the pointer', async ({ page }) => {
  const cell = rowOf(page, 'loans', 'fee').locator('.cell-type');
  const frame = () => cell.evaluate((el) => getComputedStyle(el, '::after').borderColor);
  await cell.hover();
  const pointedAt = await frame();
  await cell.click();
  await expect(rowOf(page, 'loans', 'fee')).toHaveClass(/is-chosen/);
  await cell.hover();
  await expect.poll(frame).toBe(pointedAt);
  await page.mouse.move(...(await emptyPlace(page)));
  await expect.poll(frame).not.toBe(pointedAt);
});

test('the pointer over an empty place says what it does', async ({ page }) => {
  const pointer = () =>
    page
      .locator('.react-flow__pane')
      .evaluate((el) => [getComputedStyle(el).cursor, getComputedStyle(el, '::before').cursor]);
  const [x, y] = await emptyPlace(page);
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(x + 30, y + 10, { steps: 3 });
  await expect.poll(pointer).toEqual(['grabbing', 'grabbing']);
  await page.mouse.up({ button: 'right' });
  await page.keyboard.press('c');
  await expect.poll(pointer).toEqual(['crosshair', 'crosshair']);
});

test('a foreign key can be given up, and the view moved while it is made', async ({ page }) => {
  const before = read();
  const says = page.locator('.line-preview');
  await linkFrom(page, 'loan_files', 'loan_id');
  await expect(says).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(says).toHaveCount(0);
  await linkFrom(page, 'loan_files', 'loan_id');
  await page.mouse.click(...(await emptyPlace(page)));
  await expect(says).toHaveCount(0);
  // Not the second click of what was given up.
  await rowOf(page, 'members', 'ID').click();
  await expect(rowOf(page, 'members', 'ID')).toHaveClass(/is-chosen/);
  expect(read()).toBe(before);

  await linkFrom(page, 'loan_files', 'loan_id');
  const place = () => page.locator('.react-flow__viewport').getAttribute('style');
  const was = await place();
  const [x, y] = await emptyPlace(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 20, { steps: 4 });
  await page.mouse.up();
  expect(await place()).not.toBe(was);
  await rowOf(page, 'members', 'ID').hover();
  await expect(says).toHaveText(
    'Foreign key loan_files (tenant_id, loan_id) → members (tenant_id, ID)',
  );
  await rowOf(page, 'members', 'ID').click();
  await expect
    .poll(read)
    .toContain('  FOREIGN KEY (tenant_id, loan_id) REFERENCES members (tenant_id, ID)');
  await page.keyboard.press('Control+z');
  await expect.poll(read).toBe(before);
});

test('the menu of a row switches NULL and NOT NULL', async ({ page }) => {
  const before = read();
  await node(page, 'loans').locator('.trow[data-column="fee"]').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Allow NULL' }).click();
  await expect
    .poll(read)
    .toBe(
      before.replace(
        '  fee                DECIMAL(15,0) NULL,',
        '  fee                DECIMAL(15,0) NOT NULL,',
      ),
    );
});

test('a key of several columns is made by clicking its columns in order', async ({ page }) => {
  const before = read();
  const box = node(page, 'member_addresses');
  await box.locator('.thead-name').click();
  await box.getByRole('button', { name: 'UNIQUE' }).click();
  await box.locator('.trow[data-column="address"]').click();
  await box.locator('.trow[data-column="tenant_id"]').click();
  await expect(box.locator('.tkey.is-picking')).toContainText('address, tenant_id');
  await box.getByRole('button', { name: 'Create' }).click();
  await expect.poll(read).toContain('UNIQUE KEY (address, tenant_id)');
  expect(read().replace(/,\n {2}UNIQUE KEY \(address, tenant_id\)/, '')).toBe(before);
});

test('a new table is written on the diagram with several columns, as one CREATE TABLE', async ({
  page,
}) => {
  const before = read();
  await page.getByRole('button', { name: 'Add table' }).click();
  const box = page.locator('.tnode.is-new');
  await expect(box.getByRole('textbox', { name: 'Table name' })).toBeFocused();
  await page.keyboard.type('notes');
  const row = (i: number) => box.locator(`[data-row="${i}"]`);
  await row(1).getByRole('textbox', { name: 'Name' }).fill('body');
  await row(1).getByRole('combobox', { name: 'Type' }).fill('TEXT');
  // Enter on the last row opens the next one.
  await row(1).getByRole('combobox', { name: 'Type' }).press('Enter');
  await row(2).getByRole('textbox', { name: 'Name' }).fill('created_at');
  await row(2).getByRole('combobox', { name: 'Type' }).fill('DATETIME');
  const place = (of: Locator) => of.evaluate((el) => (el as HTMLElement).style.transform);
  const form = await place(page.locator('.react-flow__node-newTable'));
  await box.getByRole('button', { name: 'Create' }).click();
  await expect.poll(read).toContain('CREATE TABLE notes');
  // It is where it was written.
  await expect.poll(() => place(node(page, 'notes'))).toBe(form);
  const added = read().slice(before.length);
  expect(read().startsWith(before)).toBe(true);
  expect(added.match(/CREATE TABLE/g)).toHaveLength(1);
  for (const part of ['id', 'BIGINT UNSIGNED NOT NULL AUTO_INCREMENT', 'body', 'TEXT NOT NULL']) {
    expect(added).toContain(part);
  }
  expect(added).toContain('created_at');
  expect(added).toContain('PRIMARY KEY (id)');
  await expect(page.locator('.react-flow__node')).toHaveCount(8);
});

test('the page starts in English and remembers a switch to Japanese', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Add table' })).toBeVisible();
  await expect(node(page, 'members').locator('.mark-fk')).toHaveAttribute(
    'data-tip',
    /^Foreign key/,
  );
  await speak(page, '日本語');
  await expect(page.getByRole('button', { name: '表を追加' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  // The boxes are re-drawn in the new language too.
  await expect(node(page, 'members').locator('.mark-fk')).toHaveAttribute('data-tip', /^外部キー/);
  await page.reload();
  await expect(page.getByRole('button', { name: '表を追加' })).toBeVisible();
  await speak(page, 'English');
  await expect(page.getByRole('button', { name: 'Add table' })).toBeVisible();
});

/** Every row of every box: one line, and nothing sticking out of the box. */
async function expectRowsFit(page: Page, atLeast: number) {
  const rows = await page.locator('.trow').evaluateAll((els) =>
    els.map((el) => {
      const row = el.getBoundingClientRect();
      // The connection dots sit on the border on purpose; only the text parts must fit.
      const parts = [...el.children].filter((c) => !c.classList.contains('react-flow__handle'));
      return {
        text: el.textContent,
        height: row.height,
        overflows: parts.some((c) => c.getBoundingClientRect().right > row.right + 0.5),
      };
    }),
  );
  expect(rows.length).toBeGreaterThan(atLeast);
  for (const r of rows) {
    expect(r, r.text ?? '').toMatchObject({ overflows: false });
    expect(r.height, r.text ?? '').toBeLessThan(30);
  }
}

test('rows never wrap: every row is one line and fits inside its box', async ({ page }) => {
  await expectRowsFit(page, 30);
});

test('rows of Japanese names and comments fit their boxes too (East Asian characters are wide)', async ({
  page,
}) => {
  writeFileSync(file, readFileSync('test/fixtures/japanese.sql', 'utf8'));
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
  await expect(node(page, '作品')).toContainText('書き上がったか');
  await expectRowsFit(page, 8);
});

test('a box is as wide in a narrow window as in a wide one', async ({ page }) => {
  // The automatic layout measures the boxes: their size must not depend on the window.
  const widths = () =>
    page
      .locator('.react-flow__node .tnode')
      .evaluateAll((els) => els.map((e) => (e as HTMLElement).offsetWidth));
  const wide = await widths();
  await page.setViewportSize({ width: 480, height: 800 });
  await page.waitForTimeout(300);
  expect(await widths()).toEqual(wide);
});

test('the cells of a box line up in columns', async ({ page }) => {
  for (const name of ['loans', 'member_addresses', 'member_codes']) {
    const lefts = await node(page, name)
      .locator('.cell-type')
      .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
    expect(new Set(lefts).size, name).toBe(1);
  }
});

test('every text is in one of the two fonts of the page, select boxes and SQL too', async ({
  page,
}) => {
  await node(page, 'loans').locator('.thead-name').click();
  await expect(page.locator('.sql')).toBeVisible();
  const others = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement('i'));
    const fonts = ['--fontStack-sansSerif', '--fontStack-monospace'].map((name) => {
      probe.style.fontFamily = `var(${name})`;
      return getComputedStyle(probe).fontFamily;
    });
    probe.remove();
    const hasText = (el: Element) =>
      el.matches('input, select, textarea') ||
      [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
    return [...document.querySelectorAll('body *')]
      .filter((el) => el.checkVisibility() && hasText(el))
      .map((el) => `${el.tagName}: ${getComputedStyle(el).fontFamily}`)
      .filter((text) => !fonts.some((font) => text.endsWith(`: ${font}`)));
  });
  expect([...new Set(others)]).toEqual([]);
});

test('every mark is an icon with its text', async ({ page }) => {
  const box = node(page, 'loans');
  for (const [mark, text] of [
    ['.mark-fk', 'FK'],
    ['.mark-null', 'NULL'],
    ['.mark-check', 'CHECK'],
    ['.mark-uq', 'UQ'],
  ]) {
    const first = box.locator(mark as string).first();
    await expect(first).toHaveText(text as string);
    await expect(first.locator('svg')).toHaveCount(1);
  }
});

test('keys of several columns are listed under the columns; CHECK marks the columns it uses', async ({
  page,
}) => {
  const box = node(page, 'loans');
  await expect(box.locator('.tkey')).toHaveText([/tenant_id, number/, /tenant_id, ID/]);
  await expect(box.locator('.trow[data-column="status"] .mark-check')).toHaveCount(1);
  await expect(box.locator('.trow[data-column="number"] .mark-check')).toHaveCount(0);
});

test('lines start at the rows of the key columns, one per column pair', async ({ page }) => {
  // The first point of every line leaving loans, matched to the row it sits on.
  const rows = await page.evaluate(() => {
    const box = document.querySelector('.react-flow__node[data-id="loans"]');
    if (!box) return null;
    const rowAt = (y: number) =>
      [...box.querySelectorAll('.trow')]
        .find((r) => {
          const b = r.getBoundingClientRect();
          return y >= b.top && y <= b.bottom;
        })
        ?.getAttribute('data-column') ?? '(none)';
    const out: string[] = [];
    for (const g of document.querySelectorAll('.react-flow__edge')) {
      if (!(g.getAttribute('data-testid') ?? '').startsWith('rf__edge-loans\u0000')) continue;
      const path = g.querySelector<SVGPathElement>('path.react-flow__edge-path');
      const m = path?.getScreenCTM();
      if (!path || !m) continue;
      const p = path.getPointAtLength(0);
      out.push(rowAt(new DOMPoint(p.x, p.y).matrixTransform(m).y));
    }
    return out.sort();
  });
  // (tenant_id, member_id), (tenant_id, delivery_method_id, delivery_kind), (tenant_id, member_id, address_id)
  expect(rows).toEqual(
    [
      'tenant_id',
      'tenant_id',
      'tenant_id',
      'member_id',
      'member_id',
      'delivery_method_id',
      'delivery_kind',
      'address_id',
    ].sort(),
  );
});

test('the sidebar widens to the left, and the browser remembers its width', async ({ page }) => {
  const panel = page.locator('aside.panel');
  const width = async () => Math.round((await panel.boundingBox())?.width ?? 0);
  await openSidebar(page);
  const w0 = await width();
  const edge = await page.locator('.panel-resizer').boundingBox();
  if (!edge) throw new Error('no resize edge');
  await page.mouse.move(edge.x + 2, edge.y + 300);
  await page.mouse.down();
  await page.mouse.move(edge.x - 148, edge.y + 300, { steps: 8 });
  await page.mouse.up();
  await expect.poll(width).toBe(w0 + 150);
  await page.reload();
  await openSidebar(page);
  await expect.poll(width).toBe(w0 + 150);
});

test('the sidebar opens for what is chosen, and leaves with it', async ({ page }) => {
  await page.setViewportSize({ width: 680, height: 900 });
  await page.reload();
  await expect(page.locator('.app[data-fitted="true"]')).toBeVisible();
  const panel = page.locator('aside.panel');
  const view = () => page.locator('.react-flow__viewport').evaluate((el) => el.style.transform);
  const before = await view();
  await expect(panel).toBeHidden();
  // The box furthest to the right, which the sidebar would cover: the diagram makes way.
  const far = await page.locator('.react-flow__node').evaluateAll((els) => {
    const right = (el: Element) => el.getBoundingClientRect().right;
    return els.reduce((a, b) => (right(b) > right(a) ? b : a)).getAttribute('data-id');
  });
  const box = node(page, far ?? '');
  await box.click();
  await expect(panel).toBeVisible();
  const right = async () => {
    const b = await box.boundingBox();
    return b ? b.x + b.width : Number.POSITIVE_INFINITY;
  };
  const edge = (await panel.boundingBox())?.x ?? 0;
  await expect.poll(right).toBeLessThan(edge);
  // Nothing chosen: it goes, and the diagram is back where it was.
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect.poll(view).toBe(before);
  // A double click edits on the diagram, which needs no sidebar.
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.reload(); // Large enough to show the rows.
  await expect(page.locator('.app[data-fitted="true"]')).toBeVisible();
  await rowOf(page, 'loans', 'status').locator('.cell-type').dblclick();
  await expect(page.locator('.cell-input')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(panel).toBeHidden();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await expect(panel).toBeHidden();
  // Opened by hand, it stays.
  await page.keyboard.press('Escape');
  await openSidebar(page);
  await expect(panel).toContainText('Warnings');
  await rowOf(page, 'loans', 'status').locator('.cell-marks').click();
  await expect(panel).toContainText('loans');
  await page.keyboard.press('Escape');
  await expect(panel).toContainText('Warnings');
});

test('the sidebar closes, stays closed after a reload, and opens for the details', async ({
  page,
}) => {
  const panel = page.locator('aside.panel');
  const canvasWidth = async () => (await page.locator('.canvas').boundingBox())?.width ?? 0;
  await node(page, 'tenants').click();
  await expect(panel).toBeVisible();
  const before = await canvasWidth();
  await page.getByRole('button', { name: 'Close the sidebar' }).click();
  await expect(panel).toBeHidden();
  // The diagram takes the room.
  await expect.poll(canvasWidth).toBeGreaterThan(before + 200);
  await page.reload();
  await expect(page.locator('.app[data-fitted="true"]')).toBeVisible();
  await node(page, 'tenants').click();
  await page.waitForTimeout(500);
  await expect(panel).toBeHidden();
  // Asking for the details of a column opens it again.
  await node(page, 'loans').locator('.trow[data-column="status"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open details' }).click();
  await expect(panel).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close the sidebar' })).toBeVisible();
});

test('a box keeps the width it is dragged to, in the layout file', async ({ page }) => {
  const box = node(page, 'tenants');
  await box.locator('.thead-name').click();
  const grip = await box.locator('.tresize').boundingBox();
  if (!grip) throw new Error('no width grip');
  const w0 = (await box.locator('.tnode').boundingBox())?.width ?? 0;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 120, grip.y + grip.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => savedLayout().tables?.tenants?.w ?? 0).toBeGreaterThan(w0);
});

/** Points along every line that fall inside a box (its border excluded), as "line in box". */
async function linesBehindBoxes(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const boxes = [...document.querySelectorAll<HTMLElement>('.react-flow__node')].map((n) => ({
      name: n.getAttribute('data-id') ?? '',
      r: n.getBoundingClientRect(),
    }));
    const found = new Set<string>();
    for (const g of document.querySelectorAll('.react-flow__edge')) {
      const path = g.querySelector<SVGPathElement>('path.react-flow__edge-path');
      const m = path?.getScreenCTM();
      if (!path || !m) continue;
      const total = path.getTotalLength();
      for (let s = 0; s <= total; s += 3) {
        const p = new DOMPoint(
          path.getPointAtLength(s).x,
          path.getPointAtLength(s).y,
        ).matrixTransform(m);
        for (const b of boxes) {
          const inside =
            p.x > b.r.left + 3 && p.x < b.r.right - 3 && p.y > b.r.top + 3 && p.y < b.r.bottom - 3;
          if (inside) found.add(`${g.getAttribute('data-testid')} in ${b.name}`);
        }
      }
    }
    return [...found];
  });
}

test('the automatic layout routes every line around the boxes, and keeps it after a reload', async ({
  page,
}) => {
  await display(page, 'menuitem', 'Auto layout');
  await expect.poll(() => Object.keys(savedLayout().routes ?? {}).length).toBeGreaterThan(10);
  await expect.poll(() => linesBehindBoxes(page)).toEqual([]);
  await page.reload();
  await expect(page.locator('.app[data-fitted="true"]')).toBeVisible();
  await expect.poll(() => linesBehindBoxes(page)).toEqual([]);
});

/** How the first line of a foreign key of `child` is drawn: dashes, ends, and IDEF1X's "Z". */
function lineOf(page: Page, child: string) {
  return page.evaluate((c) => {
    const g = [...document.querySelectorAll('.react-flow__edge')].find((e) =>
      (e.getAttribute('data-testid') ?? '').startsWith(`rf__edge-${c}\u0000`),
    );
    const path = g?.querySelector<SVGPathElement>('path.react-flow__edge-path');
    return {
      dashed: (path?.style.strokeDasharray ?? '') !== '',
      start: path?.getAttribute('marker-start')?.replace(/^url\(#dbd-(\w+)-.*$/, '$1') ?? null,
      end: path?.getAttribute('marker-end')?.replace(/^url\(#dbd-(\w+)-.*$/, '$1') ?? null,
      z: g?.querySelector('.fk-card')?.textContent ?? null,
    };
  }, child);
}

test('a box shows its primary key above a line, and the notation switches between IE and IDEF1X', async ({
  page,
}) => {
  writeFileSync(file, `${read()}\n${readFileSync('test/fixtures/orders.sql', 'utf8')}`);
  await expect(page.locator('.react-flow__node')).toHaveCount(12);
  const items = node(page, 'order_items');
  // The key (order_id, line_no) first, in its own order, then the line.
  expect(
    await items
      .locator('.trow[data-column]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-column'))),
  ).toEqual(['order_id', 'line_no', 'quantity']);
  await expect(items.locator('.trow.is-after-key')).toHaveAttribute('data-column', 'quantity');
  await expect(node(page, 'logs').locator('.trow-nokey')).toHaveText('No primary key');
  // A dependent entity has rounded corners; its identifying relationship is solid.
  await expect(items.locator('.tnode')).toHaveClass(/is-dependent/);
  await expect(node(page, 'orders').locator('.tnode')).not.toHaveClass(/is-dependent/);
  expect(await lineOf(page, 'order_items')).toEqual({
    dashed: false,
    start: 'zeroOrMany',
    end: 'one',
    z: null,
  });
  expect(await lineOf(page, 'orders')).toMatchObject({ dashed: true, end: 'zeroOrOne' });

  await display(page, 'menuitemradio', 'IDEF1X');
  expect(await lineOf(page, 'order_items')).toEqual({
    dashed: false,
    start: 'dot',
    end: null,
    z: null,
  });
  // A foreign key that may be NULL: a diamond at the parent. One note per order at most: "Z".
  expect(await lineOf(page, 'orders')).toMatchObject({
    dashed: true,
    start: 'dot',
    end: 'diamond',
  });
  expect(await lineOf(page, 'order_notes')).toMatchObject({ start: 'dot', z: 'Z' });
  await expect(items.locator('.trow[data-column="order_id"] .note-fk')).toHaveText('(FK)');
  await expect(node(page, 'customers').locator('.trow[data-column="code"] .note-ak')).toHaveText(
    '(AK1)',
  );
  await expect(node(page, 'orders').locator('.trow[data-column="customer_id"] .note-o')).toHaveText(
    '(O)',
  );
  // Kept in the layout file: the same notation after a reload.
  await expect
    .poll(() => JSON.parse(readFileSync(`${file}.layout.json`, 'utf8')).notation)
    .toBe('idef1x');
  await page.reload();
  await expect(items.locator('.trow[data-column="order_id"] .note-fk')).toHaveText('(FK)');
});

test("a line's label shows above the boxes, on a part of the line no box covers", async ({
  page,
}) => {
  await node(page, 'loan_files').locator('.thead-name').click();
  await page.locator('.item-summary', { hasText: '→ loans' }).first().click();
  await expect(page.locator('.fk-label')).toHaveText('ON DELETE CASCADE');
  const r = await page.evaluate(() => {
    const label = document.querySelector('.fk-label')?.getBoundingClientRect();
    const layer = document.querySelector('.react-flow__edgelabel-renderer');
    if (!label || !layer) return null;
    const nodes = [...document.querySelectorAll<HTMLElement>('.react-flow__node')];
    const top = Math.max(...nodes.map((n) => Number(getComputedStyle(n).zIndex) || 0));
    const [x, y] = [label.x + label.width / 2, label.y + label.height / 2];
    return {
      above: Number(getComputedStyle(layer).zIndex) > top,
      under: nodes
        .filter((n) => {
          const b = n.getBoundingClientRect();
          return x > b.left && x < b.right && y > b.top && y < b.bottom;
        })
        .map((n) => n.dataset.id),
    };
  });
  expect(r).toEqual({ above: true, under: [] });
});

test('what is clicked on the diagram is what `dbdialog hook` tells the agent', async ({ page }) => {
  const take = async (session: string) =>
    (
      await page.request.post('/api/selection/take', {
        headers: { 'X-Dbdialog': '1' },
        data: { session },
      })
    ).json();
  await node(page, 'loans').locator('.trow[data-column="status"] .cell-name').click();
  await expect.poll(async () => (await take('e2e-1'))?.label).toBe('column status of table loans');
  // A line: its foreign key.
  await node(page, 'loan_files').locator('.thead-name').click();
  await page.locator('.item-summary', { hasText: '→ loans' }).first().click();
  await expect
    .poll(async () => (await take('e2e-2'))?.label)
    .toBe('foreign key (tenant_id, loan_id) → loans (tenant_id, ID) of table loan_files');
});

test('choosing a column lights up every line that carries its values, across tables', async ({
  page,
}) => {
  await node(page, 'loan_files').locator('.trow[data-column="tenant_id"] .cell-name').click();
  // tenants ← members, delivery_methods ← … ← loan_files: every pair of tenant columns.
  await expect(page.locator('.fk-edge.is-flow')).toHaveCount(7);
  await expect(page.locator('.flow-path')).toHaveText(
    'tenants.ID ← members.tenant_id ← loans.tenant_id ← loan_files.tenant_id',
  );
  // member_codes has a tenant_id that no foreign key joins: it fades.
  await page.mouse.move(5, 300, { steps: 4 });
  await expect(node(page, 'member_codes').locator('.tnode')).toHaveClass(/is-dim/);
  await expect(node(page, 'tenants').locator('.tnode')).not.toHaveClass(/is-dim/);
});

test('the agent view draws the graph of the tables and where its pattern breaks, says how to read it, and writes nothing', async ({
  page,
}) => {
  const layout = `${file}.layout.json`;
  const before = existsSync(layout) ? readFileSync(layout, 'utf8') : null;
  await page.goto('/?view=agent&lang=en');
  await expect(page.locator('.agent-view[data-ready="true"]')).toBeVisible();
  // Every table as a box with its name, its primary key and how many lines it has;
  // no other columns, no types.
  await expect(page.locator('.agent-place')).toHaveCount(7);
  const purchases = page.locator('.agent-place[aria-label="loans: refs 3 · referenced 1"]');
  await expect(purchases).toContainText('PK ID');
  await expect(page.locator('.agent-canvas')).not.toContainText('BIGINT');
  await expect(page.locator('.agent-canvas')).not.toContainText('fee');
  // The example table has a tenant column but no foreign key: its line runs to "?".
  await expect(page.locator('.astub')).toHaveText(['member_codes.tenant_id → ?']);
  // A line for every foreign key, nothing on anything, and how to read it.
  await expect(page.locator('.agent-lines g:not(.is-stub)')).toHaveCount(7);
  await expect(page.locator('.agent-lines g.is-stub')).toHaveCount(1);
  const header = page.locator('.agent-header');
  await expect(header).toContainText(
    '7 tables · 7 foreign keys · cycles 0 · unconnected tables 1 · overlaps 0 · lines behind boxes 0',
  );
  await expect(header).toContainText(
    'ID columns with no foreign key 1 · foreign keys without tenant_id 0 (7 of 7 foreign keys carry tenant_id)',
  );
  await expect(header).toContainText('types, NULL and constraints: read the SQL');
  // The same as text, for agents reading the page.
  await expect(page.locator('.agent-text')).toContainText('Unconnected tables: member_codes');
  expect(existsSync(layout) ? readFileSync(layout, 'utf8') : null).toBe(before);
});

test('the agent view can show one table and the tables next to it', async ({ page }) => {
  await page.goto(`/?view=agent&lang=en&focus=${encodeURIComponent('members')}`);
  await expect(page.locator('.agent-view[data-ready="true"]')).toBeVisible();
  // members references tenants; member_addresses and loans reference members.
  await expect(page.locator('.agent-place')).toHaveCount(4);
  await expect(page.locator('.agent-header')).toContainText('members and the tables next to it');
});

test('`dbdialog snapshot` saves the agent view as a PNG and prints how to read it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbdialog-snapshot-'));
  const schema = join(dir, 'schema.sql');
  copyFileSync('test/fixtures/marketplace.sql', schema);
  const out = join(dir, 'er.png');
  const r = spawnSync(
    process.execPath,
    ['dist/cli.mjs', 'snapshot', schema, '-o', out, '--lang', 'en'],
    { encoding: 'utf8' },
  );
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
  expect(r.stdout).toMatch(/^dbdialog: wrote .*er\.png \(\d+ × \d+\)/);
  expect(r.stdout).toContain('Foreign keys closing a cycle: purchases → shipments');
  expect(r.stdout).toContain(
    'foreign keys without tenant_id 0 (7 of 7 foreign keys carry tenant_id)',
  );
  expect(readFileSync(out).subarray(1, 4).toString()).toBe('PNG');
  // Nothing is written next to the schema.
  expect(readdirSync(dir).sort()).toEqual(['er.png', 'schema.sql']);
});

const api = (page: Page, path: string, data: unknown) =>
  page.request.post(path, { headers: { 'X-Dbdialog': '1' }, data });

async function setMode(page: Page, from: string, to: string) {
  await page.getByRole('button', { name: `Mode: ${from}` }).click();
  await page.getByRole('menuitemradio', { name: new RegExp(`^${to}`) }).click();
}

const onColumn = (table: string, column: string) => ({
  things: [{ kind: 'column', table, column, part: null }],
  place: null,
});

async function clearThreads(page: Page) {
  const state = await (await page.request.get('/api/state')).json();
  for (const x of state.threads as { id: number; closed: string | null }[])
    if (!x.closed) await api(page, '/api/threads/resolve', { id: x.id });
  await api(page, '/api/threads/clear', {});
}

test('a comment on a row goes to the agent, whose answer shows on its pin', async ({ page }) => {
  await clearThreads(page);
  const row = node(page, 'loans').locator('.trow[data-column="status"]');
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Comment to the agent…' }).click();
  const card = page.getByRole('dialog', { name: 'Discussion' });
  const input = card.getByRole('textbox');
  await expect(input).toBeFocused();
  await input.fill('Is six characters enough?');
  // A stray click outside keeps what was typed.
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Comment to the agent…' }).click();
  await expect(input).toHaveValue('Is six characters enough?');
  await input.press('Control+Enter');
  await expect(card).toHaveCount(0);
  await row.locator('.pin').click();
  await expect(card.locator('.talk-status')).toHaveText('not received yet');
  await page.keyboard.press('Escape');

  const got = await (await api(page, '/api/threads/take', { session: 'e2e-talk' })).json();
  expect(got[0].spots[0].label).toBe('column status of table loans');
  await api(page, '/api/threads/reply', { id: got[0].thread.id, by: 'agent', text: 'Yes, it is.' });
  await expect(page.getByRole('status')).toContainText('Yes, it is.');
  await expect(row.locator('.pin.is-answered')).toBeVisible();
  await row.locator('.pin').click();
  await expect(card.locator('.talk-status')).toHaveText('received');
  await expect(card).toContainText('Yes, it is.');
  await card.getByRole('button', { name: 'Resolve' }).click();
  await expect(row.locator('.pin')).toHaveCount(0);
  await expect(card).toHaveCount(0);
  await clearThreads(page);
});

/** The middle of an element on the screen; of a line, a point on it. */
async function middle(on: Locator): Promise<[number, number]> {
  return on.first().evaluate((el) => {
    if (el instanceof SVGPathElement) {
      const p = el.getPointAtLength(el.getTotalLength() / 2);
      const { x, y } = p.matrixTransform(el.getScreenCTM() ?? undefined);
      return [x, y] as [number, number];
    }
    const r = el.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2] as [number, number];
  });
}

test('in the comment mode a click comments on what it hits, whatever it is, and does nothing else', async ({
  page,
}) => {
  await clearThreads(page);
  const mode = page.getByRole('button', { name: 'Comment', exact: true });
  const card = page.getByRole('dialog', { name: 'Discussion' });
  const row = node(page, 'loans').locator('.trow[data-column="status"]');
  const line = page.locator('[data-testid^="rf__edge-loan_files"] .react-flow__edge-path');
  const comment = async (at: [number, number], about: string | RegExp) => {
    await page.mouse.click(...at);
    await expect(card.locator('.talk-spot')).toHaveText(about);
    await expect(card.getByRole('textbox')).toBeFocused();
    await page.keyboard.type('why?');
    await page.keyboard.press('Control+Enter');
    await expect(card).toHaveCount(0);
  };
  await mode.click();
  await comment(await middle(row.locator('.cell-type')), 'loans.status › Type');
  await expect(row.locator('.pin')).toBeVisible();
  await comment(
    await middle(row.locator('.mark-check')),
    "loans › CHECK (status IN ('new', 'active', 'closed'))",
  );
  await comment(await middle(line), 'loan_files (tenant_id, loan_id) → loans');
  await expect(page.locator('.loose-pin .pin')).toHaveCount(1);
  const box = await node(page, 'tenants').boundingBox();
  if (!box) throw new Error('no box');
  const empty: [number, number] = [box.x + box.width / 2, box.y - 40];
  await comment(empty, /^Empty place near .*tenants/);
  const pin = await page.locator('.loose-pin.is-place .pin').boundingBox();
  expect(
    Math.hypot((pin?.x ?? 0) - empty[0], (pin?.y ?? 0) + (pin?.height ?? 0) - empty[1]),
  ).toBeLessThan(2);
  // No click chose a table or opened a field.
  await row.locator('.cell-type').dblclick();
  await expect(page.locator('.tnode.is-selected, .cell-input')).toHaveCount(0);
  // One Escape for the card, one for the mode.
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(mode).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(mode).toHaveAttribute('aria-pressed', 'false');
  await row.locator('.cell-type').click();
  await expect(node(page, 'loans').locator('.tnode.is-selected')).toBeVisible();

  const got = await (await api(page, '/api/threads/take', { session: 'e2e-any' })).json();
  expect(got.map((x: { spots: { label: string }[] }) => x.spots[0]?.label)).toEqual([
    'the type of column status of table loans',
    "CHECK (status IN ('new', 'active', 'closed')) of table loans",
    'foreign key (tenant_id, loan_id) → loans (tenant_id, ID) of table loan_files',
    undefined,
  ]);
  await clearThreads(page);
});

test('an area drawn on the diagram comments on all that is in it', async ({ page }) => {
  await clearThreads(page);
  const box = node(page, 'loans');
  const rows = ['number', 'member_id', 'delivery_method_id'];
  const rowOf = (name: string) => box.locator(`.trow[data-column="${name}"]`);
  const before = await box.boundingBox();
  const [from, to] = [
    await rowOf('number').boundingBox(),
    await rowOf(rows[2] ?? '').boundingBox(),
  ];
  if (!from || !to) throw new Error('no rows');
  await page.keyboard.press('c');
  await page.mouse.move(from.x - 12, from.y + 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height - 2, { steps: 6 });
  await expect(page.locator('.trow[data-target]')).toHaveCount(3);
  await page.mouse.up();
  const card = page.getByRole('dialog', { name: 'Discussion' });
  await expect(card.locator('.talk-spot')).toHaveText(rows.map((x) => `loans.${x}`).join(', '));
  await page.keyboard.type('Are these three one thing?');
  await page.keyboard.press('Control+Enter');
  await page.keyboard.press('Escape');
  // It drew an area: it did not move the box.
  expect(await box.boundingBox()).toEqual(before);

  const got = await (await api(page, '/api/threads/take', { session: 'e2e-area' })).json();
  expect(got[0].spots.map((x: { label: string }) => x.label)).toEqual(
    rows.map((x) => `column ${x} of table loans`),
  );
  // Its pin is at the corner of the rows, and shows them again.
  const pin = page.locator('.loose-pin .pin');
  await page.mouse.move(5, 5);
  await expect(page.locator('[data-target]')).toHaveCount(0);
  await pin.hover();
  await expect(page.locator('.trow[data-target]')).toHaveCount(3);
  await pin.click();
  await expect(card).toContainText('Are these three one thing?');
  await page.keyboard.press('Escape');
  await clearThreads(page);
});

test('words selected in the SQL of a table are commented on as they are', async ({ page }) => {
  await clearThreads(page);
  await node(page, 'loans').locator('.thead-name').click();
  await page.getByRole('button', { name: 'Comment', exact: true }).first().click();
  const sql = page.locator('.sql');
  await sql.scrollIntoViewIfNeeded();
  // From the start of DEFAULT to the end of the line.
  const [x, y, end] = await sql.evaluate((el) => {
    const word = [...el.querySelectorAll('span')].find((s) => s.textContent === 'DEFAULT');
    const next = word?.nextElementSibling?.nextElementSibling;
    word?.scrollIntoView({ block: 'center', inline: 'center' });
    const [a, b] = [word?.getBoundingClientRect(), next?.getBoundingClientRect()];
    return [(a?.left ?? 0) + 1, ((a?.top ?? 0) + (a?.bottom ?? 0)) / 2, (b?.right ?? 0) - 1];
  });
  await page.mouse.move(x ?? 0, y ?? 0);
  await page.mouse.down();
  await page.mouse.move(end ?? 0, y ?? 0, { steps: 6 });
  await page.mouse.up();
  const card = page.getByRole('dialog', { name: 'Discussion' });
  await expect(card.locator('.talk-spot')).toHaveText("loans › “DEFAULT 'new'”");
  await page.keyboard.type('Why this one?');
  await page.keyboard.press('Control+Enter');
  await expect(card).toHaveCount(0);
  const got = await (await api(page, '/api/threads/take', { session: 'e2e-sql' })).json();
  expect(got[0].spots[0]).toMatchObject({
    label: `"DEFAULT 'new'" in the SQL of table loans`,
    text: "  status             VARCHAR(6) NOT NULL DEFAULT 'new',",
  });
  await clearThreads(page);
});

/** Every box where the automatic layout puts it. */
async function relaid(page: Page) {
  await display(page, 'menuitem', 'Auto layout');
  await expect(page.getByRole('status')).toContainText('Undo');
  await still(page);
}

/** Where a box is in the diagram, and how large, in its own pixels. */
const boxOf = (page: Page, name: string) =>
  node(page, name).evaluate((el) => {
    const { e, f } = new DOMMatrix((el as HTMLElement).style.transform);
    return { x: e, y: f, w: (el as HTMLElement).offsetWidth, h: (el as HTMLElement).offsetHeight };
  });

/** What of the boxes is not on the grid of whole rows: their sides, and the top of every row. */
const offGrid = (page: Page) =>
  page.locator('.react-flow__node-table').evaluateAll((els) =>
    (els as HTMLElement[]).flatMap((el) => {
      const { e, f } = new DOMMatrix(el.style.transform);
      const width = Number.parseFloat(getComputedStyle(el).width);
      const rows = [...el.querySelectorAll<HTMLElement>('.trow, .trow-spacer, .tkeys')];
      return [e, f, width, el.offsetHeight, ...rows.map((r) => r.offsetTop)]
        .filter((at) => at % 24 !== 0)
        .map((at) => `${el.dataset.id}: ${at}`);
    }),
  );

test('boxes move by whole rows, and rows brought to one height are joined by a straight line', async ({
  page,
}) => {
  expect(await offGrid(page)).toEqual([]);
  const height = async (name: string, column: string) =>
    (await middle(node(page, name).locator(`.trow[data-column="${column}"]`)))[1];
  // Off by a pixel or two, as by hand.
  const by = (await height('tenants', 'ID')) - (await height('members', 'tenant_id'));
  const [x, y] = await middle(node(page, 'members').locator('.thead-name'));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 2); // starts the drag
  await page.mouse.move(x, y + by + 2, { steps: 5 });
  await page.mouse.up();
  expect(await offGrid(page)).toEqual([]);
  expect(await height('members', 'tenant_id')).toBeCloseTo(await height('tenants', 'ID'), 0);
  const path = page.locator('[data-testid^="rf__edge-members"] .react-flow__edge-path').first();
  expect(await path.evaluate((el) => (el as SVGPathElement).getBBox().height)).toBeLessThan(1);
});

test('a description of any length leaves the rows on the grid, and shows in full', async ({
  page,
}) => {
  const said = [
    '',
    'One line',
    'Long enough for a second line in a narrow box',
    '長い説明。'.repeat(20),
  ];
  const tables = said.map(
    (text, i) => `CREATE TABLE said_${i} (id INT NOT NULL, PRIMARY KEY (id)) COMMENT='${text}';`,
  );
  writeFileSync(file, `${read()}\n${tables.join('\n')}\n`);
  await expect(page.locator('.react-flow__node')).toHaveCount(11);
  expect(await offGrid(page)).toEqual([]);
  const heads = await page.locator('[data-id^="said_"] .thead').evaluateAll((els) =>
    (els as HTMLElement[]).map((el) => {
      const text = el.querySelector<HTMLElement>('.thead-comment');
      return {
        rows: el.offsetHeight / 24,
        lines: (text?.offsetHeight ?? 0) / 16,
        cut: el.scrollHeight > el.offsetHeight,
      };
    }),
  );
  expect(heads.map((h) => h.lines).slice(0, 3)).toEqual([0, 1, 2]);
  expect(heads[3]?.lines).toBeGreaterThan(3);
  expect(heads.map((h) => h.rows).slice(0, 3)).toEqual([2, 2, 3]);
  expect(heads.filter((h) => h.cut)).toEqual([]);
  // The buttons of a chosen box do not widen it: the text would break elsewhere, and the rows move.
  const width = (await boxOf(page, 'said_2')).w;
  await node(page, 'said_2').locator('.thead-name').click();
  await expect(node(page, 'said_2').getByRole('button', { name: 'Index' })).toBeVisible();
  expect((await boxOf(page, 'said_2')).w).toBe(width);
  expect(await offGrid(page)).toEqual([]);
});

test('while a box is moved, lines show where it can go and an outline where it will', async ({
  page,
}) => {
  const lines = page.locator('.react-flow__background');
  const landing = page.locator('.landing');
  const outline = () =>
    landing.evaluate((el) => {
      const { offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h } = el as HTMLElement;
      return { x, y, w, h };
    });
  await expect(page.locator('.react-flow__pane')).toBeVisible();
  await expect(lines).toHaveCount(0);

  // To a free place, and then onto another box.
  await relaid(page);
  const from = await boxOf(page, 'tenants');
  const [x, y] = await middle(node(page, 'tenants').locator('.thead-name'));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 100, { steps: 5 });
  await expect(landing).toHaveCount(1);
  const free = await boxOf(page, 'tenants');
  expect(free.y).toBeGreaterThan(from.y);
  expect(await outline()).toEqual(free);
  // The lines run where the sides of the boxes can be.
  const [step, ...at] = await lines.evaluate((svg) => {
    const pattern = svg.querySelector('pattern') as SVGPatternElement;
    const line = (svg.querySelector('path') as SVGPathElement).getBBox();
    const shift = pattern.patternTransform.baseVal.getItem(0).matrix;
    const view = new DOMMatrix(
      (document.querySelector('.react-flow__viewport') as HTMLElement).style.transform,
    );
    const size = pattern.width.baseVal.value;
    return [
      size / view.a,
      // The line down the tile is in its middle, and so is the one across.
      (pattern.x.baseVal.value + shift.e + line.width / 2 - view.e) / view.a,
      (pattern.y.baseVal.value + shift.f + line.height / 2 - view.f) / view.a,
    ];
  });
  expect(step).toBeCloseTo(24);
  // Half a pixel in: the border of a box is a pixel wide.
  for (const one of at) expect((one - 0.5) / 24).toBeCloseTo(Math.round((one - 0.5) / 24));

  await page.mouse.move(...(await middle(node(page, 'members').locator('.thead-name'))), {
    steps: 5,
  });
  const over = await boxOf(page, 'tenants');
  await expect.poll(outline).not.toMatchObject({ x: over.x, y: over.y });
  const there = await outline();
  await page.mouse.up();
  await expect.poll(() => boxOf(page, 'tenants')).toEqual(there);
  await expect(lines).toHaveCount(0);
  await expect(landing).toHaveCount(0);
  expect(await offGrid(page)).toEqual([]);

  // Deleted in the file while it is moved: nothing of the move stays.
  await page.mouse.move(...(await middle(node(page, 'member_codes').locator('.thead-name'))));
  await page.mouse.down();
  await page.mouse.move(x, y - 60, { steps: 5 });
  await expect(lines).toHaveCount(1);
  writeFileSync(file, original.replace(/CREATE TABLE `?member_codes`?[^;]*;/, ''));
  await expect(node(page, 'member_codes')).toHaveCount(0);
  await expect(lines).toHaveCount(0);
  await page.mouse.up();
});

test('a layout saved in smaller steps opens on the grid, apart, and is not written', async ({
  page,
}) => {
  // 8px from each other, as they could be before, and none of them on a row.
  const places = {
    tenants: { x: 8, y: 1000 },
    members: { x: 8, y: 1096 },
    member_addresses: { x: 256, y: 1016 },
  };
  await page.request.put('/api/layout', {
    headers: { 'X-Dbdialog': '1' },
    data: { tables: places },
  });
  const saved = readFileSync(`${file}.layout.json`, 'utf8');
  await page.reload();
  await expect(page.locator('.app[data-fitted="true"]')).toBeVisible();
  await still(page);
  expect(await offGrid(page)).toEqual([]);
  const all = await Promise.all(Object.keys(places).map((name) => boxOf(page, name)));
  for (const [i, a] of all.entries())
    for (const b of all.slice(i + 1))
      expect(
        Math.max(b.x - a.x - a.w, a.x - b.x - b.w, b.y - a.y - a.h, a.y - b.y - b.h),
      ).toBeGreaterThan(0);
  expect(readFileSync(`${file}.layout.json`, 'utf8')).toBe(saved);

  await node(page, 'members').locator('.thead-name').click();
  await page.keyboard.press('Shift+ArrowDown');
  await expect.poll(() => savedLayout().tables?.members).not.toMatchObject(places.members);
  const { x, y } = await boxOf(page, 'members');
  expect(savedLayout().tables?.members).toMatchObject({ x, y });
  expect([x % 24, y % 24]).toEqual([0, 0]);
});

test('a box let go on another goes beside it, and the keys stop there', async ({ page }) => {
  const at = (name: string) => boxOf(page, name);
  const apart = async () => {
    const [a, b] = [await at('tenants'), await at('members')];
    return Math.max(b.x - a.x - a.w, a.x - b.x - b.w, b.y - a.y - a.h, a.y - b.y - b.h);
  };
  await relaid(page);
  const from = await at('tenants');
  const [x, y] = await middle(node(page, 'tenants').locator('.thead-name'));
  const [x2, y2] = await middle(node(page, 'members').locator('.thead-name'));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x2, y2, { steps: 5 });
  // On the way it goes over the other box, as large as it will be there.
  expect(await apart()).toBeLessThan(0);
  const { w, h } = await at('tenants');
  expect([w, h]).toEqual([from.w, from.h]);
  await page.mouse.up();
  await expect.poll(apart).toBe(24);
  const { x: left, y: top } = await at('tenants');
  await expect.poll(() => savedLayout().tables?.tenants).toMatchObject({ x: left, y: top });

  // It is right above the other one: the keys do not move it down, and up they do.
  await node(page, 'tenants').locator('.thead-name').click();
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowUp');
  await expect.poll(async () => (await at('tenants')).y).toBe(top - 24);
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  await expect.poll(async () => (await at('tenants')).y).toBe(top);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect.poll(() => at('tenants')).toEqual(from);

  // A selected box has its buttons, but not while it is moved.
  const add = node(page, 'tenants').getByRole('button', { name: 'Add column' });
  await node(page, 'tenants').locator('.thead-name').click();
  await expect(add).toBeVisible();
  const [x3, y3] = await middle(node(page, 'tenants').locator('.thead-name'));
  await page.mouse.move(x3, y3);
  await page.mouse.down();
  await page.mouse.move(x3 - 30, y3 - 30, { steps: 3 });
  await expect(add).toBeHidden();
  await page.mouse.up();
  await expect(add).toBeVisible();
});

test('a box that grows pushes the others away, but not while a column is being written', async ({
  page,
}) => {
  const place = (name: string) =>
    node(page, name).evaluate((el) => {
      const { e, f } = new DOMMatrix((el as HTMLElement).style.transform);
      return { x: e, y: f };
    });
  // One right under the other, wherever another test left them.
  await page.request.put('/api/layout', {
    headers: { 'X-Dbdialog': '1' },
    data: {
      tables: { delivery_methods: { x: 672, y: 1008 }, member_addresses: { x: 672, y: 1200 } },
    },
  });
  await page.reload();
  await expect(page.locator('.app[data-fitted="true"]')).toBeVisible();
  await still(page);
  const below = await place('member_addresses');
  expect(below).toEqual({ x: 672, y: 1200 });
  // Nothing moves for a column that is given up.
  await node(page, 'delivery_methods').locator('.thead-name').click();
  await node(page, 'delivery_methods').getByRole('button', { name: 'Add column' }).click();
  await expect(page.locator('.trow.is-draft, .cell-input').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cell-input')).toHaveCount(0);
  await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } }); // Its buttons go.
  await expect(page.locator('.tnode.is-selected')).toHaveCount(0);
  expect(await place('member_addresses')).toEqual(below);

  // Three columns written by an agent.
  const more = ['a', 'b', 'c'].map((c) => `  extra_${c} INT NULL,\n`).join('');
  const written = original.replace(/(CREATE TABLE `?delivery_methods`? \([^\n]*\n)/, `$1${more}`);
  expect(written).not.toBe(original);
  writeFileSync(file, written);
  await expect(node(page, 'delivery_methods').locator('.trow[data-column]')).toHaveCount(7);
  await expect.poll(async () => (await place('member_addresses')).y).toBeGreaterThan(below.y);
  const box = await node(page, 'delivery_methods').boundingBox();
  const next = await node(page, 'member_addresses').boundingBox();
  if (!box || !next) throw new Error('a box is not on the screen');
  expect(next.y).toBeGreaterThan(box.y + box.height);
  expect(read()).toBe(written);
  // Its own place stays in the file, and it goes back there when there is room again.
  expect(savedLayout().tables?.member_addresses).toMatchObject(below);
  // Opened again, it is aside from the start, and in view.
  const pushed = await place('member_addresses');
  await page.reload();
  await expect(page.locator('.app[data-fitted="true"]')).toBeVisible();
  expect(await place('member_addresses')).toEqual(pushed);
  await expect(node(page, 'member_addresses').locator('.tkeys')).toBeInViewport();
  writeFileSync(file, original);
  await expect.poll(() => place('member_addresses')).toEqual(below);
});

test('the wheel zooms where the pointer is; with a touchpad, two fingers move the diagram', async ({
  page,
}) => {
  const view = () =>
    page.locator('.react-flow__viewport').evaluate((el) => {
      const m = new DOMMatrix(getComputedStyle(el).transform);
      return { y: Math.round(m.f), zoom: m.a };
    });
  const row = node(page, 'loans').locator('.trow[data-column="fee"]');
  const [x, y] = await middle(row);
  await page.mouse.move(x, y);
  const { zoom } = await view();
  await page.mouse.wheel(0, 100); // As a wheel turned by a step.
  await expect.poll(async () => (await view()).zoom / zoom).toBeCloseTo(2 ** -0.25, 3);
  const [x2, y2] = await middle(row);
  expect(Math.hypot(x2 - x, y2 - y)).toBeLessThan(2);
  await expect(page.getByRole('status')).toHaveCount(0);

  // Scrolling as a touchpad does it zooms too, and says once how to change that.
  const swipe = (deltaY: number) =>
    row.evaluate(
      (el, d) =>
        el.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: d,
            wheelDeltaY: -3 * d,
            clientX: 500,
            clientY: 400,
            bubbles: true,
            cancelable: true,
          } as WheelEventInit),
        ),
      deltaY,
    );
  const before = await view();
  await swipe(-20);
  expect((await view()).zoom).toBeGreaterThan(before.zoom);
  await page.getByRole('status').getByRole('button', { name: 'Use touchpad gestures' }).click();
  const now = await view();
  await swipe(30);
  await expect.poll(view).toEqual({ y: now.y - 30, zoom: now.zoom });
  await page.mouse.move(x, y);
  await page.keyboard.press('c'); // Also while commenting.
  await page.mouse.wheel(0, 40);
  await expect.poll(view).toEqual({ y: now.y - 70, zoom: now.zoom });
  await page.keyboard.press('c');
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await view()).zoom).toBeGreaterThan(now.zoom);

  // It is remembered, and "?" has it.
  await page.reload();
  await page.locator('.app[data-fitted="true"]').waitFor();
  await page.keyboard.press('?');
  const mouse = page.getByRole('button', { name: 'Mouse', exact: true });
  await expect(mouse).not.toHaveAttribute('aria-current', 'true');
  await mouse.click();
  await expect(page.getByText('Drag an empty place')).toBeVisible();
});

test('the diagram can be worked with from the keyboard alone', async ({ page }) => {
  const zoom = () =>
    page
      .locator('.react-flow__viewport')
      .evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
  const before = read();
  const chosen = page.locator('.trow.is-chosen');
  const press = (key: string) => page.keyboard.press(key);
  const start = await zoom();
  await press('Control+=');
  await expect.poll(zoom).toBeGreaterThan(start);
  await press('Control+0');
  await expect.poll(zoom).toBe(1);
  await press('Shift+1');
  await expect.poll(zoom).toBeCloseTo(start, 2);

  // From the search into the rows, and to the box beside.
  await press('Control+k');
  await page.keyboard.type('number');
  await press('Enter');
  await expect(chosen).toHaveAttribute('data-column', 'number');
  await press('ArrowDown');
  await expect(chosen).toHaveAttribute('data-column', 'member_id');
  await press('Enter');
  await page.locator('.cell-input').fill('reader_id');
  await press('Enter');
  await expect.poll(read).toContain('reader_id          BIGINT UNSIGNED NOT NULL,');
  await expect(chosen).toHaveAttribute('data-column', 'reader_id');
  await press('Control+z');
  await expect.poll(read).toBe(before);

  // A column is deleted, and the row beside it is chosen, not the table.
  await press('Control+k');
  await page.keyboard.type('name');
  await press('Enter');
  await expect(chosen).toHaveAttribute('data-column', 'name');
  const table = await page
    .locator('.react-flow__node:has(.trow.is-chosen)')
    .getAttribute('data-id');
  await press('Delete');
  await expect(node(page, table ?? '').locator('[data-column="name"]')).toHaveCount(0);
  await expect(chosen).toHaveCount(1);
  expect(read()).not.toBe(before);
  await press('Control+z');
  await expect.poll(read).toBe(before);

  // Moved by the arrows: saved, and taken back as one step.
  await press('Escape');
  await expect(chosen).toHaveCount(0);
  await press('Control+k');
  await page.keyboard.type('members');
  await press('Enter');
  const box = node(page, 'members');
  await expect(box.locator('.tnode')).toHaveClass(/is-selected/);
  const at = () => box.evaluate((el) => new DOMMatrix((el as HTMLElement).style.transform).e);
  const from = await at();
  await press('Shift+ArrowRight');
  await press('Shift+ArrowRight');
  await expect.poll(at).toBe(from + 48);
  await expect
    .poll(() => (savedLayout().tables?.members as { x?: number } | undefined)?.x)
    .toBe(from + 48);
  await press('Control+z');
  await expect.poll(at).toBe(from);
  await press('ArrowRight');
  await expect(box.locator('.tnode')).not.toHaveClass(/is-selected/);
  await expect(page.locator('.tnode.is-selected')).toHaveCount(1);

  // A new table, and a field keeps its own keys.
  await press('Escape');
  await press('t');
  const name = page.locator('.react-flow__node-newTable input').first();
  await expect(name).toBeFocused();
  await page.keyboard.type('t-shirt?');
  await expect(name).toHaveValue('t-shirt?');
});

test('Delete and the arrows act on a line or on framed tables, and not in the view mode', async ({
  page,
}) => {
  const before = read();
  const press = (key: string) => page.keyboard.press(key);
  const line =
    '  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans (tenant_id, ID) ON DELETE CASCADE';
  const [x, y] = await middle(page.locator('[data-testid^="rf__edge-loan_files"] path').first());
  await page.mouse.click(x, y);
  await press('Delete');
  await expect.poll(read).not.toContain(line);
  await press('Control+z');
  await expect.poll(read).toBe(before);

  // From a select box and a checkbox of the sidebar too, which type nothing.
  const auto = page.locator('#dbdialog-panel').getByRole('checkbox', { name: 'AUTO_INCREMENT' });
  await node(page, 'loans').locator('.trow[data-column="ID"]').click();
  await auto.click();
  await expect.poll(read).not.toBe(before);
  await press('Control+z');
  await expect.poll(read).toBe(before);

  // Nothing chosen: the sidebar goes, and the diagram is back where it was, all of it in sight.
  await page.locator('.panel-header').getByRole('button', { name: 'Close' }).click();
  await relaid(page); // There is room below, wherever another test left the boxes.
  const frame = async (names: string[]) => {
    const all = await Promise.all(names.map((name) => node(page, name).boundingBox()));
    const edge = (f: (b: { x: number; y: number; width: number; height: number }) => number) =>
      all.map((b) => (b ? f(b) : 0));
    await page.keyboard.down('Shift');
    await page.mouse.move(Math.min(...edge((b) => b.x)) - 8, Math.min(...edge((b) => b.y)) - 8);
    await page.mouse.down();
    await page.mouse.move(
      Math.max(...edge((b) => b.x + b.width)) + 8,
      Math.max(...edge((b) => b.y + b.height)) + 8,
      { steps: 5 },
    );
    await page.mouse.up();
    await page.keyboard.up('Shift');
  };
  await frame(['tenants', 'member_codes']);
  await expect(page.locator('.canvas')).toHaveClass(/has-group/);
  const at = () =>
    node(page, 'member_codes').evaluate(
      (el) => new DOMMatrix((el as HTMLElement).style.transform).f,
    );
  const from = await at();
  await press('Shift+ArrowDown');
  await expect.poll(at).toBe(from + 24);
  await press('Control+z');
  await expect.poll(at).toBe(from);

  // While something else goes on, no box moves behind its back: that would not be saved.
  await press('Escape');
  await node(page, 'member_codes').locator('.thead').click();
  await page.getByRole('button', { name: 'Index', exact: true }).click();
  await node(page, 'member_codes').focus();
  await press('ArrowDown');
  await page.waitForTimeout(200);
  expect(await at()).toBe(from);
  await press('Escape');

  await press('Escape');
  await setMode(page, 'Edit', 'View');
  await node(page, 'loans').locator('.trow[data-column="status"]').click();
  await press('Delete');
  await press('Enter');
  await page.waitForTimeout(300);
  await expect(page.locator('.cell-input')).toHaveCount(0);
  expect(read()).toBe(before);
  await press('ArrowUp');
  await expect(page.locator('.trow.is-chosen')).toHaveAttribute('data-column', 'fee');
  await setMode(page, 'View', 'Edit');
});

test('Ctrl+Z takes back edits, deletions and moves, and Shift does them again', async ({
  page,
}) => {
  const before = read();
  const row = node(page, 'loans').locator('.trow[data-column="fee"]');
  const undo = () => page.keyboard.press('Control+z');
  await row.locator('.cell-type').dblclick();
  await page.locator('.cell-input').fill('DECIMAL(9,2)');
  await page.keyboard.press('Enter');
  await expect.poll(read).toContain('DECIMAL(9,2)');
  await expect(page.locator('.cell-input')).toHaveCount(0);
  await still(page); // Editing zooms in.
  // Deleted at once, with a way back beside the news.
  await node(page, 'loan_files').hover();
  await node(page, 'loan_files').locator('.thead-menu').click();
  await page.getByRole('menuitem', { name: 'Delete this table' }).click();
  await expect(node(page, 'loan_files')).toHaveCount(0);
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect(node(page, 'loan_files')).toBeVisible();
  // The buttons of the bar go back and forth too.
  const bar = page.getByRole('toolbar', { name: 'View' });
  const back = bar.getByRole('button', { name: 'Undo' });
  const forth = bar.getByRole('button', { name: 'Redo' });
  await back.click();
  await expect.poll(read).toBe(before);
  await expect(back).toBeDisabled();
  await forth.click();
  await expect.poll(read).toContain('DECIMAL(9,2)');
  await expect(back).toBeEnabled();
  await undo();
  await expect.poll(read).toBe(before);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(read).toContain('DECIMAL(9,2)');
  await undo();
  await expect.poll(read).toBe(before);

  await page.getByRole('button', { name: 'Fit view' }).click(); // Editing had zoomed in.
  await still(page);
  const box = node(page, 'members');
  const at = () => box.evaluate((el) => (el as HTMLElement).style.transform);
  const from = await at();
  const [x, y] = await middle(box.locator('.thead-name'));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 3, y + 3);
  await page.mouse.move(x + 60, y + 60, { steps: 4 });
  await page.mouse.up();
  expect(await at()).not.toBe(from);
  await undo();
  await expect.poll(at).toBe(from);
  // Two steps, two quick keys.
  for (const type of ['DECIMAL(8,2)', 'DECIMAL(7,2)']) {
    await row.locator('.cell-type').dblclick();
    await page.locator('.cell-input').fill(type);
    await page.keyboard.press('Enter');
    await expect.poll(read).toContain(type);
    await expect(page.locator('.cell-input')).toHaveCount(0); // It would take the key for its text.
  }
  await undo();
  await undo();
  await expect.poll(read).toBe(before);
  // In a field, it is the typing that is taken back.
  await page.keyboard.press('Escape'); // With nothing chosen, the sidebar is about the whole schema.
  await page.getByRole('button', { name: 'Open the sidebar' }).click();
  await page.getByRole('button', { name: 'Comment on the whole schema' }).click();
  await page.getByRole('dialog', { name: 'Discussion' }).getByRole('textbox').fill('x');
  await undo();
  expect(await at()).toBe(from);
});

test('the page fits a narrow window: nothing runs past it, or under the bar', async ({ page }) => {
  await clearThreads(page);
  await api(page, '/api/threads', { spot: { things: [], place: null }, text: 'x' });
  await expect(page.getByRole('button', { name: 'Discussion 1' })).toBeVisible();
  const faults = () =>
    page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)?.getBoundingClientRect() as DOMRect;
      const bar = box('.canvas-toolbar');
      const under = (r: DOMRect) =>
        r.left < bar.right && r.right > bar.left && r.top < bar.bottom && r.bottom > bar.top;
      return {
        past: document.documentElement.scrollWidth - innerWidth,
        bar: bar.left < box('.canvas').left || bar.right > box('.canvas').right,
        map: under(box('.react-flow__minimap')),
        credit: under(box('.react-flow__attribution')),
      };
    });
  for (const width of [1600, 1280, 960, 640]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(faults).toEqual({ past: 0, bar: false, map: false, credit: false });
  }
  // Beside a conversation the top bar is one line, with the count of comments in it.
  await page.setViewportSize({ width: 680, height: 900 });
  await expect(page.getByRole('button', { name: 'Discussion 1' })).toBeVisible();
  for (const width of [680, 760, 780, 900, 1060, 1100]) {
    await page.setViewportSize({ width, height: 900 });
    const bar = page.locator('.appbar');
    expect((await bar.boundingBox())?.height).toBeLessThan(60);
    expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  await clearThreads(page);
});

test('the whole diagram shows above the bar at the bottom', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 400 });
  await page.getByRole('button', { name: 'Fit view' }).click();
  const lowest = () =>
    page
      .locator('.react-flow__node')
      .evaluateAll((els) => Math.max(...els.map((el) => el.getBoundingClientRect().bottom)));
  const bar = await page.locator('.canvas-toolbar').boundingBox();
  await expect.poll(lowest).toBeLessThan(bar?.y ?? 0);
});

test('a dialog covers the bar at the bottom', async ({ page }) => {
  // Other tables reference it: this is still asked.
  await node(page, 'tenants').hover();
  await node(page, 'tenants').locator('.thead-menu').click();
  await page.getByRole('menuitem', { name: 'Delete this table' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  const barIsOnTop = await page.locator('.canvas-toolbar').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
  expect(barIsOnTop).toBe(false);
});

test('a small diagram shows the names of the tables, as large as they can be read', async ({
  page,
}) => {
  const box = node(page, 'loans');
  const row = rowOf(page, 'loans', 'status');
  await expect(box.locator('.tname')).toHaveCount(0);
  const sizeOf = () =>
    box.evaluate((el) => [(el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight]);
  const size = await sizeOf();
  const zoom = async () => parseInt((await page.locator('.zoom-level').textContent()) ?? '', 10);
  while ((await zoom()) >= 50) {
    const was = await zoom();
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await expect.poll(zoom).toBeLessThan(was);
    await still(page);
  }
  await expect(box.locator('.tname')).toHaveText('loans');
  await expect(row).toBeHidden();
  // The box keeps its size: the lines end where they did.
  expect(await sizeOf()).toEqual(size);
  const names = await page.locator('.tname > span').evaluateAll((els) =>
    els.map((el) => {
      const [name, own] = [
        el.getBoundingClientRect(),
        el.closest('.tnode')?.getBoundingClientRect(),
      ];
      return own && name.width <= own.width && name.height <= own.height;
    }),
  );
  expect(names).not.toContain(false);
  // A click chooses the table, not a row that does not show.
  await box.click();
  await expect(page.locator('#dbdialog-panel .panel-title').first()).toHaveText('loans');
  await expect(page.locator('.trow.is-chosen')).toHaveCount(0);
  // The name is written in as it is in a large diagram, which it becomes for that.
  await page.keyboard.press('Escape');
  await still(page);
  await box.dblclick();
  await expect(box.locator('.cell-input')).toHaveValue('loans');
  await page.keyboard.press('Escape');
});

test('a cell of the chosen row looks like a field, and one click writes in it', async ({
  page,
}) => {
  const cell = rowOf(page, 'loans', 'status').locator('.cell-type');
  const frame = () => cell.evaluate((el) => getComputedStyle(el, '::after').borderTopColor);
  const none = await frame();
  await cell.hover();
  await expect.poll(frame).not.toBe(none);
  await expect(cell).toHaveCSS('cursor', 'text');
  await cell.click();
  await expect(page.locator('.cell-input')).toHaveCount(0); // The first click only chooses.
  await page.mouse.move(5, 5);
  await expect.poll(frame).not.toBe(none);
  await cell.click();
  await expect(cell.locator('.cell-input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cell-input')).toHaveCount(0);
});

test('the map shows only while a box is out of sight', async ({ page }) => {
  const map = page.locator('.react-flow__minimap');
  await expect(map).toBeHidden();
  await page.locator('.zoom-level').click(); // back to 100%
  await expect(map).toBeVisible();
  await page.getByRole('button', { name: 'Fit view' }).click();
  await expect(map).toBeHidden();
});

test('the card stays while the user types, whatever the agent does meanwhile', async ({ page }) => {
  await clearThreads(page);
  const spot = onColumn('loans', 'status');
  await api(page, '/api/threads', { spot, text: 'First' });
  const pin = node(page, 'loans').locator('.trow[data-column="status"] .pin');
  await pin.click();
  const card = page.getByRole('dialog', { name: 'Discussion' });
  await card.getByRole('button', { name: 'New comment here' }).click();
  const input = card.getByRole('textbox');
  await expect(input).toBeFocused();
  await page.keyboard.type('One ');
  const left = async () => (await card.boundingBox())?.x;
  const at = await left();
  // The agent closes the only thread of the card, and edits the file.
  const { id } = (await (await page.request.get('/api/state')).json()).threads[0];
  await api(page, '/api/threads/resolve', { id, by: 'agent', text: 'Widened it.' });
  await expect(card).toContainText('Widened it.');
  await expect(card).toContainText('Resolved');
  // Its pin is gone; the card is where it was.
  await expect(pin).toHaveCount(0);
  expect(await left()).toBe(at);
  writeFileSync(file, read().replace('status             VARCHAR(6) ', 'status VARCHAR(20) '));
  await expect(node(page, 'loans')).toContainText('VARCHAR(20)');
  await page.keyboard.type('sentence');
  await expect(input).toHaveValue('One sentence');
  // The answer is on the card: no notice repeats it over the text.
  await expect(page.getByRole('status')).toHaveCount(0);
  await input.press('Control+Enter');
  await expect(card).toHaveCount(0);
  await expect(pin).toHaveCount(1);
  await clearThreads(page);
});

test('a suggested table appears once it is applied, and keeps its place', async ({ page }) => {
  await clearThreads(page);
  const before = read();
  await setMode(page, 'Edit', 'Suggest');
  await page.getByRole('button', { name: 'Add table' }).click();
  await page.locator('.tnode.is-new input').first().fill('notes');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.tnode.is-new')).toHaveCount(0);
  expect(read()).toBe(before);
  // A new table has no box yet: its suggestion is in the list.
  await page.getByRole('button', { name: 'Discussion 1' }).click();
  await page.locator('.talk-row', { hasText: 'CREATE TABLE notes' }).click();
  await page.getByRole('button', { name: 'Apply to the file' }).click();
  await expect(node(page, 'notes')).toBeVisible();
  await expect.poll(read).toContain('CREATE TABLE notes');
  // The layout file holds whole pixels.
  const place = () =>
    node(page, 'notes').evaluate((el) => {
      const { e, f } = new DOMMatrix((el as HTMLElement).style.transform);
      return [Math.round(e), Math.round(f)];
    });
  await expect
    .poll(async () => (await (await page.request.get('/api/state')).json()).layout.tables.notes)
    .toBeTruthy();
  // The boxes make room for each other a moment after it appears.
  let at: number[] = [];
  await expect
    .poll(
      async () => {
        const was = at;
        at = await place();
        return String(was) === String(at);
      },
      { intervals: [250] },
    )
    .toBe(true);
  await page.reload();
  await expect(page.locator('.app[data-fitted="true"]')).toBeVisible();
  await expect.poll(place).toEqual(at);
  await clearThreads(page);
});

test('in the suggest mode an edit waits as a suggestion until it is applied', async ({ page }) => {
  await clearThreads(page);
  const before = read();
  await setMode(page, 'Edit', 'Suggest');
  const row = node(page, 'loans').locator('.trow[data-column="status"]');
  await row.locator('.cell-type').dblclick();
  await row.locator('.cell-type .cell-input').fill('VARCHAR(20)');
  await row.locator('.cell-type .cell-input').press('Enter');
  await expect(page.getByRole('status')).toContainText('Suggested');
  expect(read()).toBe(before);
  await expect(row.locator('.cell-type')).toHaveText('VARCHAR(6)');
  // A foreign key is a suggestion too.
  await page.getByRole('button', { name: 'Fit view' }).click();
  await still(page);
  await linkFrom(page, 'member_codes', 'tenant_id');
  await rowOf(page, 'tenants', 'ID').click();
  await expect(page.getByRole('button', { name: 'Discussion 2' })).toBeVisible();
  expect(read()).toBe(before);

  await row.locator('.pin').click();
  const card = page.getByRole('dialog', { name: 'Discussion' });
  await expect(card.locator('.is-add')).toContainText('VARCHAR(20)');
  await card.getByRole('button', { name: 'Apply to the file' }).click();
  await expect
    .poll(read)
    .toBe(before.replace('status             VARCHAR(6) ', 'status             VARCHAR(20) '));
  await clearThreads(page);
});

test('the view mode hides the comments and changes nothing', async ({ page }) => {
  await clearThreads(page);
  await api(page, '/api/threads', {
    spot: onColumn('loans', 'status'),
    text: 'x',
  });
  await expect(page.locator('.pin')).toHaveCount(1);
  const before = read();
  await setMode(page, 'Edit', 'View');
  await expect(page.locator('.pin')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add table' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Display' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Descriptions' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Auto layout' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  // The lines still find their rows.
  await expect(page.locator('.react-flow__edge').first()).toBeAttached();
  const row = node(page, 'loans').locator('.trow[data-column="status"]');
  await row.locator('.cell-name').dblclick();
  await expect(page.locator('.cell-input')).toHaveCount(0);
  await row.click({ button: 'right' });
  await expect(page.getByRole('menuitem')).toHaveText(['Open details']);
  await page.getByRole('menuitem').click();
  const panel = page.locator('#dbdialog-panel');
  await expect(panel.getByRole('button', { name: 'Delete' })).toHaveCount(0);
  await expect(panel.getByRole('textbox').first()).toHaveAttribute('readonly', '');
  await expect(panel.locator('input[type=checkbox]:enabled, select:enabled')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Mode: View' })).toBeVisible();
  expect(read()).toBe(before);
  await clearThreads(page);
});

test('a pin does not widen its box, so the lines keep their way', async ({ page }) => {
  await clearThreads(page);
  const width = () => node(page, 'loans').evaluate((el) => (el as HTMLElement).offsetWidth);
  const before = await width();
  for (const text of ['one', 'two'])
    await api(page, '/api/threads', {
      spot: onColumn('loans', 'status'),
      text,
    });
  await expect(node(page, 'loans').locator('.pin')).toHaveText('2');
  expect(await width()).toBe(before);
  await clearThreads(page);
});

test('a pin stays large in a small diagram, over the name of its table', async ({ page }) => {
  await clearThreads(page);
  await api(page, '/api/threads', {
    spot: onColumn('loans', 'status'),
    text: 'x',
  });
  const row = node(page, 'loans').locator('.trow[data-column="status"]');
  await expect(row.locator('.pin')).toBeVisible();
  await expect(async () => {
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await expect(page.locator('.zoom-level')).toHaveText(/^[12]\d%$/, { timeout: 400 });
  }).toPass();
  await expect
    .poll(async () => (await row.locator('.pin').boundingBox())?.width)
    .toBeGreaterThan(14);
  // The row does not show, and neither does its menu; the pin opens what it stands for.
  await expect(row.locator('.row-menu')).toBeHidden();
  await row.locator('.pin').click();
  await expect(page.getByRole('dialog', { name: 'Discussion' })).toBeVisible();
  await page.keyboard.press('Escape');
  await clearThreads(page);
});

test('the keyboard reaches the menu of each row of the chosen box', async ({ page }) => {
  const box = node(page, 'loans');
  await box.focus();
  await page.keyboard.press('Enter');
  await expect(box.locator('.tnode.is-selected')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(box.locator('.thead-menu')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(box.locator('.row-menu').first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Comment to the agent…' })).toBeVisible();
});
