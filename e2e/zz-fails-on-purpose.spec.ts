import { expect, test } from '@playwright/test';

test('fails on purpose, to see the artifact', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('no such text')).toBeVisible({ timeout: 1000 });
});
