import { test, expect } from '@playwright/test';
import { expectKept } from '../_shared/keep-server-page.js';

for (const path of ['/', '/about']) {
  test(`${path} keeps the page element the server sent`, async ({ page }) => {
    await expectKept(page, path);
  });
}

test('the kept page navigates', async ({ page }) => {
  await expectKept(page, '/');
  await page.locator('litro-link[href="/about"]').click();
  await expect(page).toHaveURL('/about');
  await expect(page.locator('page-about')).toBeVisible();
  await expect(page.locator('page-home')).toHaveCount(0);
});
