import { test } from '@playwright/test';
import { hearsAboutEdits, waitsForTheNewServer } from '../_shared/dev-refresh.js';

test('the page hears about an edit under litro dev, and only there', async ({ page }) => {
  await hearsAboutEdits(page);
});

test('the page reloads after the dev server restarted, not before', async ({ page, request }) => {
  const html = await (await request.get('/')).text();
  test.skip(!html.includes('src="/app.ts"'), 'litro dev only');
  await waitsForTheNewServer(page);
});
