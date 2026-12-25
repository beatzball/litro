import { test } from '@playwright/test';
import { expectBrowserData } from '../_shared/browser-data.js';

test('a page that fetches in the browser shows its data on the first load', async ({ page }) => {
  await expectBrowserData(page, '/browser-data', 'Data from the browser');
});

test('a page whose fetcher failed on the server shows its data on the first load', async ({ page }) => {
  await expectBrowserData(page, '/failed-data', 'Data from the second try');
});
