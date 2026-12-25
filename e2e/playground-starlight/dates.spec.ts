import { test, expect } from '@playwright/test';

/** The browser is west of UTC; the post must still show the day it was written (CONTENT-002). */
test.use({ timezoneId: 'America/Los_Angeles', locale: 'en-US' });

test('a post date does not move to the day before', async ({ page }) => {
  await page.goto('/blog/welcome');
  await page.waitForSelector('litro-outlet[data-litro-settled]');
  await expect(page.locator('litro-outlet time[datetime^="2026-01-15"]:visible').first()).toHaveText('January 15, 2026');
});
