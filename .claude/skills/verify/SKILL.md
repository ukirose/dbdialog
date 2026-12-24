---
name: verify
description: Build DBdialog, use it in a real browser as its user would, and look at the result. Use after a change to what the page shows or does, or to what is written to schema.sql, and before committing one. Tests and type checks do not replace it.
---

# Verify a change in the running app

Tests, types and lint run by themselves (`.claude/hooks/check.mjs`, CI). This is
for what they do not see: whether the change does what was asked, whether
someone who opens the page for the first time can tell what to do, and whether
what comes out is right.

## Use it

```bash
npm ci          # once
npm run build   # after every change: the page is served from dist/
node .claude/skills/verify/drive.mjs /tmp/try.mjs --lang ja
```

`drive.mjs` works on a copy of a schema, never on a file of the user. The top of
it lists the options (`--schema`, `--size`, `--lang`, `--theme`). The script is
yours, for this change:

```js
export default async ({ page, read, table, row, picture }) => {
  const before = read();
  await row('loans', 'fee').locator('.cell-type').dblclick();
  await page.keyboard.type('DECIMAL(9,2)');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  console.log(read() === before ? 'NOTHING WRITTEN' : 'written');
  await picture('after');
};
```

Open each picture and look at it. A script that ran proves little.

## What to look for

1. **What was asked**, done the way a user does it: with the mouse and the keys,
   not by calling the server. Compare the file before and after.
2. **The first time.** Before a click, is it clear what will happen? After it, is
   it clear what did? Is there a way back?
3. **Nothing impossible.** The diagram offers only what MySQL takes. When a rule
   about that changes, ask a real MySQL: `npm run verify:mysql` (needs Docker).
4. **Both languages**, `--lang ja` too: words cut off, wrapped or missing.
5. **Dark and narrow**: `--theme dark`, `--size 820x700`.
6. **What is next to it**: the other ways to do the same, the view mode, a
   schema with 30 tables.

Try to break it: press twice, press Escape halfway, let go beside it, edit the
file while the page is open.

## Traps

- Boxes are measured before they show. Wait for what you need, not for a time.
- Fitting the view, zooming in to edit and adding a table move everything for a
  moment. Wait until it is at rest before you aim, or the click misses.
- The file is written after the page answers. Read it again until it has changed.
- To time something, measure inside the page, from the event to the next frame.

## Report

What was asked, what you did, and what you saw, with the pictures that show it.
Then what you did not check. When something is wrong, mend it and look again.

When a step here is wrong or missing, correct this file in the same change.
