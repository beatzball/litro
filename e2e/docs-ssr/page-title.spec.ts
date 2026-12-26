import { test, expect } from '@playwright/test';

test('a link to a post gives the tab the title of that post', async ({ page }) => {
  await page.goto('/blog');
  await page.waitForSelector('litro-outlet[data-litro-settled]');
  await expect(page).toHaveTitle('Blog — Litro');

  await page.click('litro-link[href="/blog/shadow-dom-seo"]');
  await page.waitForURL('**/blog/shadow-dom-seo');
  await expect(page).toHaveTitle(/ — Litro Blog$/);
  const clicked = await page.title();

  await page.reload();
  await page.waitForSelector('litro-outlet[data-litro-settled]');
  expect(await page.title()).toBe(clicked);

  await page.goBack();
  await expect(page).toHaveTitle('Blog — Litro');
});
