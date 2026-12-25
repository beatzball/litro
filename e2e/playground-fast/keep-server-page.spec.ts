import { test, expect } from '@playwright/test';
import { expectKept } from '../_shared/keep-server-page.js';

for (const [path, heading] of [
  ['/', 'Welcome to Litro (FAST)'],
  ['/about', 'About'],
] as const) {
  test(`${path} keeps the page element the server sent`, async ({ page }) => {
    await expectKept(page, path);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('h1')).toContainText(heading);
  });
}

test('the kept page navigates', async ({ page }) => {
  await expectKept(page, '/about');
  await page.locator('page-about litro-link').click();
  await expect(page).toHaveURL('/');
  await expect(page.locator('page-home')).toContainText('Hello');
  await expect(page.locator('page-about')).toHaveCount(0);
});
