import { test } from '@playwright/test';
import { expectBrowserData } from '../_shared/browser-data.js';

// The server cannot render these two pages yet: the FAST page class calls
// document.getElementById(), which the server does not have, and the response
// ends without the app script. Pull request 347 fixes both.
test.fixme(true, 'needs pull request 347');

test('a page that fetches in the browser shows its data on the first load', async ({ page }) => {
  await expectBrowserData(page, '/browser-data', 'Data from the browser');
});

test('a page whose fetcher failed on the server shows its data on the first load', async ({ page }) => {
  await expectBrowserData(page, '/failed-data', 'Data from the second try');
});
